import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { AttendanceService } from './attendance.service';
import {
  AttendanceHistoryQueryDto,
  AttendanceReportQueryDto,
  AttendanceSummaryQueryDto,
  ListAttendanceQueryDto,
} from './dto/attendance.dto';

@ApiTags('Attendance')
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Get('attendance')
  @RequirePermission('attendance', 'V')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListAttendanceQueryDto) {
    return this.attendance.list(user, query);
  }

  /** Must be declared before attendance/:id so "summary" is not captured as a UUID param. */
  @Get('attendance/summary')
  @RequirePermission('attendance', 'V')
  summary(@CurrentUser() user: AuthenticatedUser, @Query() query: AttendanceSummaryQueryDto) {
    return this.attendance.summary(user, query);
  }

  @Get('attendance/:id')
  @RequirePermission('attendance', 'V')
  getById(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.attendance.getById(user, id);
  }

  /** Attendance history per the ownership guard 7.3 (any role, scoped data). */
  @Get('students/:id/attendance')
  @RequirePermission('attendance', 'V')
  history(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Query() query: AttendanceHistoryQueryDto,
  ) {
    return this.attendance.history(user, id, query);
  }

  /** Club/class attendance report for one month (matrix row 26). */
  @Get('admin/reports/attendance')
  @Roles('ADMIN', 'MASTER', 'INSTRUCTOR')
  @RequirePermission('attendance-report', 'V')
  monthlyReport(@CurrentUser() user: AuthenticatedUser, @Query() query: AttendanceReportQueryDto) {
    const parts = query.month.split('-');
    const year = Number.parseInt(parts[0] ?? '', 10);
    const month = Number.parseInt(parts[1] ?? '', 10);
    return this.attendance.monthlyReport(user, month, year);
  }
}
