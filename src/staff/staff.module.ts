import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MastersController } from './masters.controller';
import { InstructorsController } from './instructors.controller';
import { MastersService } from './masters.service';
import { InstructorsService } from './instructors.service';

@Module({
  imports: [AuthModule],
  controllers: [MastersController, InstructorsController],
  providers: [MastersService, InstructorsService],
  exports: [MastersService, InstructorsService],
})
export class StaffModule {}
