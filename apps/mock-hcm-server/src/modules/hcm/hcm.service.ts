import { Injectable } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';

export interface BalanceRecord {
  employeeId: string;
  locationId: string;
  balanceDays: number;
}

interface TimeOffRecord {
  referenceId: string;
  employeeId: string;
  locationId: string;
  daysRequested: number;
  requestId: string;
  createdAt: Date;
}

export interface HcmConfig {
  omitErrors: boolean;      // if true, don't return error when balance insufficient (simulate unreliable HCM)
  simulateDelay: number;    // ms delay for all responses
}

@Injectable()
export class HcmService {
  private balances: Map<string, BalanceRecord> = new Map();
  private timeOffRecords: Map<string, TimeOffRecord> = new Map();
  private idempotencyMap: Map<string, string> = new Map();
  private config: HcmConfig = { omitErrors: false, simulateDelay: 0 };
  private readyOnBatchEndpoint: string = process.env.READYON_BATCH_ENDPOINT || 'http://localhost:3000/hcm/sync/batch';
  private readyOnApiKey: string = process.env.HCM_API_KEY || 'hcm-sync-api-key-2024';

  private key(employeeId: string, locationId: string): string {
    return `${employeeId}:${locationId}`;
  }

  async maybeDelay() {
    if (this.config.simulateDelay > 0) {
      await new Promise(r => setTimeout(r, this.config.simulateDelay));
    }
  }

  getBalance(employeeId: string, locationId: string): BalanceRecord | null {
    return this.balances.get(this.key(employeeId, locationId)) || null;
  }

  setBalance(employeeId: string, locationId: string, balanceDays: number): BalanceRecord {
    const record: BalanceRecord = { employeeId, locationId, balanceDays };
    this.balances.set(this.key(employeeId, locationId), record);
    return record;
  }

  getAllBalances(): BalanceRecord[] {
    return Array.from(this.balances.values());
  }

  fileTimeOff(employeeId: string, locationId: string, daysRequested: number, requestId: string): { success: boolean; referenceId?: string; error?: string } {
    // Idempotency: if this requestId was already filed, return the same referenceId
    if (this.idempotencyMap.has(requestId)) {
      return { success: true, referenceId: this.idempotencyMap.get(requestId) };
    }

    const balance = this.balances.get(this.key(employeeId, locationId));

    if (!balance) {
      if (this.config.omitErrors) {
        // Simulate unreliable HCM: succeed even without a balance record
        const referenceId = uuidv4();
        this.timeOffRecords.set(referenceId, { referenceId, employeeId, locationId, daysRequested, requestId, createdAt: new Date() });
        this.idempotencyMap.set(requestId, referenceId);
        return { success: true, referenceId };
      }
      return { success: false, error: 'Invalid employee/location combination' };
    }

    if (balance.balanceDays < daysRequested) {
      if (this.config.omitErrors) {
        // Simulate unreliable HCM: succeed even with insufficient balance
        const referenceId = uuidv4();
        this.timeOffRecords.set(referenceId, { referenceId, employeeId, locationId, daysRequested, requestId, createdAt: new Date() });
        this.idempotencyMap.set(requestId, referenceId);
        return { success: true, referenceId };
      }
      return { success: false, error: `Insufficient balance. Available: ${balance.balanceDays}, Requested: ${daysRequested}` };
    }

    // Deduct balance
    balance.balanceDays -= daysRequested;
    const referenceId = uuidv4();
    this.timeOffRecords.set(referenceId, { referenceId, employeeId, locationId, daysRequested, requestId, createdAt: new Date() });
    this.idempotencyMap.set(requestId, referenceId);
    return { success: true, referenceId };
  }

  cancelTimeOff(referenceId: string): { success: boolean; error?: string } {
    const record = this.timeOffRecords.get(referenceId);
    if (!record) return { success: false, error: 'Reference ID not found' };

    // Re-credit balance
    const balance = this.balances.get(this.key(record.employeeId, record.locationId));
    if (balance) {
      balance.balanceDays += record.daysRequested;
    }
    this.timeOffRecords.delete(referenceId);
    return { success: true };
  }

  addAnniversaryBonus(employeeId: string, bonusDays: number): BalanceRecord[] {
    const updated: BalanceRecord[] = [];
    for (const [key, record] of this.balances.entries()) {
      if (record.employeeId === employeeId) {
        record.balanceDays += bonusDays;
        updated.push(record);
      }
    }
    return updated;
  }

  reset(seedData?: BalanceRecord[]) {
    this.balances.clear();
    this.timeOffRecords.clear();
    this.idempotencyMap.clear();
    this.config = { omitErrors: false, simulateDelay: 0 };
    if (seedData) {
      for (const item of seedData) {
        this.setBalance(item.employeeId, item.locationId, item.balanceDays);
      }
    }
  }

  setConfig(config: Partial<HcmConfig>) {
    this.config = { ...this.config, ...config };
  }

  getConfig(): HcmConfig {
    return { ...this.config };
  }

  getReadyOnBatchEndpoint(): string {
    return this.readyOnBatchEndpoint;
  }

  getReadyOnApiKey(): string {
    return this.readyOnApiKey;
  }
}
