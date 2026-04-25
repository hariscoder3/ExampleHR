import { Controller, Post, Body, Param, Headers, UnauthorizedException } from '@nestjs/common';
import { IsArray, IsNumber, IsString, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { BalancesService } from '../balances/balances.service';
import { HcmClientService } from './hcm-client.service';
import { SyncType } from '../balances/balance-sync-log.entity';

class BatchBalanceItemDto {
  @IsString()
  employeeId: string;

  @IsString()
  locationId: string;

  @IsNumber()
  @Min(0)
  balanceDays: number;
}

class BatchSyncDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BatchBalanceItemDto)
  balances: BatchBalanceItemDto[];
}

@Controller('hcm/sync')
export class HcmSyncController {
  constructor(
    private balancesService: BalancesService,
    private hcmClientService: HcmClientService,
  ) {}

  @Post('batch')
  async batchSync(@Headers('x-api-key') apiKey: string, @Body() dto: BatchSyncDto) {
    const expectedKey = process.env.HCM_API_KEY || 'hcm-sync-api-key-2024';
    if (apiKey !== expectedKey) throw new UnauthorizedException('Invalid API key');
    await this.balancesService.applyBatchSync(dto.balances, 'hcm-batch-push');
    return { message: `Synced ${dto.balances.length} balance records`, syncedAt: new Date() };
  }

  @Post('realtime/:employeeId/:locationId')
  async realtimeSync(
    @Param('employeeId') employeeId: string,
    @Param('locationId') locationId: string,
  ) {
    const hcmBalance = await this.hcmClientService.getBalance(employeeId, locationId);
    const balance = await this.balancesService.findBalance(employeeId, locationId);
    const updated = await this.balancesService.updateBalanceWithOptimisticLock(
      employeeId,
      locationId,
      hcmBalance.balanceDays,
      balance.version,
      SyncType.REALTIME,
      'manual-realtime-trigger',
    );
    return updated;
  }
}
