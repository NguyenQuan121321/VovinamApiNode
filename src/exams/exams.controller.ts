import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import {
  AddExamCandidatesDto,
  ApproveBeltExamDto,
  CreateBeltExamDto,
  ExamResultDto,
  ListExamCandidatesQueryDto,
  ListExamRegistrationsQueryDto,
  ListExamsQueryDto,
  RegisterExamDto,
  RejectBeltExamDto,
  ReviewExamCandidatesDto,
  UnlockBeltExamResultsDto,
  UpdateBeltExamDto,
} from './dto/exams.dto';
import { ExamsService } from './exams.service';

@ApiTags('Exams')
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class ExamsController {
  constructor(private readonly exams: ExamsService) {}

  @Get('belt-exams')
  @RequirePermission('exams', 'V')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListExamsQueryDto) {
    return this.exams.list(user, query);
  }

  @Get('belt-exams/:id')
  @RequirePermission('exams', 'V')
  getById(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.exams.getById(user, id);
  }

  @Post('belt-exams')
  @RequirePermission('exams', 'C')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateBeltExamDto) {
    return this.exams.create(user, dto);
  }

  @Patch('belt-exams/:id')
  @RequirePermission('exams', 'E')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateBeltExamDto,
  ) {
    return this.exams.update(user, id, dto);
  }

  @Delete('belt-exams/:id')
  @RequirePermission('exams', 'D')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.exams.remove(user, id);
  }

  @Post('belt-exams/:id/actions/approve')
  @HttpCode(200)
  @RequirePermission('exams', 'A')
  approveExam(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: ApproveBeltExamDto,
  ) {
    return this.exams.approveExam(user, id, dto);
  }

  @Post('belt-exams/:id/actions/reject')
  @HttpCode(200)
  @RequirePermission('exams', 'A')
  rejectExam(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: RejectBeltExamDto,
  ) {
    return this.exams.rejectExam(user, id, dto);
  }

  @Get('belt-exams/:id/candidates')
  @RequirePermission('exams', 'V')
  listCandidates(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Query() query: ListExamCandidatesQueryDto,
  ) {
    return this.exams.listCandidates(user, id, query);
  }

  @Post('belt-exams/:id/candidates')
  @RequirePermission('exams', 'C')
  addCandidates(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: AddExamCandidatesDto,
  ) {
    return this.exams.addCandidates(user, id, dto);
  }

  @Post('belt-exams/:id/candidates/review')
  @HttpCode(200)
  @RequirePermission('exams', 'A')
  reviewCandidates(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: ReviewExamCandidatesDto,
  ) {
    return this.exams.reviewCandidates(user, id, dto);
  }

  @Post('belt-exams/:id/send-fees')
  @HttpCode(200)
  @RequirePermission('exams', 'A')
  sendFees(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.exams.sendFees(user, id);
  }

  @Post('belt-exams/:id/complete')
  @HttpCode(200)
  @RequirePermission('exams', 'A')
  complete(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.exams.complete(user, id);
  }

  @Post('belt-exams/:id/lock-results')
  @HttpCode(200)
  @RequirePermission('exams', 'A')
  lockResults(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.exams.lockResults(user, id);
  }

  @Post('belt-exams/:id/unlock-results')
  @HttpCode(200)
  @Roles('ADMIN')
  @RequirePermission('exams', 'A')
  unlockResults(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UnlockBeltExamResultsDto,
  ) {
    return this.exams.unlockResults(user, id, dto);
  }

  /** Legacy v3 STUDENT/PARENT registration (guard 7.3); issues EXAM_FEE invoice. */
  @Post('belt-exams/:id/register')
  @Roles('STUDENT', 'PARENT')
  register(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: RegisterExamDto,
  ) {
    return this.exams.register(user, id, dto);
  }

  /** Legacy v3 student exam registration history (guard 7.3). */
  @Get('exam-registrations')
  listStudentRegistrations(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListExamRegistrationsQueryDto,
  ) {
    return this.exams.listStudentRegistrations(user, query.studentId, query);
  }

  /** Legacy v3 registration result entry (ADMIN/INSTRUCTOR). */
  @Post('exam-registrations/:id/result')
  @Roles('ADMIN', 'INSTRUCTOR')
  @HttpCode(200)
  recordResult(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: ExamResultDto,
  ) {
    return this.exams.recordResult(user, id, dto);
  }
}
