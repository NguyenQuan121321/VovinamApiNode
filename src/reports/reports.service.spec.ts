import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { CallerScope, ScopeService } from '../auth/scope/scope.service';
import type { PrismaService } from '../prisma/prisma.service';
import { ReportsModule } from './reports.module';
import { ReportsService } from './reports.service';

function makePrismaMock() {
  return {
    class: {
      findMany: jest.fn().mockResolvedValue([{ id: 'cls-1', name: 'Class 1', status: 'ACTIVE' }]),
      count: jest.fn(),
    },
    club: { count: jest.fn().mockResolvedValue(1) },
    enrollment: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(1),
    },
    studentProfile: { findMany: jest.fn().mockResolvedValue([]) },
    trainingSchedule: { findMany: jest.fn().mockResolvedValue([]) },
    attendanceEntry: { findMany: jest.fn().mockResolvedValue([]) },
    invoice: { findMany: jest.fn().mockResolvedValue([]) },
    paymentTransaction: { findMany: jest.fn().mockResolvedValue([]) },
    promotionProposal: { findMany: jest.fn().mockResolvedValue([]) },
    examResult: { findMany: jest.fn().mockResolvedValue([]) },
    beltHistory: { findMany: jest.fn().mockResolvedValue([]) },
    notification: { count: jest.fn().mockResolvedValue(3) },
  };
}

const admin: AuthenticatedUser = { id: 'a-1', role: 'ADMIN', sessionId: 's', jti: 'j' };
const student: AuthenticatedUser = { id: 's-1', role: 'STUDENT', sessionId: 's', jti: 'j' };
const master: AuthenticatedUser = { id: 'm-1', role: 'MASTER', sessionId: 's', jti: 'j' };

describe('ReportsService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let scope: {
    resolve: jest.Mock;
    buildStudentWhere: jest.Mock;
    assertCanAccessWard: jest.Mock;
    assertCanAccessClub: jest.Mock;
    assertCanAccessClass: jest.Mock;
  };
  let service: ReportsService;

  beforeEach(() => {
    prisma = makePrismaMock();
    scope = {
      resolve: jest.fn(async (caller: AuthenticatedUser): Promise<CallerScope> => {
        if (caller.role === 'ADMIN') return { level: 'PROVINCE', provinceId: 'prov-1' };
        if (caller.role === 'MASTER') {
          return { level: 'WARD', provinceId: 'prov-1', wardIds: ['ward-1'] };
        }
        return { level: 'SELF', provinceId: 'prov-1', personId: 'p-1', studentIds: ['stu-1'] };
      }),
      buildStudentWhere: jest.fn().mockReturnValue({}),
      assertCanAccessWard: jest.fn().mockResolvedValue(undefined),
      assertCanAccessClub: jest.fn().mockResolvedValue(undefined),
      assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
    };
    service = new ReportsService(
      prisma as unknown as PrismaService,
      scope as unknown as ScopeService,
    );
  });

  it('deduplicates multi-class enrollments in student-report and queries only non-cancelled enrollments', async () => {
    prisma.class.findMany.mockResolvedValue([
      { id: 'cls-1', name: 'Class 1', status: 'ACTIVE' },
      { id: 'cls-2', name: 'Class 2', status: 'ACTIVE' },
    ]);
    prisma.enrollment.findMany.mockResolvedValue([
      { studentId: 'stu-1', classId: 'cls-1' },
      { studentId: 'stu-1', classId: 'cls-2' },
      { studentId: 'stu-2', classId: 'cls-1' },
    ]);
    prisma.studentProfile.findMany.mockResolvedValue([
      { id: 'stu-1', status: 'ACTIVE', gender: 'MALE', currentBeltRank: { rankGroup: 'LAM' } },
      { id: 'stu-2', status: 'ACTIVE', gender: 'FEMALE', currentBeltRank: null },
    ]);

    const res = await service.getStudentReport(admin, { month: '2026-12' });
    expect(prisma.enrollment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ cancelledAt: null }),
      }),
    );
    expect(res.summary).toEqual({
      totalProfiles: 2,
      activeEnrolledStudents: 2,
      activeClasses: 2,
    });
    expect(res.byClass).toEqual([
      { classId: 'cls-1', className: 'Class 1', studentCount: 2 },
      { classId: 'cls-2', className: 'Class 2', studentCount: 1 },
    ]);
  });

  it('computes tuition-report outstanding, waived, and cashflow excluding WAIVED invoices', async () => {
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 'inv-1',
        classId: 'cls-1',
        type: 'TUITION',
        status: 'UNPAID',
        subtotal: 400000,
        total: 400000,
      },
      {
        id: 'inv-2',
        classId: 'cls-1',
        type: 'TUITION',
        status: 'PAID',
        subtotal: 400000,
        total: 400000,
      },
      {
        id: 'inv-3',
        classId: 'cls-1',
        type: 'TUITION',
        status: 'WAIVED',
        subtotal: 400000,
        total: 0,
      },
    ]);
    prisma.paymentTransaction.findMany.mockResolvedValue([
      { amount: 400000, gateway: 'CASH', invoice: { classId: 'cls-1' } },
    ]);

    const res = await service.getTuitionReport(admin, { month: '2026-12' });
    expect(prisma.paymentTransaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'SUCCESS',
          invoice: expect.objectContaining({
            AND: expect.arrayContaining([{ status: { not: 'WAIVED' } }]),
          }),
        }),
      }),
    );
    expect(res.summary).toEqual({
      totalInvoices: 3,
      unpaidCount: 1,
      paidCount: 1,
      overdueCount: 0,
      waivedCount: 1,
      billedAmount: 800000,
      outstandingAmount: 400000,
      waivedAmount: 400000,
      cashflowAmount: 400000,
    });
  });

  it('computes attendance-report and promotion-report metrics', async () => {
    prisma.trainingSchedule.findMany.mockResolvedValue([
      { id: 'sch-1', classId: 'cls-1', sessions: [{ status: 'CLOSED' }] },
    ]);
    prisma.attendanceEntry.findMany.mockResolvedValue([
      { status: 'PRESENT', schedule: { classId: 'cls-1' } },
      { status: 'LATE', schedule: { classId: 'cls-1' } },
      { status: 'ABSENT', schedule: { classId: 'cls-1' } },
      { status: 'EXCUSED', schedule: { classId: 'cls-1' } },
    ]);
    const att = await service.getAttendanceReport(admin, { month: '2026-12' });
    expect(att.summary).toMatchObject({
      totalSessions: 1,
      closedSessions: 1,
      presentCount: 1,
      lateCount: 1,
      absentCount: 1,
      excusedCount: 1,
      attendanceRate: 50,
    });

    prisma.promotionProposal.findMany.mockResolvedValue([{ status: 'APPROVED' }]);
    prisma.examResult.findMany.mockResolvedValue([
      { status: 'PASS', exam: { targetRank: { name: 'Blue 2' } } },
      { status: 'FAIL', exam: { targetRank: { name: 'Blue 2' } } },
    ]);
    prisma.beltHistory.findMany.mockResolvedValue([
      { rank: { id: 2, name: 'Blue 2', orderIndex: 2 } },
    ]);
    const promo = await service.getPromotionReport(admin, { month: '2026-12' });
    expect(promo.summary).toMatchObject({
      proposalsTotal: 1,
      proposalsApproved: 1,
      resultsPass: 1,
      resultsFail: 1,
      passRate: 50,
      beltsAwarded: 1,
    });
  });

  it('scopes STUDENT SELF queries strictly to caller studentIds and returns empty for 0-ward MASTER', async () => {
    await service.getDashboard(student);
    expect(prisma.enrollment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ studentId: { in: ['stu-1'] } }),
      }),
    );

    scope.resolve.mockResolvedValue({ level: 'WARD', provinceId: 'prov-1', wardIds: [] });
    const overview = await service.getOverview(master, { month: '2026-12' });
    expect((overview.students as { summary: { activeEnrolledStudents: number } }).summary).toEqual({
      totalProfiles: 0,
      activeEnrolledStudents: 0,
      activeClasses: 0,
    });
  });

  it('returns chart payloads for all 4 report chart endpoints', async () => {
    expect(ReportsModule).toBeDefined();
    await expect(
      service.getStudentReportCharts(admin, { month: '2026-12' }),
    ).resolves.toHaveProperty('charts');
    await expect(
      service.getAttendanceReportCharts(admin, { month: '2026-12' }),
    ).resolves.toHaveProperty('charts');
    await expect(
      service.getTuitionReportCharts(admin, { month: '2026-12' }),
    ).resolves.toHaveProperty('charts');
    await expect(
      service.getPromotionReportCharts(admin, { month: '2026-12' }),
    ).resolves.toHaveProperty('charts');
  });

  it('covers ASSIGNED AD-06 tuition isolation, OVERDUE WARD overview, empty SELF, and unit filters', async () => {
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 'inv-o',
        classId: 'cls-1',
        type: 'OTHER',
        status: 'OVERDUE',
        subtotal: 100000,
        total: 100000,
      },
    ]);
    prisma.attendanceEntry.findMany.mockResolvedValue([
      { status: 'UNMARKED', schedule: { classId: 'cls-1' } },
    ]);
    prisma.promotionProposal.findMany.mockResolvedValue([
      { status: 'PENDING' },
      { status: 'REJECTED' },
    ]);
    prisma.examResult.findMany.mockResolvedValue([
      { status: 'PENDING', exam: { targetRank: { name: 'Blue 2' } } },
      { status: 'REJECTED', exam: { targetRank: { name: 'Blue 2' } } },
    ]);

    const wardOverview = await service.getOverview(master, {
      month: '2026-12',
      classId: 'cls-1',
      clubId: 'club-1',
    });
    expect(
      (wardOverview.tuition as { summary: { overdueCount: number } }).summary.overdueCount,
    ).toBe(1);
    expect(prisma.studentProfile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: expect.arrayContaining([
            { enrollments: { some: { classId: 'cls-1', cancelledAt: null } } },
            expect.objectContaining({ OR: expect.any(Array) }),
          ]),
        },
      }),
    );

    scope.resolve.mockResolvedValue({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: ['cls-1'],
    });
    const assignedOverview = await service.getOverview(admin, {
      month: '2026-12',
      classId: 'cls-1',
    });
    expect(
      (assignedOverview.tuition as { summary: { totalInvoices: number } }).summary.totalInvoices,
    ).toBe(0);

    scope.resolve.mockResolvedValue({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: [],
    });
    const emptySelf = await service.getOverview(student, { month: '2026-12' });
    expect(
      (emptySelf.tuition as { summary: { totalInvoices: number } }).summary.totalInvoices,
    ).toBe(0);

    // rolePermission gating zeros unauthorized overview/dashboard report blocks & wardId filter branch
    const prismaWithPerms = prisma as unknown as {
      rolePermission?: { findMany: jest.Mock };
    };
    prismaWithPerms.rolePermission = {
      findMany: jest.fn().mockResolvedValue([{ moduleCode: 'student-report' }]),
    };
    const roleCaller: AuthenticatedUser = {
      id: 'm-role',
      role: 'MASTER',
      roleId: 'role-m',
      sessionId: 's',
      jti: 'j',
    };
    scope.resolve.mockResolvedValue({ level: 'WARD', provinceId: 'prov-1', wardIds: ['ward-1'] });
    const gatedOverview = await service.getOverview(roleCaller, {
      month: '2026-12',
      wardId: 'ward-1',
    });
    expect(
      (gatedOverview.tuition as { summary: { totalInvoices: number } }).summary.totalInvoices,
    ).toBe(0);
    const gatedDash = await service.getDashboard(roleCaller);
    expect(gatedDash.kpis).toMatchObject({ attendanceRate: 0, outstandingAmount: 0 });
  });

  it('counts only ACTIVE classes in activeClasses while preserving PAUSED/ARCHIVED historical reports (BUG-02)', async () => {
    prisma.class.findMany.mockResolvedValue([
      { id: 'cls-active', name: 'Active Class', status: 'ACTIVE' },
      { id: 'cls-paused', name: 'Paused Class', status: 'PAUSED' },
      { id: 'cls-archived', name: 'Archived Class', status: 'ARCHIVED' },
    ]);
    prisma.trainingSchedule.findMany.mockImplementation(async (args?: { take?: number }) =>
      args?.take === 5
        ? []
        : [{ id: 'sch-arch', classId: 'cls-archived', sessions: [{ status: 'CLOSED' }] }],
    );
    prisma.attendanceEntry.findMany.mockResolvedValue([
      { status: 'PRESENT', schedule: { classId: 'cls-archived' } },
    ]);
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 'inv-arch',
        classId: 'cls-archived',
        type: 'TUITION',
        status: 'UNPAID',
        subtotal: 400000,
        total: 400000,
      },
    ]);

    const dashboard = await service.getDashboard(admin);
    expect((dashboard.kpis as { activeClasses: number }).activeClasses).toBe(1);
    expect((dashboard.kpis as { attendanceRate: number }).attendanceRate).toBe(100);
    expect((dashboard.kpis as { outstandingAmount: number }).outstandingAmount).toBe(400000);

    const studentReport = await service.getStudentReport(admin, { month: '2026-12' });
    expect((studentReport.summary as { activeClasses: number }).activeClasses).toBe(1);

    const overview = await service.getOverview(admin, { month: '2026-12' });
    expect(
      (overview.students as { summary: { activeClasses: number } }).summary.activeClasses,
    ).toBe(1);
    expect(
      (overview.attendance as { summary: { closedSessions: number; presentCount: number } })
        .summary,
    ).toMatchObject({ closedSessions: 1, presentCount: 1 });
    expect(
      (overview.tuition as { summary: { outstandingAmount: number } }).summary.outstandingAmount,
    ).toBe(400000);
  });
});
