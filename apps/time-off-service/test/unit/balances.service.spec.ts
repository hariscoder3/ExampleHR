import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { NotFoundException, ConflictException } from '@nestjs/common';

import { BalancesService } from '../../src/modules/balances/balances.service';
import { TimeOffBalance } from '../../src/modules/balances/balance.entity';
import { BalanceSyncLog, SyncType } from '../../src/modules/balances/balance-sync-log.entity';
import { Employee } from '../../src/modules/employees/employee.entity';
import { Location } from '../../src/modules/locations/location.entity';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeBalance(overrides: Partial<TimeOffBalance> = {}): TimeOffBalance {
  return Object.assign(new TimeOffBalance(), {
    id: 'bal-uuid-1',
    employeeId: 'emp-1',
    locationId: 'loc-1',
    balanceDays: 10,
    version: 1,
    lastSyncedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
}

function buildQueryRunner(balanceToReturn: TimeOffBalance | null = null) {
  const manager = {
    findOne: jest.fn().mockResolvedValue(balanceToReturn),
    save: jest.fn().mockImplementation((entity: any, value?: any) => {
      // When called as save(BalanceSyncLog, {...}) the second arg is the object
      return Promise.resolve(value ?? entity);
    }),
  };

  return {
    connect: jest.fn().mockResolvedValue(undefined),
    startTransaction: jest.fn().mockResolvedValue(undefined),
    commitTransaction: jest.fn().mockResolvedValue(undefined),
    rollbackTransaction: jest.fn().mockResolvedValue(undefined),
    release: jest.fn().mockResolvedValue(undefined),
    manager,
  };
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('BalancesService (unit)', () => {
  let service: BalancesService;

  const mockBalanceRepo = {
    findOne: jest.fn(),
    find: jest.fn(),
    save: jest.fn(),
    count: jest.fn().mockResolvedValue(1), // pretend already seeded
  };

  const mockSyncLogRepo = {
    find: jest.fn(),
    save: jest.fn(),
  };

  const mockEmployeeRepo = {
    find: jest.fn().mockResolvedValue([]),
  };

  const mockLocationRepo = {
    find: jest.fn().mockResolvedValue([]),
  };

  let mockDataSource: {
    query: jest.Mock;
    createQueryRunner: jest.Mock;
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    mockDataSource = {
      query: jest.fn(),
      createQueryRunner: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BalancesService,
        { provide: getRepositoryToken(TimeOffBalance), useValue: mockBalanceRepo },
        { provide: getRepositoryToken(BalanceSyncLog), useValue: mockSyncLogRepo },
        { provide: getRepositoryToken(Employee), useValue: mockEmployeeRepo },
        { provide: getRepositoryToken(Location), useValue: mockLocationRepo },
        { provide: DataSource, useValue: mockDataSource },
      ],
    }).compile();

    service = module.get<BalancesService>(BalancesService);
  });

  // -------------------------------------------------------------------------
  // findBalance
  // -------------------------------------------------------------------------

  describe('findBalance', () => {
    it('returns the balance when found', async () => {
      const balance = makeBalance();
      mockBalanceRepo.findOne.mockResolvedValue(balance);

      const result = await service.findBalance('emp-1', 'loc-1');

      expect(result).toBe(balance);
      expect(mockBalanceRepo.findOne).toHaveBeenCalledWith({
        where: { employeeId: 'emp-1', locationId: 'loc-1' },
      });
    });

    it('throws NotFoundException when balance is not found', async () => {
      mockBalanceRepo.findOne.mockResolvedValue(null);

      await expect(service.findBalance('emp-x', 'loc-x')).rejects.toThrow(NotFoundException);
    });
  });

  // -------------------------------------------------------------------------
  // getEffectiveBalance
  // -------------------------------------------------------------------------

  describe('getEffectiveBalance', () => {
    it('correctly calculates effectiveDays by subtracting pending/approved days from balanceDays', async () => {
      const balance = makeBalance({ balanceDays: 10 });
      mockBalanceRepo.findOne.mockResolvedValue(balance);
      // 3 pending/approved days consumed
      mockDataSource.query.mockResolvedValue([{ total: '3' }]);

      const result = await service.getEffectiveBalance('emp-1', 'loc-1');

      expect(result.effectiveDays).toBe(7);
      expect(result.pendingDays).toBe(3);
      expect(result.balance).toBe(balance);
      expect(result.balance.balanceDays).toBe(10); // raw balance unchanged
    });

    it('returns full balance when no pending requests exist', async () => {
      const balance = makeBalance({ balanceDays: 15 });
      mockBalanceRepo.findOne.mockResolvedValue(balance);
      mockDataSource.query.mockResolvedValue([{ total: '0' }]);

      const result = await service.getEffectiveBalance('emp-1', 'loc-1');

      expect(result.effectiveDays).toBe(15);
      expect(result.pendingDays).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // updateBalanceWithOptimisticLock
  // -------------------------------------------------------------------------

  describe('updateBalanceWithOptimisticLock', () => {
    it('updates balance successfully when version matches', async () => {
      const balance = makeBalance({ balanceDays: 10, version: 1 });
      const qr = buildQueryRunner(balance);
      mockDataSource.createQueryRunner.mockReturnValue(qr);

      const result = await service.updateBalanceWithOptimisticLock(
        'emp-1',
        'loc-1',
        8,
        1,
        SyncType.APPROVAL,
        'manager:mgr-1',
      );

      expect(result.balanceDays).toBe(8);
      expect(result.version).toBe(2);
      expect(qr.commitTransaction).toHaveBeenCalled();
      expect(qr.rollbackTransaction).not.toHaveBeenCalled();
      expect(qr.release).toHaveBeenCalled();
    });

    it('throws ConflictException when version mismatch (optimistic lock collision)', async () => {
      // DB says version is 2, but caller expected version 1
      const balance = makeBalance({ balanceDays: 10, version: 2 });
      const qr = buildQueryRunner(balance);
      mockDataSource.createQueryRunner.mockReturnValue(qr);

      await expect(
        service.updateBalanceWithOptimisticLock(
          'emp-1',
          'loc-1',
          8,
          1, // stale expected version
          SyncType.APPROVAL,
          'manager:mgr-1',
        ),
      ).rejects.toThrow(ConflictException);

      expect(qr.rollbackTransaction).toHaveBeenCalled();
      expect(qr.commitTransaction).not.toHaveBeenCalled();
      expect(qr.release).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // applyBatchSync
  // -------------------------------------------------------------------------

  describe('applyBatchSync', () => {
    it('upserts multiple balance records and writes sync logs in a transaction', async () => {
      const existing = makeBalance({ balanceDays: 10, version: 1 });
      const qr = buildQueryRunner(existing);
      // First findOne returns existing record; second returns null (new record)
      qr.manager.findOne
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(null);
      mockDataSource.createQueryRunner.mockReturnValue(qr);

      const items = [
        { employeeId: 'emp-1', locationId: 'loc-1', balanceDays: 12 },
        { employeeId: 'emp-2', locationId: 'loc-1', balanceDays: 8 },
      ];

      await service.applyBatchSync(items, 'batch-job');

      expect(qr.commitTransaction).toHaveBeenCalled();
      expect(qr.rollbackTransaction).not.toHaveBeenCalled();
      // save should be called once per item for the balance + once per item for the sync log = 4 total
      expect(qr.manager.save).toHaveBeenCalledTimes(4);
    });

    it('rolls back and rethrows when an error occurs during batch sync', async () => {
      const qr = buildQueryRunner(null);
      qr.manager.findOne.mockRejectedValue(new Error('DB error'));
      mockDataSource.createQueryRunner.mockReturnValue(qr);

      await expect(
        service.applyBatchSync([{ employeeId: 'emp-1', locationId: 'loc-1', balanceDays: 5 }], 'batch-job'),
      ).rejects.toThrow('DB error');

      expect(qr.rollbackTransaction).toHaveBeenCalled();
      expect(qr.release).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // deductBalance
  // -------------------------------------------------------------------------

  describe('deductBalance', () => {
    it('calls updateBalanceWithOptimisticLock with correct new balance (current - days)', async () => {
      const balance = makeBalance({ balanceDays: 10, version: 1 });
      mockBalanceRepo.findOne.mockResolvedValue(balance);

      // We spy on the internal method to verify it receives the right args
      const updateSpy = jest
        .spyOn(service, 'updateBalanceWithOptimisticLock')
        .mockResolvedValue({ ...balance, balanceDays: 7, version: 2 } as TimeOffBalance);

      await service.deductBalance('emp-1', 'loc-1', 3, 'manager:mgr-1');

      expect(updateSpy).toHaveBeenCalledWith(
        'emp-1',
        'loc-1',
        7,           // 10 - 3
        1,           // version from current balance
        SyncType.APPROVAL,
        'manager:mgr-1',
      );
    });
  });

  // -------------------------------------------------------------------------
  // creditBalance
  // -------------------------------------------------------------------------

  describe('creditBalance', () => {
    it('calls updateBalanceWithOptimisticLock with correct new balance (current + days)', async () => {
      const balance = makeBalance({ balanceDays: 10, version: 1 });
      mockBalanceRepo.findOne.mockResolvedValue(balance);

      const updateSpy = jest
        .spyOn(service, 'updateBalanceWithOptimisticLock')
        .mockResolvedValue({ ...balance, balanceDays: 13, version: 2 } as TimeOffBalance);

      await service.creditBalance('emp-1', 'loc-1', 3, 'admin');

      expect(updateSpy).toHaveBeenCalledWith(
        'emp-1',
        'loc-1',
        13,          // 10 + 3
        1,
        SyncType.APPROVAL,
        'admin',
      );
    });
  });
});
