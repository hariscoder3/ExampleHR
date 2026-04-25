import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Check, Index, ManyToOne, JoinColumn } from 'typeorm';
import { Employee } from '../employees/employee.entity';
import { Location } from '../locations/location.entity';

export enum SyncType {
  REALTIME = 'REALTIME',
  BATCH = 'BATCH',
  APPROVAL = 'APPROVAL',
}

@Entity('balance_sync_logs')
@Check(`"syncType" IN ('REALTIME','BATCH','APPROVAL')`)
@Index(['employeeId', 'locationId', 'createdAt'])
export class BalanceSyncLog {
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

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  previousBalance: number;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  newBalance: number;

  @Column({ type: 'varchar' })
  syncType: SyncType;

  @Column()
  triggeredBy: string;

  @CreateDateColumn()
  createdAt: Date;
}
