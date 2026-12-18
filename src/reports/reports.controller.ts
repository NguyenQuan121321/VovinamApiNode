import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ReportFilterQueryDto } from './dto/reports.dto';
import { ReportsService } from './reports.service';

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @ApiTags('Dashboard')
  @Get('dashboard')
  getDashboard(@CurrentUser() user: AuthenticatedUser) {
    return this.reports.getDashboard(user);
  }

  @ApiTags('Reports')
  @Get('reports/overview')
  getReportsOverview(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportFilterQueryDto) {
    return this.reports.getOverview(user, query);
  }

  /** Documented alias for `GET /reports/overview` (`R7`, `API-188`). */
  @ApiTags('Reports')
  @Get('overview')
  getOverview(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportFilterQueryDto) {
    return this.reports.getOverview(user, query);
  }

  @ApiTags('Reports')
  @Get('student-report')
  @RequirePermission('student-report', 'V')
  getStudentReport(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportFilterQueryDto) {
    return this.reports.getStudentReport(user, query);
  }

  @ApiTags('Reports')
  @Get('attendance-report')
  @RequirePermission('attendance-report', 'V')
  getAttendanceReport(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportFilterQueryDto,
  ) {
    return this.reports.getAttendanceReport(user, query);
  }

  @ApiTags('Reports')
  @Get('tuition-report')
  @Roles('ADMIN', 'MASTER', 'STUDENT', 'PARENT')
  @RequirePermission('tuition-report', 'V')
  getTuitionReport(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportFilterQueryDto) {
    return this.reports.getTuitionReport(user, query);
  }

  @ApiTags('Reports')
  @Get('promotion-report')
  @RequirePermission('promotion-report', 'V')
  getPromotionReport(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportFilterQueryDto) {
    return this.reports.getPromotionReport(user, query);
  }

  @ApiTags('Reports')
  @Get('report-charts/student-report')
  @RequirePermission('student-report', 'V')
  getStudentReportCharts(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportFilterQueryDto,
  ) {
    return this.reports.getStudentReportCharts(user, query);
  }

  @ApiTags('Reports')
  @Get('report-charts/attendance-report')
  @RequirePermission('attendance-report', 'V')
  getAttendanceReportCharts(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportFilterQueryDto,
  ) {
    return this.reports.getAttendanceReportCharts(user, query);
  }

  @ApiTags('Reports')
  @Get('report-charts/tuition-report')
  @Roles('ADMIN', 'MASTER', 'STUDENT', 'PARENT')
  @RequirePermission('tuition-report', 'V')
  getTuitionReportCharts(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportFilterQueryDto,
  ) {
    return this.reports.getTuitionReportCharts(user, query);
  }

  @ApiTags('Reports')
  @Get('report-charts/promotion-report')
  @RequirePermission('promotion-report', 'V')
  getPromotionReportCharts(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ReportFilterQueryDto,
  ) {
    return this.reports.getPromotionReportCharts(user, query);
  }
}
