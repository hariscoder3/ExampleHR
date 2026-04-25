import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TimeOffRequest, RequestStatus } from './time-off-request.entity';
import { BalancesService } from '../balances/balances.service';
import { HcmClientService } from '../hcm/hcm-client.service';
import { CreateRequestDto } from './dto/create-request.dto';
import { SyncType } from '../balances/balance-sync-log.entity';

@Injectable()
export class RequestsService {
  constructor(
    @InjectRepository(TimeOffRequest)
    private requestRepo: Repository<TimeOffRequest>,
    private balancesService: BalancesService,
    private hcmClientService: HcmClientService,
  ) {}

  async create(employeeId: string, dto: CreateRequestDto): Promise<TimeOffRequest> {
    const { effectiveDays } = await this.balancesService.getEffectiveBalance(employeeId, dto.locationId);
    if (effectiveDays < dto.daysRequested) {
      throw new BadRequestException(
        `Insufficient balance. Effective balance: ${effectiveDays} days, requested: ${dto.daysRequested} days.`,
      );
    }

    const request = this.requestRepo.create({
      employeeId,
      locationId: dto.locationId,
      startDate: dto.startDate,
      endDate: dto.endDate,
      daysRequested: dto.daysRequested,
      status: RequestStatus.PENDING,
    });
    return this.requestRepo.save(request);
  }

  async findAll(
    employeeId?: string,
    status?: RequestStatus,
    needsReview?: boolean,
  ): Promise<TimeOffRequest[]> {
    const where: any = {};
    if (employeeId) where.employeeId = employeeId;
    if (status) where.status = status;
    if (needsReview !== undefined) where.needsReview = needsReview;
    return this.requestRepo.find({ where, order: { createdAt: 'DESC' } });
  }

  async findOne(id: string): Promise<TimeOffRequest> {
    const req = await this.requestRepo.findOne({ where: { id } });
    if (!req) throw new NotFoundException(`Request ${id} not found`);
    return req;
  }

  async cancel(id: string, employeeId: string): Promise<TimeOffRequest> {
    const req = await this.findOne(id);
    if (req.employeeId !== employeeId) throw new ForbiddenException('Cannot cancel another employee request');
    if (req.status !== RequestStatus.PENDING) {
      throw new BadRequestException(`Cannot cancel a request in status: ${req.status}`);
    }
    req.status = RequestStatus.CANCELLED;
    req.cancelledAt = new Date();
    return this.requestRepo.save(req);
  }

  async approve(id: string, managerId: string): Promise<TimeOffRequest> {
    const req = await this.findOne(id);
    if (req.status !== RequestStatus.PENDING) {
      throw new BadRequestException(`Cannot approve a request in status: ${req.status}`);
    }

    // Defensive local check before calling HCM
    const { effectiveDays } = await this.balancesService.getEffectiveBalance(req.employeeId, req.locationId);
    // effectiveDays already excludes THIS request's daysRequested (it's PENDING)
    // Reconstruct the "balance net of other pending requests" by adding this
    // request's days back in.
    const requestDays = parseFloat(req.daysRequested as any);
    const balanceMinusOtherPending = effectiveDays + requestDays;
    if (balanceMinusOtherPending < requestDays) {
      req.status = RequestStatus.REJECTED;
      req.rejectionReason = 'Insufficient balance (local defensive check)';
      req.rejectedAt = new Date();
      return this.requestRepo.save(req);
    }

    // Submit to HCM
    let hcmResult: { referenceId: string } | undefined;
    try {
      req.submittedToHcmAt = new Date();
      hcmResult = await this.hcmClientService.fileTimeOff({
        employeeId: req.employeeId,
        locationId: req.locationId,
        daysRequested: requestDays,
        requestId: req.id,
      });

      // HCM approved
      req.status = RequestStatus.APPROVED;
      req.hcmReferenceId = hcmResult.referenceId;
      req.approvedBy = managerId;
      req.approvedAt = new Date();
    } catch (err: any) {
      // HCM rejected or unreachable — reject the request
      req.status = RequestStatus.REJECTED;
      req.rejectionReason = err?.response?.data?.message || err?.message || 'HCM rejected the request';
      req.rejectedAt = new Date();
      return this.requestRepo.save(req);
    }

    // Deduct balance from local cache. If this fails, HCM has already filed
    // the time-off — attempt a compensating cancel to keep systems in sync.
    try {
      await this.balancesService.deductBalance(
        req.employeeId,
        req.locationId,
        requestDays,
        `manager:${managerId}`,
      );
    } catch (deductErr: any) {
      try {
        await this.hcmClientService.cancelTimeOff(hcmResult.referenceId);
        req.status = RequestStatus.REJECTED;
        req.rejectionReason = 'Local deduction failed; HCM refund attempted.';
        req.rejectedAt = new Date();
        req.approvedBy = null;
        req.approvedAt = null;
      } catch (cancelErr: any) {
        // Compensation also failed — flag for manual reconciliation.
        req.needsReview = true;
        req.reviewReason = 'Compensating HCM cancel failed. Manual reconciliation required.';
        req.status = RequestStatus.REJECTED;
        req.rejectionReason = 'Local deduction failed; HCM refund attempted.';
        req.rejectedAt = new Date();
        req.approvedBy = null;
        req.approvedAt = null;
      }
    }

    return this.requestRepo.save(req);
  }

  async reject(id: string, reason?: string): Promise<TimeOffRequest> {
    const req = await this.findOne(id);
    if (req.status !== RequestStatus.PENDING) {
      throw new BadRequestException(`Cannot reject a request in status: ${req.status}`);
    }
    req.status = RequestStatus.REJECTED;
    req.rejectionReason = reason || 'Rejected by manager';
    req.rejectedAt = new Date();
    return this.requestRepo.save(req);
  }
}
