import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { type CallerScope, ScopeService } from '../auth/scope/scope.service';
import { formatUtcDate } from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';
import type { ReportFilterQueryDto } from './dto/reports.dto';
import {
  assertReportFiltersInScope,
  buildScopedClassWhere,
  type ResolvedReportMonth,
  resolveReportMonth,
} from './reports.helpers';

interface ScopedContext {
  callerScope: CallerScope;
  period: ResolvedReportMonth;
  scopedClassIds: string[];
  activeClassCount: number;
  classNames: Map<string, string>;
  empty: boolean;
}

/**
 * Dashboard, unified overview, domain reports, and report charts
 * (`UC-04.01`, `UC-32`..`UC-35`, `UC-39.02`, `UC-39.03`).
 *
 * Invariants enforced strictly on every query:
 * - Scope and unit filters apply BEFORE `SUM` / `COUNT DISTINCT`.
 * - Cancelled enrollments (`cancelledAt != null`) are excluded everywhere.
 * - `SELF` (`STUDENT` / `PARENT`) sees only their own student/linked records.
 * - `WAIVED` invoices are excluded from tuition cashflow collected.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ScopeService,
  ) {}

  async getDashboard(caller: AuthenticatedUser): Promise<Record<string, unknown>> {
    const ctx = await this.resolveContext(caller, {});
    const viewModules = await this.loadViewModules(caller.roleId);
    const now = new Date();

    const canViewStudents = viewModules === null || viewModules.has('student-report');
    const canViewAttendance = viewModules === null || viewModules.has('attendance-report');
    const canViewTuition =
      (viewModules === null || viewModules.has('tuition-report')) &&
      ctx.callerScope.level !== 'ASSIGNED' &&
      caller.role !== 'INSTRUCTOR';

    const [studentReport, attendanceReport, tuitionReport, upcomingSchedules, unreadNotifications] =
      await Promise.all([
        canViewStudents
          ? this.computeStudentReport(caller, ctx, {})
          : Promise.resolve(this.emptyStudentResult(ctx)),
        canViewAttendance
          ? this.computeAttendanceReport(ctx)
          : Promise.resolve(this.emptyAttendanceResult(ctx)),
        canViewTuition
          ? this.computeTuitionReport(caller, ctx, {})
          : Promise.resolve(this.emptyTuitionResult(ctx)),
        ctx.empty || ctx.scopedClassIds.length === 0
          ? Promise.resolve([])
          : this.prisma.trainingSchedule.findMany({
              where: {
                classId: { in: ctx.scopedClassIds },
                status: 'SCHEDULED',
                startsAt: { gte: now },
              },
              orderBy: { startsAt: 'asc' },
              take: 5,
              select: {
                id: true,
                classId: true,
                sessionDate: true,
                startsAt: true,
                endsAt: true,
                class: { select: { name: true } },
                venue: { select: { name: true } },
              },
            }),
        this.prisma.notification.count({
          where: {
            channel: 'INAPP',
            OR: [
              { userId: caller.id, readAt: null },
              { recipients: { some: { userId: caller.id, readAt: null } } },
            ],
          },
        }),
      ]);

    return {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      kpis: {
        activeClasses: ctx.activeClassCount,
        activeStudents: (studentReport.summary as { activeEnrolledStudents: number })
          .activeEnrolledStudents,
        attendanceRate: (attendanceReport.summary as { attendanceRate: number }).attendanceRate,
        presentCount: (attendanceReport.summary as { presentCount: number }).presentCount,
        outstandingAmount: (tuitionReport.summary as { outstandingAmount: number })
          .outstandingAmount,
        cashflowAmount: (tuitionReport.summary as { cashflowAmount: number }).cashflowAmount,
        unpaidInvoiceCount: (tuitionReport.summary as { unpaidCount: number }).unpaidCount,
        unreadNotifications,
      },
      upcomingSchedules: upcomingSchedules.map((s) => ({
        id: s.id,
        classId: s.classId,
        className: s.class.name,
        venueName: s.venue.name,
        sessionDate: formatUtcDate(s.sessionDate),
        startsAt: s.startsAt,
        endsAt: s.endsAt,
      })),
    };
  }

  async getOverview(
    caller: AuthenticatedUser,
    query: ReportFilterQueryDto,
  ): Promise<Record<string, unknown>> {
    const ctx = await this.resolveContext(caller, query);
    const viewModules = await this.loadViewModules(caller.roleId);
    const canViewStudents = viewModules === null || viewModules.has('student-report');
    const canViewAttendance = viewModules === null || viewModules.has('attendance-report');
    const canViewTuition =
      (viewModules === null || viewModules.has('tuition-report')) &&
      ctx.callerScope.level !== 'ASSIGNED' &&
      caller.role !== 'INSTRUCTOR';
    const canViewPromotions = viewModules === null || viewModules.has('promotion-report');

    const [students, attendance, tuition, promotions] = await Promise.all([
      canViewStudents
        ? this.computeStudentReport(caller, ctx, query)
        : Promise.resolve(this.emptyStudentResult(ctx)),
      canViewAttendance
        ? this.computeAttendanceReport(ctx)
        : Promise.resolve(this.emptyAttendanceResult(ctx)),
      canViewTuition
        ? this.computeTuitionReport(caller, ctx, query)
        : Promise.resolve(this.emptyTuitionResult(ctx)),
      canViewPromotions
        ? this.computePromotionReport(caller, ctx)
        : Promise.resolve(this.emptyPromotionResult(ctx)),
    ]);
    return {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      filters: {
        wardId: query.wardId ?? null,
        clubId: query.clubId ?? null,
        classId: query.classId ?? null,
      },
      students,
      attendance,
      tuition,
      promotions,
    };
  }

  async getStudentReport(
    caller: AuthenticatedUser,
    query: ReportFilterQueryDto,
  ): Promise<Record<string, unknown>> {
    const ctx = await this.resolveContext(caller, query);
    return this.computeStudentReport(caller, ctx, query);
  }

  async getStudentReportCharts(
    caller: AuthenticatedUser,
    query: ReportFilterQueryDto,
  ): Promise<Record<string, unknown>> {
    const report = await this.getStudentReport(caller, query);
    return {
      month: report.month,
      scopeLevel: report.scopeLevel,
      summary: report.summary,
      charts: report.charts,
    };
  }

  async getAttendanceReport(
    caller: AuthenticatedUser,
    query: ReportFilterQueryDto,
  ): Promise<Record<string, unknown>> {
    const ctx = await this.resolveContext(caller, query);
    return this.computeAttendanceReport(ctx);
  }

  async getAttendanceReportCharts(
    caller: AuthenticatedUser,
    query: ReportFilterQueryDto,
  ): Promise<Record<string, unknown>> {
    const report = await this.getAttendanceReport(caller, query);
    return {
      month: report.month,
      scopeLevel: report.scopeLevel,
      summary: report.summary,
      charts: report.charts,
    };
  }

  async getTuitionReport(
    caller: AuthenticatedUser,
    query: ReportFilterQueryDto,
  ): Promise<Record<string, unknown>> {
    const ctx = await this.resolveContext(caller, query);
    return this.computeTuitionReport(caller, ctx, query);
  }

  async getTuitionReportCharts(
    caller: AuthenticatedUser,
    query: ReportFilterQueryDto,
  ): Promise<Record<string, unknown>> {
    const report = await this.getTuitionReport(caller, query);
    return {
      month: report.month,
      scopeLevel: report.scopeLevel,
      summary: report.summary,
      charts: report.charts,
    };
  }

  async getPromotionReport(
    caller: AuthenticatedUser,
    query: ReportFilterQueryDto,
  ): Promise<Record<string, unknown>> {
    const ctx = await this.resolveContext(caller, query);
    return this.computePromotionReport(caller, ctx);
  }

  async getPromotionReportCharts(
    caller: AuthenticatedUser,
    query: ReportFilterQueryDto,
  ): Promise<Record<string, unknown>> {
    const report = await this.getPromotionReport(caller, query);
    return {
      month: report.month,
      scopeLevel: report.scopeLevel,
      summary: report.summary,
      charts: report.charts,
    };
  }

  private async resolveContext(
    caller: AuthenticatedUser,
    query: ReportFilterQueryDto,
  ): Promise<ScopedContext> {
    const period = resolveReportMonth(query.month);
    const callerScope = await this.scope.resolve(caller);
    await assertReportFiltersInScope(this.prisma, this.scope, caller, callerScope, query);

    const classWhere = buildScopedClassWhere(caller.id, callerScope, query);
    if (classWhere === null) {
      return {
        callerScope,
        period,
        scopedClassIds: [],
        activeClassCount: 0,
        classNames: new Map(),
        empty: true,
      };
    }

    const classes = await this.prisma.class.findMany({
      where: classWhere,
      select: { id: true, name: true, status: true },
    });
    const classNames = new Map(classes.map((c) => [c.id, c.name]));
    return {
      callerScope,
      period,
      scopedClassIds: classes.map((c) => c.id),
      activeClassCount: classes.filter((c) => c.status === 'ACTIVE').length,
      classNames,
      empty: false,
    };
  }

  private async computeStudentReport(
    caller: AuthenticatedUser,
    ctx: ScopedContext,
    query: ReportFilterQueryDto,
  ): Promise<Record<string, unknown>> {
    if (ctx.empty) {
      return {
        month: ctx.period.month,
        scopeLevel: ctx.callerScope.level,
        summary: { totalProfiles: 0, activeEnrolledStudents: 0, activeClasses: 0 },
        byClass: [],
        charts: { byStatus: [], byGender: [], byBeltGroup: [], byClass: [] },
      };
    }

    const selfIds = ctx.callerScope.level === 'SELF' ? ctx.callerScope.studentIds : null;

    const enrollmentWhere: Prisma.EnrollmentWhereInput =
      ctx.scopedClassIds.length === 0
        ? { id: { in: [] } }
        : {
            classId: { in: ctx.scopedClassIds },
            cancelledAt: null,
            enrolledAt: { lt: ctx.period.nextMonthStartDate },
            OR: [{ leftAt: null }, { leftAt: { gt: ctx.period.monthStartDate } }],
            student: { deletedAt: null },
            ...(selfIds !== null ? { studentId: { in: selfIds } } : {}),
          };

    const studentWhere = await this.buildScopedStudentProfileWhere(caller, ctx, query);

    const [enrollments, students] = await Promise.all([
      this.prisma.enrollment.findMany({
        where: enrollmentWhere,
        select: { studentId: true, classId: true },
      }),
      studentWhere === null
        ? Promise.resolve([])
        : this.prisma.studentProfile.findMany({
            where: studentWhere,
            select: {
              id: true,
              status: true,
              gender: true,
              currentBeltRank: { select: { rankGroup: true } },
            },
          }),
    ]);

    const distinctEnrolled = new Set<string>();
    const classStudentSets = new Map<string, Set<string>>();
    for (const row of enrollments) {
      distinctEnrolled.add(row.studentId);
      let set = classStudentSets.get(row.classId);
      if (set === undefined) {
        set = new Set<string>();
        classStudentSets.set(row.classId, set);
      }
      set.add(row.studentId);
    }

    const statusCounts = new Map<string, number>();
    const genderCounts = new Map<string, number>();
    const beltCounts = new Map<string, number>();
    for (const s of students) {
      statusCounts.set(s.status, (statusCounts.get(s.status) ?? 0) + 1);
      genderCounts.set(s.gender, (genderCounts.get(s.gender) ?? 0) + 1);
      const group = s.currentBeltRank?.rankGroup ?? 'UNRANKED';
      beltCounts.set(group, (beltCounts.get(group) ?? 0) + 1);
    }

    const byClass = ctx.scopedClassIds.map((classId) => ({
      classId,
      className: ctx.classNames.get(classId) ?? classId,
      studentCount: classStudentSets.get(classId)?.size ?? 0,
    }));

    return {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      summary: {
        totalProfiles: students.length,
        activeEnrolledStudents: distinctEnrolled.size,
        activeClasses: ctx.activeClassCount,
      },
      byClass,
      charts: {
        byStatus: [...statusCounts.entries()].map(([label, count]) => ({ label, count })),
        byGender: [...genderCounts.entries()].map(([label, count]) => ({ label, count })),
        byBeltGroup: [...beltCounts.entries()].map(([label, count]) => ({ label, count })),
        byClass: byClass.map((c) => ({ label: c.className, count: c.studentCount })),
      },
    };
  }

  private async buildScopedStudentProfileWhere(
    caller: AuthenticatedUser,
    ctx: ScopedContext,
    query: ReportFilterQueryDto,
  ): Promise<Prisma.StudentProfileWhereInput | null> {
    if (ctx.callerScope.level === 'SELF') {
      if (ctx.callerScope.studentIds.length === 0) return null;
      return {
        deletedAt: null,
        id: { in: ctx.callerScope.studentIds },
        ...(query.classId !== undefined || query.clubId !== undefined || query.wardId !== undefined
          ? {
              enrollments: {
                some: {
                  cancelledAt: null,
                  classId: { in: ctx.scopedClassIds },
                },
              },
            }
          : {}),
      };
    }

    const baseScope = this.scope.buildStudentWhere(caller.id, ctx.callerScope);
    const filters: Prisma.StudentProfileWhereInput[] = [{ deletedAt: null }, baseScope];

    if (query.classId !== undefined) {
      filters.push({
        enrollments: {
          some: { classId: query.classId, cancelledAt: null },
        },
      });
    }
    if (query.clubId !== undefined) {
      filters.push({
        OR: [
          { clubId: query.clubId },
          { enrollments: { some: { cancelledAt: null, class: { clubId: query.clubId } } } },
        ],
      });
    }
    if (query.wardId !== undefined) {
      filters.push({
        OR: [
          { club: { wardId: query.wardId } },
          {
            enrollments: {
              some: { cancelledAt: null, class: { club: { wardId: query.wardId } } },
            },
          },
        ],
      });
    }

    return { AND: filters };
  }

  private async computeAttendanceReport(ctx: ScopedContext): Promise<Record<string, unknown>> {
    if (ctx.empty || ctx.scopedClassIds.length === 0) {
      return {
        month: ctx.period.month,
        scopeLevel: ctx.callerScope.level,
        summary: {
          totalSessions: 0,
          closedSessions: 0,
          totalEntries: 0,
          presentCount: 0,
          lateCount: 0,
          absentCount: 0,
          excusedCount: 0,
          unmarkedCount: 0,
          attendanceRate: 0,
        },
        byClass: [],
        charts: { byStatus: [], byClass: [] },
      };
    }

    const schedules = await this.prisma.trainingSchedule.findMany({
      where: {
        classId: { in: ctx.scopedClassIds },
        status: { not: 'CANCELLED' },
        sessionDate: {
          gte: ctx.period.monthStartDate,
          lt: ctx.period.nextMonthStartDate,
        },
      },
      select: {
        id: true,
        classId: true,
        sessions: { select: { status: true } },
      },
    });

    const scheduleIds = schedules.map((s) => s.id);
    const closedSessions = schedules.filter((s) =>
      s.sessions.some((sess) => sess.status === 'CLOSED'),
    ).length;

    const entries =
      scheduleIds.length === 0
        ? []
        : await this.prisma.attendanceEntry.findMany({
            where: {
              scheduleId: { in: scheduleIds },
              enrollment: { cancelledAt: null },
              ...(ctx.callerScope.level === 'SELF'
                ? { studentId: { in: ctx.callerScope.studentIds } }
                : {}),
            },
            select: {
              status: true,
              schedule: { select: { classId: true } },
            },
          });

    const counts = {
      PRESENT: 0,
      LATE: 0,
      ABSENT: 0,
      EXCUSED: 0,
      UNMARKED: 0,
    };
    const classBuckets = new Map<
      string,
      { present: number; late: number; absent: number; excused: number; unmarked: number }
    >();

    for (const e of entries) {
      counts[e.status] += 1;
      const cid = e.schedule.classId;
      let bucket = classBuckets.get(cid);
      if (bucket === undefined) {
        bucket = { present: 0, late: 0, absent: 0, excused: 0, unmarked: 0 };
        classBuckets.set(cid, bucket);
      }
      if (e.status === 'PRESENT') bucket.present += 1;
      else if (e.status === 'LATE') bucket.late += 1;
      else if (e.status === 'ABSENT') bucket.absent += 1;
      else if (e.status === 'EXCUSED') bucket.excused += 1;
      else bucket.unmarked += 1;
    }

    const marked = counts.PRESENT + counts.LATE + counts.ABSENT + counts.EXCUSED;
    const attended = counts.PRESENT + counts.LATE;
    const attendanceRate = marked > 0 ? Number(((attended / marked) * 100).toFixed(2)) : 0;

    const byClass = ctx.scopedClassIds.map((classId) => {
      const b = classBuckets.get(classId) ?? {
        present: 0,
        late: 0,
        absent: 0,
        excused: 0,
        unmarked: 0,
      };
      const clsMarked = b.present + b.late + b.absent + b.excused;
      const clsAttended = b.present + b.late;
      return {
        classId,
        className: ctx.classNames.get(classId) ?? classId,
        ...b,
        attendanceRate: clsMarked > 0 ? Number(((clsAttended / clsMarked) * 100).toFixed(2)) : 0,
      };
    });

    return {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      summary: {
        totalSessions: schedules.length,
        closedSessions,
        totalEntries: entries.length,
        presentCount: counts.PRESENT,
        lateCount: counts.LATE,
        absentCount: counts.ABSENT,
        excusedCount: counts.EXCUSED,
        unmarkedCount: counts.UNMARKED,
        attendanceRate,
      },
      byClass,
      charts: {
        byStatus: Object.entries(counts).map(([label, count]) => ({ label, count })),
        byClass: byClass.map((c) => ({
          label: c.className,
          count: c.present + c.late,
          rate: c.attendanceRate,
        })),
      },
    };
  }

  private async computeTuitionReport(
    caller: AuthenticatedUser,
    ctx: ScopedContext,
    query: ReportFilterQueryDto,
  ): Promise<Record<string, unknown>> {
    const emptyResult = {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      summary: {
        totalInvoices: 0,
        unpaidCount: 0,
        paidCount: 0,
        overdueCount: 0,
        waivedCount: 0,
        billedAmount: 0,
        outstandingAmount: 0,
        waivedAmount: 0,
        cashflowAmount: 0,
      },
      byClass: [],
      charts: { byStatus: [], byType: [], cashflowByGateway: [] },
    };

    if (ctx.empty) {
      return emptyResult;
    }

    const invoiceScopeWhere = this.buildScopedInvoiceWhere(caller, ctx, query);
    if (invoiceScopeWhere === null) {
      return emptyResult;
    }

    const periodInvoicesWhere: Prisma.InvoiceWhereInput = {
      AND: [
        invoiceScopeWhere,
        {
          OR: [
            { period: ctx.period.monthStartDate },
            {
              period: null,
              periodYear: ctx.period.year,
              periodMonth: ctx.period.monthNum,
            },
            {
              period: null,
              periodYear: null,
              issuedAt: { gte: ctx.period.vnStartUtc, lt: ctx.period.vnEndUtc },
            },
          ],
        },
      ],
    };

    const [invoices, cashflowTxns] = await Promise.all([
      this.prisma.invoice.findMany({
        where: periodInvoicesWhere,
        select: {
          id: true,
          classId: true,
          type: true,
          status: true,
          subtotal: true,
          total: true,
        },
      }),
      this.prisma.paymentTransaction.findMany({
        where: {
          status: 'SUCCESS',
          paidAt: { gte: ctx.period.vnStartUtc, lt: ctx.period.vnEndUtc },
          invoice: {
            AND: [{ status: { not: 'WAIVED' } }, invoiceScopeWhere],
          },
        },
        select: {
          amount: true,
          gateway: true,
          invoice: { select: { classId: true } },
        },
      }),
    ]);

    let unpaidCount = 0;
    let paidCount = 0;
    let overdueCount = 0;
    let waivedCount = 0;
    let billedAmount = 0;
    let outstandingAmount = 0;
    let waivedAmount = 0;

    const statusCounts = new Map<string, { count: number; amount: number }>();
    const typeAmounts = new Map<string, { count: number; amount: number }>();
    const classFinancials = new Map<
      string,
      { outstandingAmount: number; cashflowAmount: number; waivedAmount: number }
    >();

    const ensureClass = (classId: string) => {
      let row = classFinancials.get(classId);
      if (row === undefined) {
        row = { outstandingAmount: 0, cashflowAmount: 0, waivedAmount: 0 };
        classFinancials.set(classId, row);
      }
      return row;
    };

    for (const inv of invoices) {
      const sEntry = statusCounts.get(inv.status) ?? { count: 0, amount: 0 };
      sEntry.count += 1;
      sEntry.amount += inv.total;
      statusCounts.set(inv.status, sEntry);

      const tEntry = typeAmounts.get(inv.type) ?? { count: 0, amount: 0 };
      tEntry.count += 1;
      tEntry.amount += inv.total;
      typeAmounts.set(inv.type, tEntry);

      if (inv.status !== 'CANCELLED' && inv.status !== 'REFUNDED') {
        billedAmount += inv.total;
      }
      if (inv.status === 'UNPAID') {
        unpaidCount += 1;
        outstandingAmount += inv.total;
        if (inv.classId !== null) ensureClass(inv.classId).outstandingAmount += inv.total;
      } else if (inv.status === 'OVERDUE') {
        overdueCount += 1;
        outstandingAmount += inv.total;
        if (inv.classId !== null) ensureClass(inv.classId).outstandingAmount += inv.total;
      } else if (inv.status === 'PAID') {
        paidCount += 1;
      } else if (inv.status === 'WAIVED') {
        waivedCount += 1;
        waivedAmount += inv.subtotal;
        if (inv.classId !== null) ensureClass(inv.classId).waivedAmount += inv.subtotal;
      }
    }

    let cashflowAmount = 0;
    const gatewayTotals = new Map<string, number>();
    for (const txn of cashflowTxns) {
      cashflowAmount += txn.amount;
      gatewayTotals.set(txn.gateway, (gatewayTotals.get(txn.gateway) ?? 0) + txn.amount);
      if (txn.invoice.classId !== null) {
        ensureClass(txn.invoice.classId).cashflowAmount += txn.amount;
      }
    }

    const byClass = ctx.scopedClassIds.map((classId) => {
      const f = classFinancials.get(classId) ?? {
        outstandingAmount: 0,
        cashflowAmount: 0,
        waivedAmount: 0,
      };
      return {
        classId,
        className: ctx.classNames.get(classId) ?? classId,
        ...f,
      };
    });

    return {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      summary: {
        totalInvoices: invoices.length,
        unpaidCount,
        paidCount,
        overdueCount,
        waivedCount,
        billedAmount,
        outstandingAmount,
        waivedAmount,
        cashflowAmount,
      },
      byClass,
      charts: {
        byStatus: [...statusCounts.entries()].map(([label, v]) => ({
          label,
          count: v.count,
          amount: v.amount,
        })),
        byType: [...typeAmounts.entries()].map(([label, v]) => ({
          label,
          count: v.count,
          amount: v.amount,
        })),
        cashflowByGateway: [...gatewayTotals.entries()].map(([label, amount]) => ({
          label,
          amount,
        })),
      },
    };
  }

  private buildScopedInvoiceWhere(
    caller: AuthenticatedUser,
    ctx: ScopedContext,
    query: ReportFilterQueryDto,
  ): Prisma.InvoiceWhereInput | null {
    // AD-06: instructors are isolated from tuition/invoice financials.
    if (ctx.callerScope.level === 'ASSIGNED' || caller.role === 'INSTRUCTOR') {
      return null;
    }
    const parts: Prisma.InvoiceWhereInput[] = [];
    const hasUnitFilter =
      query.wardId !== undefined || query.clubId !== undefined || query.classId !== undefined;

    if (ctx.callerScope.level === 'SELF') {
      if (ctx.callerScope.studentIds.length === 0) return null;
      parts.push({ studentId: { in: ctx.callerScope.studentIds } });
      if (hasUnitFilter) {
        if (ctx.scopedClassIds.length === 0) return null;
        parts.push({ classId: { in: ctx.scopedClassIds } });
      }
      return parts.length === 1 ? parts[0]! : { AND: parts };
    }

    const studentWhere = this.scope.buildStudentWhere(caller.id, ctx.callerScope);
    if (ctx.callerScope.level === 'WARD' && ctx.callerScope.wardIds.length === 0) {
      return null;
    }
    if (ctx.callerScope.level === 'CLUB' && ctx.callerScope.clubId === null) {
      return null;
    }

    if (hasUnitFilter) {
      if (ctx.scopedClassIds.length === 0) return null;
      parts.push({ classId: { in: ctx.scopedClassIds } });
    } else {
      parts.push({
        OR: [
          ...(ctx.scopedClassIds.length > 0 ? [{ classId: { in: ctx.scopedClassIds } }] : []),
          { classId: null, student: studentWhere },
        ],
      });
    }

    return parts.length === 1 ? parts[0]! : { AND: parts };
  }

  private async computePromotionReport(
    caller: AuthenticatedUser,
    ctx: ScopedContext,
  ): Promise<Record<string, unknown>> {
    const emptyResult = {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      summary: {
        proposalsTotal: 0,
        proposalsPending: 0,
        proposalsApproved: 0,
        proposalsRejected: 0,
        resultsTotal: 0,
        resultsPass: 0,
        resultsFail: 0,
        resultsPending: 0,
        resultsRejected: 0,
        passRate: 0,
        beltsAwarded: 0,
      },
      byRank: [],
      charts: { proposalsByStatus: [], resultsByStatus: [], awardedByRank: [] },
    };

    if (ctx.empty) {
      return emptyResult;
    }

    const selfIds = ctx.callerScope.level === 'SELF' ? ctx.callerScope.studentIds : null;
    if (selfIds !== null && selfIds.length === 0) {
      return emptyResult;
    }

    const studentWhere =
      selfIds !== null
        ? { id: { in: selfIds }, deletedAt: null }
        : { deletedAt: null, AND: [this.scope.buildStudentWhere(caller.id, ctx.callerScope)] };

    const classFilter =
      ctx.scopedClassIds.length > 0 ? { classId: { in: ctx.scopedClassIds } } : { id: { in: [] } };

    const [proposals, examResults, beltHistory] = await Promise.all([
      this.prisma.promotionProposal.findMany({
        where: {
          createdAt: { gte: ctx.period.vnStartUtc, lt: ctx.period.vnEndUtc },
          student: studentWhere,
          OR: [
            classFilter,
            {
              classId: null,
              student: {
                enrollments: {
                  some: { classId: { in: ctx.scopedClassIds }, cancelledAt: null },
                },
              },
            },
          ],
        },
        select: { status: true },
      }),
      this.prisma.examResult.findMany({
        where: {
          ...classFilter,
          student: studentWhere,
          exam: {
            examDate: {
              gte: ctx.period.monthStartDate,
              lt: ctx.period.nextMonthStartDate,
            },
          },
        },
        select: {
          status: true,
          exam: { select: { targetRank: { select: { name: true } } } },
        },
      }),
      this.prisma.beltHistory.findMany({
        where: {
          awardedOn: {
            gte: ctx.period.monthStartDate,
            lt: ctx.period.nextMonthStartDate,
          },
          student: studentWhere,
          OR: [
            { examResult: classFilter },
            {
              examResultId: null,
              student: {
                enrollments: {
                  some: { classId: { in: ctx.scopedClassIds }, cancelledAt: null },
                },
              },
            },
          ],
        },
        select: {
          rank: { select: { id: true, name: true, orderIndex: true } },
        },
      }),
    ]);

    const propCounts = { PENDING: 0, APPROVED: 0, REJECTED: 0 };
    for (const p of proposals) {
      propCounts[p.status] += 1;
    }

    const resCounts = { PENDING: 0, PASS: 0, FAIL: 0, REJECTED: 0 };
    for (const r of examResults) {
      resCounts[r.status] += 1;
    }
    const decided = resCounts.PASS + resCounts.FAIL;
    const passRate = decided > 0 ? Number(((resCounts.PASS / decided) * 100).toFixed(2)) : 0;

    const rankCounts = new Map<
      string,
      { rankId: number; rankName: string; orderIndex: number; count: number }
    >();
    for (const bh of beltHistory) {
      const key = String(bh.rank.id);
      const cur = rankCounts.get(key) ?? {
        rankId: bh.rank.id,
        rankName: bh.rank.name,
        orderIndex: bh.rank.orderIndex,
        count: 0,
      };
      cur.count += 1;
      rankCounts.set(key, cur);
    }
    const byRank = [...rankCounts.values()].sort((a, b) => a.orderIndex - b.orderIndex);

    return {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      summary: {
        proposalsTotal: proposals.length,
        proposalsPending: propCounts.PENDING,
        proposalsApproved: propCounts.APPROVED,
        proposalsRejected: propCounts.REJECTED,
        resultsTotal: examResults.length,
        resultsPass: resCounts.PASS,
        resultsFail: resCounts.FAIL,
        resultsPending: resCounts.PENDING,
        resultsRejected: resCounts.REJECTED,
        passRate,
        beltsAwarded: beltHistory.length,
      },
      byRank,
      charts: {
        proposalsByStatus: Object.entries(propCounts).map(([label, count]) => ({ label, count })),
        resultsByStatus: Object.entries(resCounts).map(([label, count]) => ({ label, count })),
        awardedByRank: byRank.map((r) => ({ label: r.rankName, count: r.count })),
      },
    };
  }

  private async loadViewModules(roleId: string | null | undefined): Promise<Set<string> | null> {
    if (roleId === undefined || roleId === null) {
      return null;
    }
    const rolePermRepo = (this.prisma as { rolePermission?: { findMany?: unknown } })
      .rolePermission;
    if (typeof rolePermRepo?.findMany !== 'function') {
      return null;
    }
    const rows = await this.prisma.rolePermission.findMany({
      where: { roleId, action: 'V' },
      select: { moduleCode: true },
    });
    return new Set(rows.map((r) => r.moduleCode));
  }

  private emptyStudentResult(ctx: ScopedContext): Record<string, unknown> {
    return {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      summary: { totalProfiles: 0, activeEnrolledStudents: 0, activeClasses: 0 },
      byClass: [],
      charts: { byStatus: [], byGender: [], byBeltGroup: [], byClass: [] },
    };
  }

  private emptyAttendanceResult(ctx: ScopedContext): Record<string, unknown> {
    return {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      summary: {
        totalSessions: 0,
        closedSessions: 0,
        totalEntries: 0,
        presentCount: 0,
        lateCount: 0,
        absentCount: 0,
        excusedCount: 0,
        unmarkedCount: 0,
        attendanceRate: 0,
      },
      byClass: [],
      charts: { byStatus: [], byClass: [] },
    };
  }

  private emptyTuitionResult(ctx: ScopedContext): Record<string, unknown> {
    return {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      summary: {
        totalInvoices: 0,
        unpaidCount: 0,
        paidCount: 0,
        overdueCount: 0,
        waivedCount: 0,
        billedAmount: 0,
        outstandingAmount: 0,
        waivedAmount: 0,
        cashflowAmount: 0,
      },
      byClass: [],
      charts: { byStatus: [], byType: [], cashflowByGateway: [] },
    };
  }

  private emptyPromotionResult(ctx: ScopedContext): Record<string, unknown> {
    return {
      month: ctx.period.month,
      scopeLevel: ctx.callerScope.level,
      summary: {
        proposalsTotal: 0,
        proposalsPending: 0,
        proposalsApproved: 0,
        proposalsRejected: 0,
        resultsTotal: 0,
        resultsPass: 0,
        resultsFail: 0,
        resultsPending: 0,
        resultsRejected: 0,
        passRate: 0,
        beltsAwarded: 0,
      },
      byRank: [],
      charts: { proposalsByStatus: [], resultsByStatus: [], awardedByRank: [] },
    };
  }
}
