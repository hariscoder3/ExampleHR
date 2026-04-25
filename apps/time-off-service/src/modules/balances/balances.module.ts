import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TimeOffBalance } from './balance.entity';
import { BalanceSyncLog } from './balance-sync-log.entity';
import { Employee } from '../employees/employee.entity';
import { Location } from '../locations/location.entity';
import { BalancesService } from './balances.service';
import { BalancesController } from './balances.controller';

@Module({
  imports: [TypeOrmModule.forFeature([TimeOffBalance, BalanceSyncLog, Employee, Location])],
  providers: [BalancesService],
  controllers: [BalancesController],
  exports: [BalancesService],
})
export class BalancesModule {}
