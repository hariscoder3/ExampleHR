import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Location } from './location.entity';

@Injectable()
export class LocationsService implements OnModuleInit {
  constructor(
    @InjectRepository(Location)
    private repo: Repository<Location>,
  ) {}

  async onModuleInit() {
    const count = await this.repo.count();
    if (count === 0) {
      await this.repo.save([
        { name: 'New York', code: 'NYC' },
        { name: 'London', code: 'LDN' },
        { name: 'Dubai', code: 'DXB' },
      ]);
    }
  }
}
