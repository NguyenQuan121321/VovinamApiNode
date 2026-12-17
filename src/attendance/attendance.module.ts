import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { StudentsModule } from '../students/students.module';
import { AttendanceWorkflowController } from './attendance-workflow.controller';
import { AttendanceWorkflowService } from './attendance-workflow.service';
import { AttendanceController } from './attendance.controller';
import { AttendanceService } from './attendance.service';

/** Attendance read surface, reports, and v20 schedule-keyed workflow + R6 unlock trail. */
@Module({
  imports: [AuthModule, StudentsModule],
  controllers: [AttendanceController, AttendanceWorkflowController],
  providers: [AttendanceService, AttendanceWorkflowService],
})
export class AttendanceModule {}
