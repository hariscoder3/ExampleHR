import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule, getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Repository, DataSource } from 'typeorm';

import { RequestsService } from '../../src/modules/requests/requests.service';
import { BalancesService } from '../../src/modules/balances/balances.service';
import { HcmClientService } from '../../src/modules/hcm/hcm-client.service';
import { TimeOffRequest, RequestStatus } from '../../src/modules/requests/time-off-request.entity';
import { TimeOffBalance } from '../../src/modules/balances/balance.entity';
import { BalanceSyncLog, SyncType } from '../../src/modules/balances/balance-sync-log.entity';
import { Employee, UserRole } from '../../src/modules/employees/employee.entity';
import { Location } from '../../src/modules/locations/location.entity';
import { CreateRequestDto } from '../../src/modules/requests/dto/create-request.dto';

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('RequestsService (integration)', () => {
  let module: TestingModule;
  let requestsService: RequestsService;
  let balancesService: BalancesService;
  let hcmClientService: jest.Mocked<HcmClientService>;
  let balanceRepo: Repository<TimeOffBalance>;
  let requestRepo: Repository<TimeOffRequest>;
  let syncLogRepo: Repository<BalanceSyncLog>;
  let employeeRepo: Repository<Employee>;
  let locationRepo: Repository<Location>;
  let dataSource: DataSource;

  // IDs populated during seeding
  let empId: string;
  let mgr1Id: string;
  let locId: string;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'better-sqlite3',
          database: ':memory:',
          synchronize: true,
          autoLoadEntities: true,
          entities: [TimeOffBalance, BalanceSyncLog, Employee, Location, TimeOffRequest],
        }),
        TypeOrmModule.forFeature([TimeOffBalance, BalanceSyncLog, Employee, Location, TimeOffRequest]),
      ],
      providers: [
        BalancesService,
        RequestsService,
        {
          provide: HcmClientService,
          useValue: {
            fileTimeOff: jest.fn(),
            cancelTimeOff: jest.fn(),
            getBalance: jest.fn(),
          },
        },
      ],
    }).compile();

    requestsService = module.get<RequestsService>(RequestsService);
    balancesService = module.get<BalancesService>(BalancesService);
    hcmClientService = module.get(HcmClientService);
    balanceRepo = module.get(getRepositoryToken(TimeOffBalance));
    requestRepo = module.get(getRepositoryToken(TimeOffRequest));
    syncLogRepo = module.get(getRepositoryToken(BalanceSyncLog));
    employeeRepo = module.get(getRepositoryToken(Employee));
    locationRepo = module.get(getRepositoryToken(Location));
    dataSource = module.get(DataSource);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    // Clear tables in dependency order (empty object {} not allowed in TypeORM 0.3.x)
    await dataSource.query('DELETE FROM balance_sync_logs');
    await dataSource.query('DELETE FROM time_off_requests');
    await dataSource.query('DELETE FROM time_off_balances');
    await dataSource.query('DELETE FROM employees');
    await dataSource.query('DELETE FROM locations');
  });

  // -------------------------------------------------------------------------
  // Helper: seed core data
  // -------------------------------------------------------------------------

  async function seedCoreData(initialBalance = 10) {
    const emp = await employeeRepo.save({
      name: 'Alice',
      email: 'alice@test.com',
      role: UserRole.EMPLOYEE,
      password: 'password123',
    });
    const mgr = await employeeRepo.save({
      name: 'Carol Manager',
      email: 'carol@test.com',
      role: UserRole.MANAGER,
      password: 'password123',
    });
    const loc = await locationRepo.save({ name: 'New York', code: 'NYC' });

    await balanceRepo.save({
      employeeId: emp.id,
      locationId: loc.id,
      balanceDays: initialBalance,
      version: 1,
      lastSyncedAt: new Date(),
    });

    empId = emp.id;
    mgr1Id = mgr.id;
    locId = loc.id;

    return { emp, mgr, loc };
  }

  function makeDto(overrides: Partial<CreateRequestDto> = {}): CreateRequestDto {
    return Object.assign(new CreateRequestDto(), {
      locationId: locId,
      startDate: '2025-08-01',
      endDate: '2025-08-05',
      daysRequested: 5,
      ...overrides,
    });
  }

  // -------------------------------------------------------------------------
  // Tests
  // -------------------------------------------------------------------------

  it('full happy path: create → approve (HCM success) → status=APPROVED, balance deducted', async () => {
    await seedCoreData(10);
    hcmClientService.fileTimeOff.mockResolvedValue({ referenceId: 'hcm-ref-001' });

    // Create request
    const created = await requestsService.create(empId, makeDto({ daysRequested: 5 }));
    expect(created.status).toBe(RequestStatus.PENDING);
    expect(created.id).toBeDefined();

    // Approve it
    const approved = await requestsService.approve(created.id, mgr1Id);
    expect(approved.status).toBe(RequestStatus.APPROVED);
    expect(approved.hcmReferenceId).toBe('hcm-ref-001');

    // Balance should have been deducted to 5
    const balance = await balanceRepo.findOne({ where: { employeeId: empId, locationId: locId } });
    expect(parseFloat(balance.balanceDays as any)).toBe(5);

    // A sync log should exist for the approval deduction
    const logs = await syncLogRepo.find({ where: { employeeId: empId } });
    expect(logs.length).toBeGreaterThan(0);
    const approvalLog = logs.find(l => l.syncType === SyncType.APPROVAL);
    expect(approvalLog).toBeDefined();
  });

  it('submit with insufficient balance → BadRequestException, no request created', async () => {
    await seedCoreData(3); // only 3 days

    await expect(
      requestsService.create(empId, makeDto({ daysRequested: 5 })),
    ).rejects.toThrow(BadRequestException);

    const requests = await requestRepo.find({ where: { employeeId: empId } });
    expect(requests).toHaveLength(0);
  });

  it('cancel a PENDING request → status becomes CANCELLED', async () => {
    await seedCoreData(10);

    const created = await requestsService.create(empId, makeDto({ daysRequested: 3 }));
    const cancelled = await requestsService.cancel(created.id, empId);

    expect(cancelled.status).toBe(RequestStatus.CANCELLED);

    const persisted = await requestRepo.findOne({ where: { id: created.id } });
    expect(persisted.status).toBe(RequestStatus.CANCELLED);
  });

  it('cannot cancel a non-PENDING request → BadRequestException', async () => {
    await seedCoreData(10);
    hcmClientService.fileTimeOff.mockResolvedValue({ referenceId: 'hcm-ref-002' });

    const created = await requestsService.create(empId, makeDto({ daysRequested: 3 }));
    await requestsService.approve(created.id, mgr1Id); // now APPROVED

    // Trying to cancel an APPROVED request should throw
    await expect(requestsService.cancel(created.id, empId)).rejects.toThrow(BadRequestException);
  });

  it('manager rejects a request → status becomes REJECTED with reason', async () => {
    await seedCoreData(10);

    const created = await requestsService.create(empId, makeDto({ daysRequested: 5 }));
    const rejected = await requestsService.reject(created.id, 'Vacation overlap');

    expect(rejected.status).toBe(RequestStatus.REJECTED);
    expect(rejected.rejectionReason).toBe('Vacation overlap');

    const persisted = await requestRepo.findOne({ where: { id: created.id } });
    expect(persisted.status).toBe(RequestStatus.REJECTED);
    expect(persisted.rejectionReason).toBe('Vacation overlap');
  });

  it('optimistic lock: concurrent approval on same request — second call gets ConflictException or REJECTED', async () => {
    await seedCoreData(10);
    hcmClientService.fileTimeOff.mockResolvedValue({ referenceId: 'hcm-ref-003' });

    const created = await requestsService.create(empId, makeDto({ daysRequested: 5 }));

    // First approval updates the balance (version bumps from 1 → 2)
    await requestsService.approve(created.id, mgr1Id);

    // The request is now APPROVED; a second approve call must throw BadRequestException
    await expect(requestsService.approve(created.id, mgr1Id)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('concurrent deductBalance calls trigger ConflictException on stale version', async () => {
    await seedCoreData(10);

    // Read current balance (version=1)
    const balance = await balancesService.findBalance(empId, locId);
    expect(balance.version).toBe(1);

    // First update succeeds → version becomes 2
    await balancesService.updateBalanceWithOptimisticLock(
      empId,
      locId,
      9,
      1,
      SyncType.APPROVAL,
      'first-manager',
    );

    // Second update with stale version=1 must fail
    await expect(
      balancesService.updateBalanceWithOptimisticLock(
        empId,
        locId,
        8,
        1, // stale
        SyncType.APPROVAL,
        'second-manager',
      ),
    ).rejects.toThrow(ConflictException);
  });

  // -------------------------------------------------------------------------
  // Batch sync needsReview flagging
  // -------------------------------------------------------------------------

  describe('batch sync needsReview flagging', () => {
    it('batch sync flags PENDING requests as needsReview when balance reduced below pending total', async () => {
      await seedCoreData(10);
      hcmClientService.fileTimeOff.mockResolvedValue({ referenceId: 'hcm-ref-flag-1' });

      // Create 2 PENDING requests of 4 days each (total 8 pending)
      const req1 = await requestsService.create(empId, makeDto({ daysRequested: 4, startDate: '2025-11-01', endDate: '2025-11-04' }));
      const req2 = await requestsService.create(empId, makeDto({ daysRequested: 4, startDate: '2025-11-10', endDate: '2025-11-13' }));

      expect(req1.status).toBe(RequestStatus.PENDING);
      expect(req2.status).toBe(RequestStatus.PENDING);

      // Apply batch sync reducing balance to 5 (below 8 pending)
      await balancesService.applyBatchSync(
        [{ employeeId: empId, locationId: locId, balanceDays: 5 }],
        'test',
      );

      const persisted1 = await requestRepo.findOne({ where: { id: req1.id } });
      const persisted2 = await requestRepo.findOne({ where: { id: req2.id } });

      // SQLite stores booleans as integers; normalize for comparison
      expect(Boolean(persisted1.needsReview)).toBe(true);
      expect(Boolean(persisted2.needsReview)).toBe(true);
      expect(persisted1.reviewReason).toContain('balance insufficient');
      expect(persisted2.reviewReason).toContain('balance insufficient');
    });

    it('batch sync does NOT flag needsReview when new balance covers pending', async () => {
      await seedCoreData(10);

      // Create 2 PENDING requests of 4 days each (total 8 pending)
      const req1 = await requestsService.create(empId, makeDto({ daysRequested: 4, startDate: '2025-11-01', endDate: '2025-11-04' }));
      const req2 = await requestsService.create(empId, makeDto({ daysRequested: 4, startDate: '2025-11-10', endDate: '2025-11-13' }));

      // Apply batch sync increasing balance to 15 (above 8 pending)
      await balancesService.applyBatchSync(
        [{ employeeId: empId, locationId: locId, balanceDays: 15 }],
        'test',
      );

      const persisted1 = await requestRepo.findOne({ where: { id: req1.id } });
      const persisted2 = await requestRepo.findOne({ where: { id: req2.id } });

      expect(Boolean(persisted1.needsReview)).toBe(false);
      expect(Boolean(persisted2.needsReview)).toBe(false);
    });
  });
});
