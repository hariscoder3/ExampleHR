import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Employee } from '../employees/employee.entity';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(Employee)
    private employeeRepository: Repository<Employee>,
    private jwtService: JwtService,
  ) {}

  async login(email: string, password: string) {
    const employee = await this.employeeRepository
      .createQueryBuilder('e')
      .addSelect('e.password')
      .where('e.email = :email', { email })
      .getOne();

    if (!employee || password !== employee.password) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const payload = { sub: employee.id, email: employee.email, role: employee.role };
    return {
      access_token: this.jwtService.sign(payload),
      employee: { id: employee.id, name: employee.name, email: employee.email, role: employee.role },
    };
  }
}
