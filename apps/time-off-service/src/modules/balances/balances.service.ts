import { Injectable, NotFoundException, ConflictException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { TimeOffBalance } from './balance.entity';
import { BalanceSyncLog, SyncType } from './balance-sync-log.entity';
import { Employee } from '../employees/employee.entity';
import { Location } from '../locations/location.entity';

export interface BatchBalanceItem {
  employeeId: string;
  locationId: string;
  balanceDays: number;
}

@Injectable()
export class BalancesService implements OnModuleInit {
  constructor(
    @InjectRepository(TimeOffBalance)
    private balanceRepo: Repository<TimeOffBalance>,
    @InjectRepository(BalanceSyncLog)
    private syncLogRepo: Repository<BalanceSyncLog>,
    @InjectRepository(Employee)
    private employeeRepo: Repository<Employee>,
    @InjectRepository(Location)
    private locationRepo: Repository<Location>,
    private dataSource: DataSource,
  ) {}

  async onModuleInit() {
    // Seed initial balances after employees and locations are seeded
    setTimeout(() => this.seedInitialBalances(), 500);
  }

  private async seedInitialBalances() {
    const count = await this.balanceRepo.count();
    if (count > 0) return;
    const employees = await this.employeeRepo.find();
    const locations = await this.locationRepo.find();
    for (const emp of employees) {
      for (const loc of locations) {
        await this.balanceRepo.save({
          employeeId: emp.id,
          locationId: loc.id,
          balanceDays: 10,
          version: 1,
          lastSyncedAt: new Date(),
        });
      }
    }
  }

  async findBalance(employeeId: string, locationId: string): Promise<TimeOffBalance> {
    const balance = await this.balanceRepo.findOne({ where: { employeeId, locationId } });
    if (!balance) throw new NotFoundException(`Balance not found for employee ${employeeId} at location ${locationId}`);
    return balance;
  }

  async getEffectiveBalance(
    employeeId: string,
    locationId: string,
  ): Promise<{ balance: TimeOffBalance; effectiveDays: number; pendingDays: number }> {
    const balance = await this.findBalance(employeeId, locationId);
    // Compute sum of PENDING and APPROVED request days (already committed)
    const result = await this.dataSource.query(
      `SELECT COALESCE(SUM(daysRequested), 0) as total FROM time_off_requests WHERE employeeId = ? AND locationId = ? AND status = 'PENDING'`,
      [employeeId, locationId],
    );
    const pendingDays = parseFloat(result[0]?.total || '0');
    const effectiveDays = parseFloat(balance.balanceDays as any) - pendingDays;
    return { balance, effectiveDays, pendingDays };
  }

  async updateBalanceWithOptimisticLock(
    employeeId: string,
    locationId: string,
    newBalance: number,
    expectedVersion: number,
    syncType: SyncType,
    triggeredBy: string,
  ): Promise<TimeOffBalance> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const balance = await queryRunner.manager.findOne(TimeOffBalance, { where: { employeeId, locationId } });
      if (!balance) throw new NotFoundException('Balance not found');
      if (balance.version !== expectedVersion) {
        throw new ConflictException('Balance was modified by another process. Please retry.');
      }

      const previousBalance = parseFloat(balance.balanceDays as any);
      balance.balanceDays = newBalance;
      balance.version = balance.version + 1;
      balance.lastSyncedAt = new Date();
      await queryRunner.manager.save(balance);

      await queryRunner.manager.save(BalanceSyncLog, {
        employeeId,
        locationId,
        previousBalance,
        newBalance,
        syncType,
        triggeredBy,
      });

      await queryRunner.commitTransaction();
      return balance;
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  async applyBatchSync(items: BatchBalanceItem[], triggeredBy: string): Promise<void> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      for (const item of items) {
        const existing = await queryRunner.manager.findOne(TimeOffBalance, {
          where: { employeeId: item.employeeId, locationId: item.locationId },
        });
        const previousBalance = existing ? parseFloat(existing.balanceDays as any) : 0;

        if (existing) {
          existing.balanceDays = item.balanceDays;
          existing.version = existing.version + 1;
          existing.lastSyncedAt = new Date();
          await queryRunner.manager.save(existing);
        } else {
          await queryRunner.manager.save(TimeOffBalance, {
            employeeId: item.employeeId,
            locationId: item.locationId,
            balanceDays: item.balanceDays,
            version: 1,
            lastSyncedAt: new Date(),
          });
        }

        await queryRunner.manager.save(BalanceSyncLog, {
          employeeId: item.employeeId,
          locationId: item.locationId,
          previousBalance,
          newBalance: item.balanceDays,
          syncType: SyncType.BATCH,
          triggeredBy,
        });

        // After balance upsert, scan PENDING requests for this employee+location.
        // If the sum of their daysRequested exceeds the new balance, flag them
        // all for manual review (balance was reduced beneath pending commitment).
        if (typeof (queryRunner.manager as any).query === 'function') {
          const pendingSumResult = await queryRunner.manager.query(
            `SELECT COALESCE(SUM(daysRequested), 0) as total FROM time_off_requests WHERE employeeId = ? AND locationId = ? AND status = 'PENDING'`,
            [item.employeeId, item.locationId],
          );
          const pendingSum = parseFloat(pendingSumResult[0]?.total || '0');
          if (pendingSum > item.balanceDays) {
            await queryRunner.manager.query(
              `UPDATE time_off_requests SET needsReview = ?, reviewReason = ?
   WHERE employeeId = ? AND locationId = ? AND status = 'PENDING'`,
              [1, 'Balance reduced by HCM batch sync; balance insufficient', item.employeeId, item.locationId],
            );
          }
        }
      }
      await queryRunner.commitTransaction();
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  async deductBalance(
    employeeId: string,
    locationId: string,
    days: number,
    triggeredBy: string,
  ): Promise<TimeOffBalance> {
    const balance = await this.findBalance(employeeId, locationId);
    const currentBalance = parseFloat(balance.balanceDays as any);
    const newBalance = currentBalance - days;
    return this.updateBalanceWithOptimisticLock(
      employeeId,
      locationId,
      newBalance,
      balance.version,
      SyncType.APPROVAL,
      triggeredBy,
    );
  }

  async creditBalance(
    employeeId: string,
    locationId: string,
    days: number,
    triggeredBy: string,
  ): Promise<TimeOffBalance> {
    const balance = await this.findBalance(employeeId, locationId);
    const currentBalance = parseFloat(balance.balanceDays as any);
    const newBalance = currentBalance + days;
    return this.updateBalanceWithOptimisticLock(
      employeeId,
      locationId,
      newBalance,
      balance.version,
      SyncType.APPROVAL,
      triggeredBy,
    );
  }

  findAllForEmployee(employeeId: string) {
    return this.balanceRepo.find({ where: { employeeId } });
  }

  findAll() {
    return this.balanceRepo.find();
  }

  getSyncLogs(employeeId: string, locationId: string) {
    return this.syncLogRepo.find({ where: { employeeId, locationId }, order: { createdAt: 'DESC' } });
  }
}
