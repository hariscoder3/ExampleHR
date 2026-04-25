import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn, CreateDateColumn, UpdateDateColumn, Check, Index } from 'typeorm';
import { Employee } from '../employees/employee.entity';
import { Location } from '../locations/location.entity';

export enum RequestStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
}

@Entity('time_off_requests')
@Check(`"status" IN ('PENDING','APPROVED','REJECTED','CANCELLED')`)
@Check(`"daysRequested" > 0`)
@Check(`"endDate" >= "startDate"`)
@Index(['employeeId', 'locationId', 'status'])
@Index(['status'])
@Index(['needsReview'])
@Index(['hcmReferenceId'], { unique: true, where: '"hcmReferenceId" IS NOT NULL' })
export class TimeOffRequest {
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

  @Column({ type: 'date' })
  startDate: string;

  @Column({ type: 'date' })
  endDate: string;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  daysRequested: number;

  @Column({ type: 'varchar', default: RequestStatus.PENDING })
  status: RequestStatus;

  @Column({ nullable: true })
  hcmReferenceId: string;

  @Column({ nullable: true, type: 'text' })
  rejectionReason: string;

  @Column({ default: false })
  needsReview: boolean;

  @Column({ nullable: true, type: 'text' })
  reviewReason: string;

  @Column({ nullable: true })
  submittedToHcmAt: Date;

  @Column({ nullable: true })
  approvedBy: string;

  @Column({ nullable: true })
  approvedAt: Date;

  @Column({ nullable: true })
  rejectedAt: Date;

  @Column({ nullable: true })
  cancelledAt: Date;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
