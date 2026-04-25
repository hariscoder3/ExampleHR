import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ForbiddenException } from '@nestjs/common';

import { RequestsService } from '../../src/modules/requests/requests.service';
import { TimeOffRequest, RequestStatus } from '../../src/modules/requests/time-off-request.entity';
import { BalancesService } from '../../src/modules/balances/balances.service';
import { HcmClientService } from '../../src/modules/hcm/hcm-client.service';
import { CreateRequestDto } from '../../src/modules/requests/dto/create-request.dto';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRequest(overrides: Partial<TimeOffRequest> = {}): TimeOffRequest {
  return Object.assign(new TimeOffRequest(), {
    id: 'req-uuid-1',
    employeeId: 'emp-1',
    locationId: 'loc-1',
    startDate: '2025-06-01',
    endDate: '2025-06-05',
    daysRequested: 5,
    status: RequestStatus.PENDING,
    hcmReferenceId: null,
    rejectionReason: null,
    submittedToHcmAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
}

function makeDto(overrides: Partial<CreateRequestDto> = {}): CreateRequestDto {
  return Object.assign(new CreateRequestDto(), {
    locationId: 'loc-1',
    startDate: '2025-06-01',
    endDate: '2025-06-05',
    daysRequested: 5,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('RequestsService (unit)', () => {
  let service: RequestsService;
  let balancesService: jest.Mocked<BalancesService>;
  let hcmClientService: jest.Mocked<HcmClientService>;

  const mockRequestRepo = {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RequestsService,
        {
          provide: getRepositoryToken(TimeOffRequest),
          useValue: mockRequestRepo,
        },
        {
          provide: BalancesService,
          useValue: {
            getEffectiveBalance: jest.fn(),
            deductBalance: jest.fn(),
            creditBalance: jest.fn(),
            findBalance: jest.fn(),
          },
        },
        {
          provide: HcmClientService,
          useValue: {
            fileTimeOff: jest.fn(),
            cancelTimeOff: jest.fn(),
            getBalance: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<RequestsService>(RequestsService);
    balancesService = module.get(BalancesService);
    hcmClientService = module.get(HcmClientService);
  });

  // -------------------------------------------------------------------------
  // create
  // -------------------------------------------------------------------------

  describe('create', () => {
    it('creates a PENDING request when effective balance is sufficient', async () => {
      balancesService.getEffectiveBalance.mockResolvedValue({
        balance: {} as any,
        effectiveDays: 10,
        pendingDays: 0,
      });

      const dto = makeDto({ daysRequested: 5 });
      const savedRequest = makeRequest();
      mockRequestRepo.create.mockReturnValue(savedRequest);
      mockRequestRepo.save.mockResolvedValue(savedRequest);

      const result = await service.create('emp-1', dto);

      expect(result.status).toBe(RequestStatus.PENDING);
      expect(mockRequestRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'emp-1',
          locationId: 'loc-1',
          daysRequested: 5,
          status: RequestStatus.PENDING,
        }),
      );
      expect(mockRequestRepo.save).toHaveBeenCalledWith(savedRequest);
    });

    it('throws BadRequestException when effective balance is insufficient', async () => {
      balancesService.getEffectiveBalance.mockResolvedValue({
        balance: {} as any,
        effectiveDays: 2,  // only 2 days available
        pendingDays: 8,
      });

      const dto = makeDto({ daysRequested: 5 }); // requesting 5

      await expect(service.create('emp-1', dto)).rejects.toThrow(BadRequestException);
      expect(mockRequestRepo.save).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // cancel
  // -------------------------------------------------------------------------

  describe('cancel', () => {
    it('changes status to CANCELLED for a PENDING request owned by the employee', async () => {
      const req = makeRequest({ employeeId: 'emp-1', status: RequestStatus.PENDING });
      mockRequestRepo.findOne.mockResolvedValue(req);
      mockRequestRepo.save.mockResolvedValue({ ...req, status: RequestStatus.CANCELLED });

      const result = await service.cancel('req-uuid-1', 'emp-1');

      expect(result.status).toBe(RequestStatus.CANCELLED);
      expect(mockRequestRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: RequestStatus.CANCELLED }),
      );
    });

    it('throws ForbiddenException when employee tries to cancel another employee request', async () => {
      const req = makeRequest({ employeeId: 'emp-1', status: RequestStatus.PENDING });
      mockRequestRepo.findOne.mockResolvedValue(req);

      await expect(service.cancel('req-uuid-1', 'emp-OTHER')).rejects.toThrow(ForbiddenException);
    });

    it('throws BadRequestException when request is not in PENDING status', async () => {
      const req = makeRequest({ employeeId: 'emp-1', status: RequestStatus.APPROVED });
      mockRequestRepo.findOne.mockResolvedValue(req);

      await expect(service.cancel('req-uuid-1', 'emp-1')).rejects.toThrow(BadRequestException);
    });
  });

  // -------------------------------------------------------------------------
  // approve
  // -------------------------------------------------------------------------

  describe('approve', () => {
    it('marks request APPROVED and deducts balance when HCM accepts', async () => {
      const req = makeRequest({ status: RequestStatus.PENDING, daysRequested: 5 });
      mockRequestRepo.findOne.mockResolvedValue(req);
      balancesService.getEffectiveBalance.mockResolvedValue({
        balance: {} as any,
        effectiveDays: 0,   // effective is 0 because request already counted in pending
        pendingDays: 5,
      });
      hcmClientService.fileTimeOff.mockResolvedValue({ referenceId: 'hcm-ref-123' });
      balancesService.deductBalance.mockResolvedValue({} as any);
      mockRequestRepo.save.mockImplementation((r: TimeOffRequest) => Promise.resolve(r));

      const result = await service.approve('req-uuid-1', 'mgr-1');

      expect(result.status).toBe(RequestStatus.APPROVED);
      expect(result.hcmReferenceId).toBe('hcm-ref-123');
      expect(balancesService.deductBalance).toHaveBeenCalledWith(
        'emp-1',
        'loc-1',
        5,
        'manager:mgr-1',
      );
    });

    it('marks request REJECTED when HCM returns a 422 (insufficient balance)', async () => {
      const req = makeRequest({ status: RequestStatus.PENDING, daysRequested: 5 });
      mockRequestRepo.findOne.mockResolvedValue(req);
      balancesService.getEffectiveBalance.mockResolvedValue({
        balance: {} as any,
        effectiveDays: 0,
        pendingDays: 5,
      });

      const hcmError: any = new Error('HCM rejected: Insufficient balance');
      hcmError.response = { data: { message: 'Insufficient balance at HCM' }, status: 422 };
      hcmClientService.fileTimeOff.mockRejectedValue(hcmError);
      mockRequestRepo.save.mockImplementation((r: TimeOffRequest) => Promise.resolve(r));

      const result = await service.approve('req-uuid-1', 'mgr-1');

      expect(result.status).toBe(RequestStatus.REJECTED);
      expect(balancesService.deductBalance).not.toHaveBeenCalled();
    });

    it('marks request REJECTED when HCM is unreachable', async () => {
      const req = makeRequest({ status: RequestStatus.PENDING, daysRequested: 5 });
      mockRequestRepo.findOne.mockResolvedValue(req);
      balancesService.getEffectiveBalance.mockResolvedValue({
        balance: {} as any,
        effectiveDays: 0,
        pendingDays: 5,
      });

      hcmClientService.fileTimeOff.mockRejectedValue(new Error('ECONNREFUSED'));
      mockRequestRepo.save.mockImplementation((r: TimeOffRequest) => Promise.resolve(r));

      const result = await service.approve('req-uuid-1', 'mgr-1');

      expect(result.status).toBe(RequestStatus.REJECTED);
      expect(result.rejectionReason).toContain('ECONNREFUSED');
      expect(balancesService.deductBalance).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when request is not in PENDING status', async () => {
      const req = makeRequest({ status: RequestStatus.APPROVED });
      mockRequestRepo.findOne.mockResolvedValue(req);

      await expect(service.approve('req-uuid-1', 'mgr-1')).rejects.toThrow(BadRequestException);
    });

    it('HCM approves but local deduct fails → compensating HCM cancel succeeds → status REJECTED, no needsReview', async () => {
      const req = makeRequest({ status: RequestStatus.PENDING, daysRequested: 5 });
      mockRequestRepo.findOne.mockResolvedValue(req);
      balancesService.getEffectiveBalance.mockResolvedValue({
        balance: {} as any,
        effectiveDays: 0,
        pendingDays: 5,
      });
      hcmClientService.fileTimeOff.mockResolvedValue({ referenceId: 'hcm-ref-abc' });
      balancesService.deductBalance.mockRejectedValue(new Error('Local DB write failed'));
      hcmClientService.cancelTimeOff.mockResolvedValue(undefined);
      mockRequestRepo.save.mockImplementation((r: TimeOffRequest) => Promise.resolve(r));

      const result = await service.approve('req-uuid-1', 'mgr-1');

      expect(hcmClientService.cancelTimeOff).toHaveBeenCalledWith('hcm-ref-abc');
      expect(result.status).toBe(RequestStatus.REJECTED);
      expect(result.rejectionReason).toContain('Local deduction failed');
      expect(result.needsReview).toBeFalsy();
    });

    it('HCM approves, local deduct fails, compensating cancel ALSO fails → needsReview=true, manual reconciliation flag', async () => {
      const req = makeRequest({ status: RequestStatus.PENDING, daysRequested: 5 });
      mockRequestRepo.findOne.mockResolvedValue(req);
      balancesService.getEffectiveBalance.mockResolvedValue({
        balance: {} as any,
        effectiveDays: 0,
        pendingDays: 5,
      });
      hcmClientService.fileTimeOff.mockResolvedValue({ referenceId: 'hcm-ref-xyz' });
      balancesService.deductBalance.mockRejectedValue(new Error('Local DB write failed'));
      hcmClientService.cancelTimeOff.mockRejectedValue(new Error('HCM unreachable during cancel'));
      mockRequestRepo.save.mockImplementation((r: TimeOffRequest) => Promise.resolve(r));

      const result = await service.approve('req-uuid-1', 'mgr-1');

      expect(hcmClientService.cancelTimeOff).toHaveBeenCalledWith('hcm-ref-xyz');
      expect(result.status).toBe(RequestStatus.REJECTED);
      expect(result.needsReview).toBe(true);
      expect(result.reviewReason).toContain('Compensating HCM cancel failed');
    });
  });

  // -------------------------------------------------------------------------
  // reject
  // -------------------------------------------------------------------------

  describe('reject', () => {
    it('marks request REJECTED with the provided reason', async () => {
      const req = makeRequest({ status: RequestStatus.PENDING });
      mockRequestRepo.findOne.mockResolvedValue(req);
      mockRequestRepo.save.mockImplementation((r: TimeOffRequest) => Promise.resolve(r));

      const result = await service.reject('req-uuid-1', 'Vacation overlap');

      expect(result.status).toBe(RequestStatus.REJECTED);
      expect(result.rejectionReason).toBe('Vacation overlap');
    });

    it('throws BadRequestException when request is not in PENDING status', async () => {
      const req = makeRequest({ status: RequestStatus.CANCELLED });
      mockRequestRepo.findOne.mockResolvedValue(req);

      await expect(service.reject('req-uuid-1', 'some reason')).rejects.toThrow(BadRequestException);
    });
  });
});
