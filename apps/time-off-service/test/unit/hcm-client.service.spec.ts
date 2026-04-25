import { Test, TestingModule } from '@nestjs/testing';
import { HttpService } from '@nestjs/axios';
import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { AxiosResponse } from 'axios';

import { HcmClientService, FileTimeOffPayload } from '../../src/modules/hcm/hcm-client.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function axiosResponse<T>(data: T, status = 200): AxiosResponse<T> {
  return {
    data,
    status,
    statusText: 'OK',
    headers: {},
    config: { headers: {} } as any,
  };
}

function axiosError(status: number, message: string): any {
  const err: any = new Error(`Request failed with status code ${status}`);
  err.response = { status, data: { message } };
  return err;
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('HcmClientService (unit)', () => {
  let service: HcmClientService;
  let httpService: jest.Mocked<HttpService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HcmClientService,
        {
          provide: HttpService,
          useValue: {
            get: jest.fn(),
            post: jest.fn(),
            delete: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<HcmClientService>(HcmClientService);
    httpService = module.get(HttpService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // -------------------------------------------------------------------------
  // getBalance
  // -------------------------------------------------------------------------

  describe('getBalance', () => {
    it('returns balance data on a successful HCM response', async () => {
      const balancePayload = { employeeId: 'emp-1', locationId: 'loc-1', balanceDays: 10 };
      httpService.get.mockReturnValue(of(axiosResponse(balancePayload)));

      const result = await service.getBalance('emp-1', 'loc-1');

      expect(result).toEqual(balancePayload);
      expect(httpService.get).toHaveBeenCalledWith(
        expect.stringContaining('/hcm/balances/emp-1/loc-1'),
        expect.objectContaining({ timeout: 5000 }),
      );
    });

    it('throws InternalServerErrorException when HCM is unreachable', async () => {
      httpService.get.mockReturnValue(throwError(() => new Error('ECONNREFUSED')));

      await expect(service.getBalance('emp-1', 'loc-1')).rejects.toThrow(
        InternalServerErrorException,
      );
    });
  });

  // -------------------------------------------------------------------------
  // fileTimeOff
  // -------------------------------------------------------------------------

  describe('fileTimeOff', () => {
    const payload: FileTimeOffPayload = {
      employeeId: 'emp-1',
      locationId: 'loc-1',
      daysRequested: 5,
      requestId: 'req-uuid-1',
    };

    it('returns referenceId on HCM success', async () => {
      httpService.post.mockReturnValue(of(axiosResponse({ referenceId: 'hcm-ref-abc' })));

      const result = await service.fileTimeOff(payload);

      expect(result.referenceId).toBe('hcm-ref-abc');
      expect(httpService.post).toHaveBeenCalledWith(
        expect.stringContaining('/hcm/time-off'),
        payload,
        expect.objectContaining({ timeout: 10000 }),
      );
    });

    it('throws BadRequestException preserving HCM message on 422 response', async () => {
      httpService.post.mockReturnValue(
        throwError(() => axiosError(422, 'Insufficient balance. Available: 2, Requested: 5')),
      );

      await expect(service.fileTimeOff(payload)).rejects.toThrow(BadRequestException);
      await expect(service.fileTimeOff(payload)).rejects.toThrow(
        /Insufficient balance/,
      );
    });

    it('throws BadRequestException preserving HCM message on 400 response', async () => {
      httpService.post.mockReturnValue(
        throwError(() => axiosError(400, 'Invalid employee/location combination')),
      );

      await expect(service.fileTimeOff(payload)).rejects.toThrow(BadRequestException);
    });

    it('throws InternalServerErrorException on network timeout', async () => {
      const timeoutErr: any = new Error('timeout of 10000ms exceeded');
      timeoutErr.code = 'ECONNABORTED';
      httpService.post.mockReturnValue(throwError(() => timeoutErr));

      await expect(service.fileTimeOff(payload)).rejects.toThrow(
        InternalServerErrorException,
      );
    });
  });

  // -------------------------------------------------------------------------
  // cancelTimeOff
  // -------------------------------------------------------------------------

  describe('cancelTimeOff', () => {
    it('resolves successfully on HCM 200', async () => {
      httpService.delete.mockReturnValue(of(axiosResponse({ message: 'Cancelled successfully' })));

      await expect(service.cancelTimeOff('hcm-ref-abc')).resolves.toBeUndefined();
      expect(httpService.delete).toHaveBeenCalledWith(
        expect.stringContaining('/hcm/time-off/hcm-ref-abc'),
        expect.objectContaining({ timeout: 5000 }),
      );
    });

    it('throws InternalServerErrorException on HCM failure', async () => {
      httpService.delete.mockReturnValue(
        throwError(() => axiosError(404, 'Reference ID not found')),
      );

      await expect(service.cancelTimeOff('bad-ref')).rejects.toThrow(
        InternalServerErrorException,
      );
    });
  });
});
