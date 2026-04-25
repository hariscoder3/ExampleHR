import { Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Employee, UserRole } from './employee.entity';

@Injectable()
export class EmployeesService implements OnModuleInit {
  constructor(
    @InjectRepository(Employee)
    private repo: Repository<Employee>,
  ) {}

  async onModuleInit() {
    const count = await this.repo.count();
    if (count === 0) {
      await this.repo.save([
        { name: 'Alice Employee', email: 'alice@readyon.com', role: UserRole.EMPLOYEE, password: 'password123' },
        { name: 'Bob Employee', email: 'bob@readyon.com', role: UserRole.EMPLOYEE, password: 'password123' },
        { name: 'Carol Manager', email: 'carol@readyon.com', role: UserRole.MANAGER, password: 'password123' },
      ]);
    }
  }

  findAll() {
    return this.repo.find();
  }

  async findOne(id: string) {
    const emp = await this.repo.findOne({ where: { id } });
    if (!emp) throw new NotFoundException(`Employee ${id} not found`);
    return emp;
  }
}
