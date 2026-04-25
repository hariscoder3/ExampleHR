import { Injectable, InternalServerErrorException, BadRequestException } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';

export interface FileTimeOffPayload {
  employeeId: string;
  locationId: string;
  daysRequested: number;
  requestId: string;
}

export interface HcmBalance {
  employeeId: string;
  locationId: string;
  balanceDays: number;
}

@Injectable()
export class HcmClientService {
  private readonly hcmBaseUrl: string;

  constructor(private httpService: HttpService) {
    this.hcmBaseUrl = process.env.HCM_BASE_URL || 'http://localhost:3001';
  }

  async getBalance(employeeId: string, locationId: string): Promise<HcmBalance> {
    try {
      const { data } = await firstValueFrom(
        this.httpService.get(`${this.hcmBaseUrl}/hcm/balances/${employeeId}/${locationId}`, {
          timeout: 5000,
        }),
      );
      return data;
    } catch (err) {
      throw new InternalServerErrorException('HCM real-time balance fetch failed');
    }
  }

  async fileTimeOff(payload: FileTimeOffPayload): Promise<{ referenceId: string }> {
    try {
      const { data } = await firstValueFrom(
        this.httpService.post(`${this.hcmBaseUrl}/hcm/time-off`, payload, {
          timeout: 10000,
        }),
      );
      return data;
    } catch (err: any) {
      const status = err?.response?.status;
      const message = err?.response?.data?.message || err?.message;
      if (status === 422 || status === 400) {
        throw new BadRequestException(`HCM rejected: ${message}`);
      }
      throw new InternalServerErrorException(`HCM unavailable: ${message}`);
    }
  }

  async cancelTimeOff(referenceId: string): Promise<void> {
    try {
      await firstValueFrom(
        this.httpService.delete(`${this.hcmBaseUrl}/hcm/time-off/${referenceId}`, { timeout: 5000 }),
      );
    } catch (err) {
      throw new InternalServerErrorException('HCM cancellation failed');
    }
  }

  async seedInitialBalance(employeeId: string, locationId: string, balanceDays: number): Promise<void> {
    await firstValueFrom(
      this.httpService.post(
        `${this.hcmBaseUrl}/hcm/admin/balances/${employeeId}/${locationId}`,
        { balanceDays },
        { timeout: 5000 },
      ),
    );
  }
}
