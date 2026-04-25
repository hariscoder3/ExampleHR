import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn, CreateDateColumn, UpdateDateColumn, Unique, Check } from 'typeorm';
import { Employee } from '../employees/employee.entity';
import { Location } from '../locations/location.entity';

@Entity('time_off_balances')
@Unique(['employeeId', 'locationId'])
@Check(`"balanceDays" >= 0`)
@Check(`"version" >= 1`)
export class TimeOffBalance {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  employeeId: string;

  @ManyToOne(() => Employee, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'employeeId' })
  employee: Employee;

  @Column()
  locationId: string;

  @ManyToOne(() => Location, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'locationId' })
  location: Location;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  balanceDays: number;

  @Column({ default: 1 })
  version: number;

  @Column({ nullable: true })
  lastSyncedAt: Date;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
