import { Injectable } from '@nestjs/common';
import { AuditQueryService } from '../audit/audit-query.service';
import { containsSecretValue, isSecretKeyName } from '../auth/audit/audit-sanitizer';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService } from '../auth/scope/scope.service';
import { buildStaffClassScopeWhere } from '../billing/billing.helpers';
import { formatUtcDate } from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';
import { serializeStudent } from '../students/serialize-student';
import type { SystemExportQueryDto } from './dto/reports.dto';
import { resolveReportMonth } from './reports.helpers';
import { buildXlsxWorkbook, type XlsxSheetInput } from './xlsx-builder';

const EXPORT_ROW_CAP = 5_000;

/**
 * Permission- and scope-gated multi-sheet `.xlsx` export (`UC-39.01`, `API-152`).
 * Never exports credentials, password hashes, tokens, encrypted national IDs,
 * `app_settings` (`bank_account`), or cross-unit records.
 */
@Injectable()
export class ExportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ScopeService,
    private readonly auditQuery: AuditQueryService,
    private readonly audit: AuditService,
  ) {}

  async exportSystem(caller: AuthenticatedUser, query: SystemExportQueryDto): Promise<Buffer> {
    const period = resolveReportMonth(query.month);
    const callerScope = await this.scope.resolve(caller);
    const viewModules = await this.loadViewModules(caller.roleId);

    const classWhere =
      callerScope.level === 'SELF'
        ? callerScope.studentIds.length > 0
          ? {
              enrollments: {
                some: { studentId: { in: callerScope.studentIds }, cancelledAt: null },
              },
            }
          : null
        : buildStaffClassScopeWhere(caller.id, callerScope);

    const scopedClasses =
      classWhere === null
        ? []
        : await this.prisma.class.findMany({
            where: classWhere,
            orderBy: { name: 'asc' },
            take: EXPORT_ROW_CAP,
            select: {
              id: true,
              name: true,
              status: true,
              capacity: true,
              defaultTuition: true,
              club: { select: { name: true, ward: { select: { name: true } } } },
            },
          });
    const scopedClassIds = scopedClasses.map((c) => c.id);

    const sheets: XlsxSheetInput[] = [];
    const includedSheetNames: string[] = [];

    if (viewModules.has('students')) {
      const studentWhere =
        callerScope.level === 'SELF'
          ? callerScope.studentIds.length > 0
            ? { id: { in: callerScope.studentIds }, deletedAt: null }
            : null
          : { deletedAt: null, AND: [this.scope.buildStudentWhere(caller.id, callerScope)] };

      const rows =
        studentWhere === null
          ? []
          : await this.prisma.studentProfile.findMany({
              where: studentWhere,
              orderBy: { fullName: 'asc' },
              take: EXPORT_ROW_CAP,
              include: { person: { select: { email: true } } },
            });

      const isInstructor = caller.role === 'INSTRUCTOR' || callerScope.level === 'ASSIGNED';
      const headers = isInstructor
        ? ['ID', 'StudentCode', 'FullName', 'DOB', 'Gender', 'Status', 'MedicalNotes']
        : ['ID', 'StudentCode', 'FullName', 'DOB', 'Gender', 'Status', 'Email', 'Phone'];

      sheets.push({
        name: 'Students',
        headers,
        rows: rows.map((row) => {
          const s = serializeStudent(row, caller.role, callerScope.level);
          const base = [
            String(s.id ?? ''),
            (s.studentCode as string | null) ?? '',
            String(s.fullName ?? ''),
            s.dob instanceof Date ? formatUtcDate(s.dob) : String(s.dob ?? ''),
            String(s.gender ?? ''),
            String(s.status ?? ''),
          ];
          return isInstructor
            ? [...base, (s.medicalNotes as string | null) ?? '']
            : [...base, (s.email as string | null) ?? '', (s.phone as string | null) ?? ''];
        }),
      });
      includedSheetNames.push('Students');
    }

    if (viewModules.has('classes')) {
      sheets.push({
        name: 'Classes',
        headers: ['ID', 'Name', 'Club', 'Ward', 'Status', 'Capacity', 'DefaultTuition'],
        rows: scopedClasses.map((c) => [
          c.id,
          c.name,
          c.club?.name ?? '',
          c.club?.ward.name ?? '',
          c.status,
          c.capacity,
          c.defaultTuition ?? null,
        ]),
      });
      includedSheetNames.push('Classes');
    }

    if (viewModules.has('enrollments')) {
      const enrollments =
        scopedClassIds.length === 0
          ? []
          : await this.prisma.enrollment.findMany({
              where: {
                classId: { in: scopedClassIds },
                cancelledAt: null,
                ...(callerScope.level === 'SELF'
                  ? { studentId: { in: callerScope.studentIds } }
                  : {}),
              },
              orderBy: { enrolledAt: 'desc' },
              take: EXPORT_ROW_CAP,
              select: {
                id: true,
                studentId: true,
                classId: true,
                enrolledAt: true,
                leftAt: true,
                student: { select: { fullName: true } },
                class: { select: { name: true } },
              },
            });
      sheets.push({
        name: 'Enrollments',
        headers: ['ID', 'Student', 'Class', 'JoinedOn', 'LeftOn'],
        rows: enrollments.map((e) => [
          e.id,
          e.student.fullName,
          e.class.name,
          formatUtcDate(e.enrolledAt),
          e.leftAt !== null ? formatUtcDate(e.leftAt) : '',
        ]),
      });
      includedSheetNames.push('Enrollments');
    }

    if (viewModules.has('attendance')) {
      const entries =
        scopedClassIds.length === 0
          ? []
          : await this.prisma.attendanceEntry.findMany({
              where: {
                enrollment: { cancelledAt: null },
                schedule: {
                  classId: { in: scopedClassIds },
                  sessionDate: {
                    gte: period.monthStartDate,
                    lt: period.nextMonthStartDate,
                  },
                },
                ...(callerScope.level === 'SELF'
                  ? { studentId: { in: callerScope.studentIds } }
                  : {}),
              },
              take: EXPORT_ROW_CAP,
              select: {
                id: true,
                status: true,
                note: true,
                student: { select: { fullName: true } },
                schedule: {
                  select: {
                    sessionDate: true,
                    class: { select: { name: true } },
                  },
                },
              },
            });
      sheets.push({
        name: 'Attendance',
        headers: ['ID', 'SessionDate', 'Class', 'Student', 'Status', 'Note'],
        rows: entries.map((e) => [
          e.id,
          formatUtcDate(e.schedule.sessionDate),
          e.schedule.class.name,
          e.student.fullName,
          e.status,
          e.note ?? '',
        ]),
      });
      includedSheetNames.push('Attendance');
    }

    if (
      viewModules.has('invoices') &&
      caller.role !== 'INSTRUCTOR' &&
      callerScope.level !== 'ASSIGNED'
    ) {
      const emptyStaffScope =
        (callerScope.level === 'WARD' && callerScope.wardIds.length === 0) ||
        (callerScope.level === 'CLUB' && callerScope.clubId === null);
      const invoices =
        (callerScope.level === 'SELF' && callerScope.studentIds.length === 0) || emptyStaffScope
          ? []
          : await this.prisma.invoice.findMany({
              where:
                callerScope.level === 'SELF'
                  ? { studentId: { in: callerScope.studentIds } }
                  : {
                      OR: [
                        ...(scopedClassIds.length > 0 ? [{ classId: { in: scopedClassIds } }] : []),
                        {
                          classId: null,
                          student: {
                            deletedAt: null,
                            AND: [this.scope.buildStudentWhere(caller.id, callerScope)],
                          },
                        },
                      ],
                    },
              orderBy: { issuedAt: 'desc' },
              take: EXPORT_ROW_CAP,
              select: {
                invoiceNo: true,
                type: true,
                status: true,
                subtotal: true,
                discount: true,
                total: true,
                dueDate: true,
                student: { select: { fullName: true } },
              },
            });
      sheets.push({
        name: 'Invoices',
        headers: [
          'InvoiceNo',
          'Student',
          'Type',
          'Status',
          'Subtotal',
          'Discount',
          'Total',
          'DueDate',
        ],
        rows: invoices.map((inv) => [
          inv.invoiceNo,
          inv.student.fullName,
          inv.type,
          inv.status,
          inv.subtotal,
          inv.discount,
          inv.total,
          formatUtcDate(inv.dueDate),
        ]),
      });
      includedSheetNames.push('Invoices');
    }

    if (viewModules.has('promotions')) {
      const proposals =
        scopedClassIds.length === 0
          ? []
          : await this.prisma.promotionProposal.findMany({
              where: {
                ...(callerScope.level === 'SELF'
                  ? { studentId: { in: callerScope.studentIds } }
                  : { classId: { in: scopedClassIds } }),
              },
              orderBy: { createdAt: 'desc' },
              take: EXPORT_ROW_CAP,
              select: {
                id: true,
                status: true,
                student: { select: { fullName: true } },
                proposedRank: { select: { name: true } },
              },
            });
      sheets.push({
        name: 'Promotions',
        headers: ['ID', 'Student', 'ProposedRank', 'Status'],
        rows: proposals.map((p) => [p.id, p.student.fullName, p.proposedRank.name, p.status]),
      });
      includedSheetNames.push('Promotions');
    }

    if (viewModules.has('belt-history')) {
      const emptyStaffScope =
        (callerScope.level === 'WARD' && callerScope.wardIds.length === 0) ||
        (callerScope.level === 'CLUB' && callerScope.clubId === null) ||
        (callerScope.level === 'SELF' && callerScope.studentIds.length === 0);
      const historyRows = emptyStaffScope
        ? []
        : await this.prisma.beltHistory.findMany({
            where:
              callerScope.level === 'SELF'
                ? { studentId: { in: callerScope.studentIds } }
                : {
                    student: {
                      deletedAt: null,
                      AND: [this.scope.buildStudentWhere(caller.id, callerScope)],
                    },
                  },
            orderBy: { awardedOn: 'desc' },
            take: EXPORT_ROW_CAP,
            select: {
              id: true,
              awardedOn: true,
              note: true,
              student: { select: { fullName: true } },
              rank: { select: { name: true } },
            },
          });
      sheets.push({
        name: 'BeltHistory',
        headers: ['ID', 'Student', 'Rank', 'AwardedOn', 'Note'],
        rows: historyRows.map((h) => [
          h.id,
          h.student.fullName,
          h.rank.name,
          formatUtcDate(h.awardedOn),
          h.note ?? '',
        ]),
      });
      includedSheetNames.push('BeltHistory');
    }

    if (viewModules.has('announcements')) {
      const provinceGuard =
        callerScope.provinceId !== null ? { provinceId: callerScope.provinceId } : {};
      const announcementWhere =
        callerScope.level === 'PROVINCE'
          ? { status: 'PUBLISHED' as const, ...provinceGuard }
          : {
              AND: [
                { status: 'PUBLISHED' as const },
                provinceGuard,
                {
                  OR: [
                    { audience: 'ALL' as const },
                    ...(scopedClassIds.length > 0
                      ? [{ audience: 'CLASS' as const, classId: { in: scopedClassIds } }]
                      : []),
                  ],
                },
              ],
            };
      const announcements = await this.prisma.announcement.findMany({
        where: announcementWhere,
        orderBy: { publishedAt: 'desc' },
        take: EXPORT_ROW_CAP,
        select: {
          id: true,
          title: true,
          audience: true,
          publishedAt: true,
        },
      });
      sheets.push({
        name: 'Announcements',
        headers: ['ID', 'Title', 'Audience', 'PublishedAt'],
        rows: announcements.map((a) => [
          a.id,
          a.title,
          a.audience,
          a.publishedAt?.toISOString() ?? '',
        ]),
      });
      includedSheetNames.push('Announcements');
    }

    if (caller.role === 'ADMIN' && viewModules.has('settings')) {
      const settings = await this.prisma.systemSetting.findMany({
        where: callerScope.provinceId !== null ? { provinceId: callerScope.provinceId } : {},
        orderBy: { name: 'asc' },
        take: EXPORT_ROW_CAP,
        select: { id: true, name: true, value: true, status: true, description: true },
      });
      const safeSettings = settings.filter(
        (s) => !isSecretKeyName(s.name) && !containsSecretValue(s.value),
      );
      sheets.push({
        name: 'Settings',
        headers: ['ID', 'Name', 'Value', 'Status', 'Description'],
        rows: safeSettings.map((s) => [
          s.id,
          s.name,
          s.value === null ? 'null' : JSON.stringify(s.value),
          s.status,
          s.description ?? '',
        ]),
      });
      includedSheetNames.push('Settings');
    }

    if (
      (caller.role === 'ADMIN' || caller.role === 'MASTER' || caller.role === 'INSTRUCTOR') &&
      viewModules.has('audit')
    ) {
      const auditRows = await this.auditQuery.listForExport(caller, 1000);
      sheets.push({
        name: 'Audit',
        headers: [
          'EventId',
          'Action',
          'ActorName',
          'ActorRole',
          'EntityType',
          'Success',
          'CreatedAt',
        ],
        rows: auditRows.map((a) => [
          String(a.eventId ?? ''),
          String(a.action ?? ''),
          (a.actorName as string | null) ?? '',
          (a.actorRole as string | null) ?? '',
          (a.entityType as string | null) ?? '',
          Boolean(a.success),
          a.createdAt instanceof Date ? a.createdAt.toISOString() : String(a.createdAt ?? ''),
        ]),
      });
      includedSheetNames.push('Audit');
    }

    const summarySheet: XlsxSheetInput = {
      name: 'Summary',
      headers: ['Key', 'Value'],
      rows: [
        ['Month', period.month],
        ['Role', caller.role],
        ['ScopeLevel', callerScope.level],
        ['ExportedAt', new Date().toISOString()],
        ['Sheets', includedSheetNames.join(', ')],
      ],
    };

    const buffer = buildXlsxWorkbook([summarySheet, ...sheets]);

    this.audit.record({
      userId: caller.id,
      event: 'system_exported',
      success: true,
      detail: `export:${period.month} sheets:${includedSheetNames.length}`,
      provinceId: callerScope.provinceId,
      entityType: 'exports',
      afterData: { period: period.month, status: 'EXPORTED' },
    });

    return buffer;
  }

  private async loadViewModules(roleId: string | null | undefined): Promise<Set<string>> {
    if (roleId === null || roleId === undefined) {
      return new Set<string>();
    }
    const rows = await this.prisma.rolePermission.findMany({
      where: { roleId, action: 'V' },
      select: { moduleCode: true },
    });
    return new Set(rows.map((r) => r.moduleCode));
  }
}
