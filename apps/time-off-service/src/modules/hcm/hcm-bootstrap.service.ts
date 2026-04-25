import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { BalancesService } from '../balances/balances.service';
import { HcmClientService } from './hcm-client.service';

@Injectable()
export class HcmBootstrapService implements OnModuleInit {
  private readonly logger = new Logger(HcmBootstrapService.name);

  constructor(
    private balancesService: BalancesService,
    private hcmClientService: HcmClientService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => this.pushLocalSeedToHcm(), 1500);
  }

  private async pushLocalSeedToHcm() {
    const balances = await this.balancesService.findAll();
    if (balances.length === 0) {
      this.logger.warn('No local balances to seed HCM with; skipping HCM bootstrap');
      return;
    }
    let seeded = 0;
    for (const b of balances) {
      try {
        await this.hcmClientService.seedInitialBalance(b.employeeId, b.locationId, b.balanceDays);
        seeded++;
      } catch (err: any) {
        this.logger.warn(
          `HCM seed failed for ${b.employeeId}/${b.locationId}: ${err?.message || 'unknown'} — continuing`,
        );
      }
    }
    this.logger.log(`HCM bootstrap: seeded ${seeded}/${balances.length} balance records`);
  }
}
