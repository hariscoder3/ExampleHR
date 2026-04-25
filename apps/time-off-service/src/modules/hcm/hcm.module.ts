import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { HcmClientService } from './hcm-client.service';
import { HcmBootstrapService } from './hcm-bootstrap.service';
import { HcmSyncController } from './hcm-sync.controller';
import { BalancesModule } from '../balances/balances.module';

@Module({
  imports: [HttpModule, BalancesModule],
  providers: [HcmClientService, HcmBootstrapService],
  controllers: [HcmSyncController],
  exports: [HcmClientService],
})
export class HcmModule {}
