import { Controller, Get, Post, Delete, Patch, Body, Param, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { UserRole, Employee } from '../employees/employee.entity';
import { RequestsService } from './requests.service';
import { CreateRequestDto } from './dto/create-request.dto';
import { RejectRequestDto } from './dto/reject-request.dto';
import { RequestStatus } from './time-off-request.entity';

@Controller('time-off/requests')
@UseGuards(JwtAuthGuard, RolesGuard)
export class RequestsController {
  constructor(private requestsService: RequestsService) {}

  @Post()
  @Roles(UserRole.EMPLOYEE)
  create(@CurrentUser() user: Employee, @Body() dto: CreateRequestDto) {
    return this.requestsService.create(user.id, dto);
  }

  @Get()
  findAll(
    @CurrentUser() user: Employee,
    @Query('status') status?: RequestStatus,
    @Query('needsReview') needsReview?: string,
  ) {
    const needsReviewFilter = needsReview === 'true' ? true : undefined;
    if (user.role === UserRole.MANAGER) {
      return this.requestsService.findAll(undefined, status, needsReviewFilter);
    }
    return this.requestsService.findAll(user.id, status, needsReviewFilter);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.requestsService.findOne(id);
  }

  @Delete(':id')
  @Roles(UserRole.EMPLOYEE)
  cancel(@CurrentUser() user: Employee, @Param('id') id: string) {
    return this.requestsService.cancel(id, user.id);
  }

  @Patch(':id/approve')
  @Roles(UserRole.MANAGER)
  approve(@CurrentUser() user: Employee, @Param('id') id: string) {
    return this.requestsService.approve(id, user.id);
  }

  @Patch(':id/reject')
  @Roles(UserRole.MANAGER)
  reject(@Param('id') id: string, @Body() dto: RejectRequestDto) {
    return this.requestsService.reject(id, dto.reason);
  }
}
