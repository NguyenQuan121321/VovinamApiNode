import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ClassesController } from './classes.controller';
import { ClassesService } from './classes.service';
import { EnrollmentsController } from './enrollments.controller';
import { EnrollmentsService } from './enrollments.service';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';

/** Classes, schedules, enrollments (plan sections 6, 8; v20 V20-04). */
@Module({
  imports: [AuthModule],
  controllers: [ClassesController, EnrollmentsController, SchedulesController],
  providers: [ClassesService, EnrollmentsService, SchedulesService],
  exports: [ClassesService, SchedulesService],
})
export class ClassesModule {}
