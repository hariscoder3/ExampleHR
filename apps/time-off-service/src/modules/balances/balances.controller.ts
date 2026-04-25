import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { UserRole, Employee } from '../employees/employee.entity';
import { BalancesService } from './balances.service';

@Controller('balances')
@UseGuards(JwtAuthGuard, RolesGuard)
export class BalancesController {
  constructor(private balancesService: BalancesService) {}

  @Get('me/:locationId')
  @Roles(UserRole.EMPLOYEE)
  getMyBalance(@CurrentUser() user: Employee, @Param('locationId') locationId: string) {
    return this.balancesService.getEffectiveBalance(user.id, locationId);
  }

  @Get('employee/:employeeId')
  @Roles(UserRole.MANAGER)
  getEmployeeBalances(@Param('employeeId') employeeId: string) {
    return this.balancesService.findAllForEmployee(employeeId);
  }

  @Get('employee/:employeeId/location/:locationId/logs')
  @Roles(UserRole.MANAGER)
  getSyncLogs(@Param('employeeId') employeeId: string, @Param('locationId') locationId: string) {
    return this.balancesService.getSyncLogs(employeeId, locationId);
  }
}
