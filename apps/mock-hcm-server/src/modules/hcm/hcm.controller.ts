import { Controller, Get, Post, Delete, Body, Param, HttpException, HttpStatus } from '@nestjs/common';
import { HcmService } from './hcm.service';
import { IsString, IsNumber, IsPositive, IsOptional, IsBoolean, IsArray, Min } from 'class-validator';
import * as http from 'http';

class SetBalanceDto {
  @IsNumber()
  @Min(0)
  balanceDays: number;
}

class FileTimeOffDto {
  @IsString()
  employeeId: string;

  @IsString()
  locationId: string;

  @IsNumber()
  @IsPositive()
  daysRequested: number;

  @IsString()
  requestId: string;
}

class AnniversaryBonusDto {
  @IsNumber()
  @IsPositive()
  bonusDays: number;
}

class ResetDto {
  @IsOptional()
  @IsArray()
  seedData?: { employeeId: string; locationId: string; balanceDays: number }[];
}

class ConfigDto {
  @IsOptional()
  @IsBoolean()
  omitErrors?: boolean;

  @IsOptional()
  @IsNumber()
  simulateDelay?: number;
}

class BatchPushDto {
  @IsString()
  readyOnBatchUrl: string;

  @IsString()
  apiKey: string;
}

@Controller('hcm')
export class HcmController {
  constructor(private hcmService: HcmService) {}

  // Real-time balance fetch
  @Get('balances/:employeeId/:locationId')
  async getBalance(@Param('employeeId') employeeId: string, @Param('locationId') locationId: string) {
    await this.hcmService.maybeDelay();
    const balance = this.hcmService.getBalance(employeeId, locationId);
    if (!balance) {
      throw new HttpException('Balance not found', HttpStatus.NOT_FOUND);
    }
    return balance;
  }

  // Set balance (admin - for test setup)
  @Post('admin/balances/:employeeId/:locationId')
  setBalance(
    @Param('employeeId') employeeId: string,
    @Param('locationId') locationId: string,
    @Body() dto: SetBalanceDto,
  ) {
    return this.hcmService.setBalance(employeeId, locationId, dto.balanceDays);
  }

  // File time-off request
  @Post('time-off')
  async fileTimeOff(@Body() dto: FileTimeOffDto) {
    await this.hcmService.maybeDelay();
    const result = this.hcmService.fileTimeOff(dto.employeeId, dto.locationId, dto.daysRequested, dto.requestId);
    if (!result.success) {
      throw new HttpException({ message: result.error }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    return { referenceId: result.referenceId };
  }

  // Cancel time-off
  @Delete('time-off/:referenceId')
  cancelTimeOff(@Param('referenceId') referenceId: string) {
    const result = this.hcmService.cancelTimeOff(referenceId);
    if (!result.success) {
      throw new HttpException({ message: result.error }, HttpStatus.NOT_FOUND);
    }
    return { message: 'Cancelled successfully' };
  }

  // Simulate work anniversary bonus
  @Post('admin/simulate/anniversary/:employeeId')
  anniversaryBonus(@Param('employeeId') employeeId: string, @Body() dto: AnniversaryBonusDto) {
    const updated = this.hcmService.addAnniversaryBonus(employeeId, dto.bonusDays);
    return { message: `Added ${dto.bonusDays} days to ${updated.length} balance records`, updated };
  }

  // Trigger batch push to ReadyOn
  @Post('admin/batch-push')
  async batchPush(@Body() dto: BatchPushDto) {
    const allBalances = this.hcmService.getAllBalances();
    const payload = JSON.stringify({ balances: allBalances });
    const url = new URL(dto.readyOnBatchUrl);
    return new Promise((resolve, reject) => {
      const req = http.request({
        hostname: url.hostname,
        port: url.port || 80,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          'x-api-key': dto.apiKey,
        },
      }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => resolve({ pushed: allBalances.length, response: JSON.parse(data || '{}') }));
      });
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  }

  // Reset state (for test isolation)
  @Post('admin/reset')
  reset(@Body() dto: ResetDto) {
    this.hcmService.reset(dto.seedData);
    return { message: 'HCM state reset successfully' };
  }

  // Configure behavior
  @Post('admin/config')
  setConfig(@Body() dto: ConfigDto) {
    this.hcmService.setConfig(dto);
    return this.hcmService.getConfig();
  }

  // Get all balances (for test inspection)
  @Get('admin/balances')
  getAllBalances() {
    return this.hcmService.getAllBalances();
  }
}
