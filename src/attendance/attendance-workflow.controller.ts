import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { AttendanceWorkflowService } from './attendance-workflow.service';
import {
  AttendanceWorkflowDatesQueryDto,
  AttendanceWorkflowSessionsQueryDto,
  CloseAttendanceSessionDto,
  CorrectAttendanceEntryDto,
  CreateUnlockRequestDto,
  MarkAttendancePresentDto,
  ReviewUnlockRequestDto,
  UndoAttendanceMarkDto,
} from './dto/attendance.dto';

@ApiTags('Attendance Workflow')
@Controller('attendance-workflow')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class AttendanceWorkflowController {
  constructor(private readonly workflow: AttendanceWorkflowService) {}

  @Get('dates')
  @RequirePermission('attendance', 'E')
  listDates(
    @CurrentUser() caller: AuthenticatedUser,
    @Query() query: AttendanceWorkflowDatesQueryDto,
  ) {
    return this.workflow.listDates(caller, query);
  }

  @Get('sessions')
  @RequirePermission('attendance', 'E')
  listSessions(
    @CurrentUser() caller: AuthenticatedUser,
    @Query() query: AttendanceWorkflowSessionsQueryDto,
  ) {
    return this.workflow.listSessions(caller, query);
  }

  @Get('sessions/:id')
  @RequirePermission('attendance', 'E')
  getSessionRoster(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
  ) {
    return this.workflow.getSessionRoster(caller, id);
  }

  @Post('sessions/:id/present')
  @HttpCode(200)
  @RequirePermission('attendance', 'E')
  markPresent(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: MarkAttendancePresentDto,
  ) {
    return this.workflow.markPresent(caller, id, dto);
  }

  @Post('sessions/:id/undo')
  @HttpCode(200)
  @RequirePermission('attendance', 'E')
  undoMark(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UndoAttendanceMarkDto,
  ) {
    return this.workflow.undoMark(caller, id, dto);
  }

  @Post('sessions/:id/close')
  @HttpCode(200)
  @RequirePermission('attendance', 'E')
  closeSession(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: CloseAttendanceSessionDto,
  ) {
    return this.workflow.closeSession(caller, id, dto);
  }

  @Post('sessions/:id/correct')
  @HttpCode(200)
  @Roles('ADMIN', 'MASTER')
  @RequirePermission('attendance', 'E')
  correctEntry(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: CorrectAttendanceEntryDto,
  ) {
    return this.workflow.correctEntry(caller, id, dto);
  }

  @Post('sessions/:id/unlock-request')
  @RequirePermission('attendance', 'E')
  requestUnlock(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: CreateUnlockRequestDto,
  ) {
    return this.workflow.requestUnlock(caller, id, dto);
  }

  @Post('sessions/:id/unlock-approve')
  @HttpCode(200)
  @Roles('ADMIN', 'MASTER')
  @RequirePermission('attendance', 'E')
  reviewUnlock(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: ReviewUnlockRequestDto,
  ) {
    return this.workflow.reviewUnlock(caller, id, dto);
  }
}
