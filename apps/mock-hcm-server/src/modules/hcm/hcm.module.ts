import { Module } from '@nestjs/common';
import { HcmService } from './hcm.service';
import { HcmController } from './hcm.controller';

@Module({
  providers: [HcmService],
  controllers: [HcmController],
})
export class HcmModule {}
