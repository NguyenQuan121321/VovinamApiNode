import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { StudentsModule } from '../students/students.module';
import { BeltHistoryController } from './belt-history.controller';
import { BeltHistoryService } from './belt-history.service';
import { ExamResultsController } from './exam-results.controller';
import { ExamResultsService } from './exam-results.service';
import { ExamsController } from './exams.controller';
import { ExamsService } from './exams.service';

/** Belt exams, candidates, results, and append-only belt history. */
@Module({
  imports: [AuthModule, StudentsModule, BillingModule],
  controllers: [ExamsController, ExamResultsController, BeltHistoryController],
  providers: [ExamsService, ExamResultsService, BeltHistoryService],
})
export class ExamsModule {}
