import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './modules/auth/auth.module';
import { EmployeesModule } from './modules/employees/employees.module';
import { LocationsModule } from './modules/locations/locations.module';
import { BalancesModule } from './modules/balances/balances.module';
import { RequestsModule } from './modules/requests/requests.module';
import { HcmModule } from './modules/hcm/hcm.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: 'database.sqlite',
      synchronize: true,
      autoLoadEntities: true,
    }),
    AuthModule,
    EmployeesModule,
    LocationsModule,
    BalancesModule,
    RequestsModule,
    HcmModule,
  ],
})
export class AppModule {}
