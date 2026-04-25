import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule, getRepositoryToken } from '@nestjs/typeorm';
import { ConflictException } from '@nestjs/common';
import { Repository, DataSource } from 'typeorm';

import { BalancesService } from '../../src/modules/balances/balances.service';
import { TimeOffBalance } from '../../src/modules/balances/balance.entity';
import { BalanceSyncLog, SyncType } from '../../src/modules/balances/balance-sync-log.entity';
import { Employee, UserRole } from '../../src/modules/employees/employee.entity';
import { Location } from '../../src/modules/locations/location.entity';
import { TimeOffRequest } from '../../src/modules/requests/time-off-request.entity';

// ---------------------------------------------------------------------------
// Module factory — shared across tests
// ---------------------------------------------------------------------------

describe('BalancesService (integration)', () => {
  let module: TestingModule;
  let service: BalancesService;
  let balanceRepo: Repository<TimeOffBalance>;
  let syncLogRepo: Repository<BalanceSyncLog>;
  let employeeRepo: Repository<Employee>;
  let locationRepo: Repository<Location>;
  let dataSource: DataSource;

  // Seeded IDs reused across tests
  let emp1Id: string;
  let emp2Id: string;
  let loc1Id: string;
  let loc2Id: string;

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
        TypeOrmModule.forFeature([TimeOffBalance, BalanceSyncLog, Employee, Location]),
      ],
      providers: [BalancesService],
    }).compile();

    service = module.get<BalancesService>(BalancesService);
    balanceRepo = module.get(getRepositoryToken(TimeOffBalance));
    syncLogRepo = module.get(getRepositoryToken(BalanceSyncLog));
    employeeRepo = module.get(getRepositoryToken(Employee));
    locationRepo = module.get(getRepositoryToken(Location));
    dataSource = module.get(DataSource);
  });

  afterAll(async () => {
    await module.close();
  });

  // Wipe data between tests for isolation
  beforeEach(async () => {
    await dataSource.query('DELETE FROM balance_sync_logs');
    await dataSource.query('DELETE FROM time_off_requests');
    await dataSource.query('DELETE FROM time_off_balances');
    await dataSource.query('DELETE FROM employees');
    await dataSource.query('DELETE FROM locations');
  });

  // -------------------------------------------------------------------------
  // Helper to seed employees, locations, and balances
  // -------------------------------------------------------------------------

  async function seedData() {
    const emp1 = await employeeRepo.save({
      name: 'Alice',
      email: 'alice@test.com',
      role: UserRole.EMPLOYEE,
      password: 'password123',
    });
    const emp2 = await employeeRepo.save({
      name: 'Bob',
      email: 'bob@test.com',
      role: UserRole.EMPLOYEE,
      password: 'password123',
    });
    const loc1 = await locationRepo.save({ name: 'New York', code: 'NYC' });
    const loc2 = await locationRepo.save({ name: 'London', code: 'LDN' });

    emp1Id = emp1.id;
    emp2Id = emp2.id;
    loc1Id = loc1.id;
    loc2Id = loc2.id;

    // Seed balances for emp1 at loc1 and loc2
    await balanceRepo.save({ employeeId: emp1Id, locationId: loc1Id, balanceDays: 10, version: 1, lastSyncedAt: new Date() });
    await balanceRepo.save({ employeeId: emp1Id, locationId: loc2Id, balanceDays: 5, version: 1, lastSyncedAt: new Date() });
    await balanceRepo.save({ employeeId: emp2Id, locationId: loc1Id, balanceDays: 15, version: 1, lastSyncedAt: new Date() });

    return { emp1, emp2, loc1, loc2 };
  }

  // -------------------------------------------------------------------------
  // Tests
  // -------------------------------------------------------------------------

  it('should seed balances for employees and locations', async () => {
    await seedData();

    const balances = await balanceRepo.find();
    expect(balances).toHaveLength(3);

    const emp1Balances = balances.filter(b => b.employeeId === emp1Id);
    expect(emp1Balances).toHaveLength(2);
  });

  it('should return correct effective balance with no pending requests', async () => {
    await seedData();

    const { effectiveDays, pendingDays } = await service.getEffectiveBalance(emp1Id, loc1Id);

    expect(pendingDays).toBe(0);
    expect(effectiveDays).toBe(10);
  });

  it('should reduce effective balance when pending requests exist (raw balance unchanged)', async () => {
    await seedData();

    // Manually insert a PENDING request in the DB to simulate pending consumption
    await dataSource.query(
      `INSERT INTO time_off_requests (id, employeeId, locationId, startDate, endDate, daysRequested, status) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['req-1', emp1Id, loc1Id, '2025-06-01', '2025-06-03', 3, 'PENDING'],
    );

    const { effectiveDays, pendingDays, balance } = await service.getEffectiveBalance(emp1Id, loc1Id);

    expect(pendingDays).toBe(3);
    expect(effectiveDays).toBe(7);
    expect(parseFloat(balance.balanceDays as any)).toBe(10); // raw unchanged
  });

  it('should update balance with version increment on successful optimistic lock', async () => {
    await seedData();

    const updated = await service.updateBalanceWithOptimisticLock(
      emp1Id,
      loc1Id,
      8,
      1,
      SyncType.APPROVAL,
      'manager:mgr-1',
    );

    expect(parseFloat(updated.balanceDays as any)).toBe(8);
    expect(updated.version).toBe(2);

    // Verify persisted in DB
    const persisted = await balanceRepo.findOne({ where: { employeeId: emp1Id, locationId: loc1Id } });
    expect(parseFloat(persisted.balanceDays as any)).toBe(8);
    expect(persisted.version).toBe(2);
  });

  it('should throw ConflictException on version mismatch', async () => {
    await seedData();

    // Version in DB is 1 but we pass expectedVersion=2 → conflict
    await expect(
      service.updateBalanceWithOptimisticLock(
        emp1Id,
        loc1Id,
        8,
        2, // wrong expected version
        SyncType.APPROVAL,
        'manager:mgr-1',
      ),
    ).rejects.toThrow(ConflictException);

    // Balance should remain unchanged
    const persisted = await balanceRepo.findOne({ where: { employeeId: emp1Id, locationId: loc1Id } });
    expect(parseFloat(persisted.balanceDays as any)).toBe(10);
    expect(persisted.version).toBe(1);
  });

  it('should process batch sync: upsert multiple records and write sync logs', async () => {
    await seedData();

    const items = [
      { employeeId: emp1Id, locationId: loc1Id, balanceDays: 12 },  // existing → update
      { employeeId: emp2Id, locationId: loc2Id, balanceDays: 7 },   // new → insert
    ];

    await service.applyBatchSync(items, 'batch-job-1');

    const balance1 = await balanceRepo.findOne({ where: { employeeId: emp1Id, locationId: loc1Id } });
    expect(parseFloat(balance1.balanceDays as any)).toBe(12);
    expect(balance1.version).toBe(2); // incremented

    const balance2 = await balanceRepo.findOne({ where: { employeeId: emp2Id, locationId: loc2Id } });
    expect(parseFloat(balance2.balanceDays as any)).toBe(7);
  });

  it('should write a sync log entry for each batch sync update', async () => {
    await seedData();

    const items = [
      { employeeId: emp1Id, locationId: loc1Id, balanceDays: 12 },
      { employeeId: emp2Id, locationId: loc1Id, balanceDays: 20 },
    ];

    await service.applyBatchSync(items, 'batch-job-2');

    const logs = await syncLogRepo.find();
    expect(logs).toHaveLength(2);
    expect(logs.every(l => l.syncType === SyncType.BATCH)).toBe(true);
    expect(logs.every(l => l.triggeredBy === 'batch-job-2')).toBe(true);

    const log1 = logs.find(l => l.employeeId === emp1Id && l.locationId === loc1Id);
    expect(parseFloat(log1.previousBalance as any)).toBe(10);
    expect(parseFloat(log1.newBalance as any)).toBe(12);

    const log2 = logs.find(l => l.employeeId === emp2Id && l.locationId === loc1Id);
    expect(parseFloat(log2.previousBalance as any)).toBe(15);
    expect(parseFloat(log2.newBalance as any)).toBe(20);
  });
});
