import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type AttendanceEntryStatus } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService } from '../auth/scope/scope.service';
import { formatUtcDate, formatVietnamTime } from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import {
  assertStaffScheduleAccess,
  buildScheduleScopeWhere,
  monthRangeUtc,
} from './attendance.helpers';
import type {
  AttendanceHistoryQueryDto,
  AttendanceSummaryQueryDto,
  ListAttendanceQueryDto,
} from './dto/attendance.dto';

const ENTRY_INCLUDE = {
  student: {
    select: {
      id: true,
      studentCode: true,
      fullName: true,
    },
  },
  schedule: {
    select: {
      id: true,
      classId: true,
      instructorId: true,
      sessionDate: true,
      startsAt: true,
      endsAt: true,
      status: true,
      class: {
        select: {
          id: true,
          name: true,
          instructorId: true,
          clubId: true,
          club: {
            select: {
              id: true,
              name: true,
              wardId: true,
              ward: { select: { provinceId: true } },
            },
          },
        },
      },
      sessions: {
        select: {
          status: true,
          closedAt: true,
          unlockedAt: true,
          unlockRequestId: true,
        },
        take: 1,
      },
    },
  },
  confirmedByUser: {
    select: {
      id: true,
      email: true,
      person: { select: { fullName: true } },
    },
  },
} satisfies Prisma.AttendanceEntryInclude;

type EntryWithDetails = Prisma.AttendanceEntryGetPayload<{ include: typeof ENTRY_INCLUDE }>;

/**
 * Attendance read & reporting surface (UC-17.01..UC-17.08, API-051..API-052):
 * paginated entry list, entry detail with change audit trail, per-student
 * history/summary, and monthly attendance report.
 */
@Injectable()
export class AttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ownership: StudentOwnershipService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListAttendanceQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    if (query.studentId !== undefined) {
      await this.ownership.assertCanAccess(caller, query.studentId);
    }

    const scope = await this.scope.resolve(caller);
    const filters: Prisma.AttendanceEntryWhereInput[] = [];

    if (scope.level === 'SELF') {
      if (scope.studentIds.length === 0) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({ studentId: { in: scope.studentIds } });
    } else {
      const scheduleScope = buildScheduleScopeWhere(caller.id, scope);
      if (scheduleScope === null) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({ schedule: scheduleScope });
    }

    if (query.classId !== undefined) {
      filters.push({ schedule: { classId: query.classId } });
    }
    if (query.studentId !== undefined) {
      filters.push({ studentId: query.studentId });
    }
    if (query.scheduleId !== undefined) {
      filters.push({ scheduleId: query.scheduleId });
    }
    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.month !== undefined) {
      const { start, end } = monthRangeUtc(query.month);
      filters.push({ schedule: { sessionDate: { gte: start, lt: end } } });
    }
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { student: { fullName: { contains: term, mode: 'insensitive' } } },
          { student: { studentCode: { contains: term, mode: 'insensitive' } } },
          { schedule: { class: { name: { contains: term, mode: 'insensitive' } } } },
        ],
      });
    }

    const where: Prisma.AttendanceEntryWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [entries, total] = await this.prisma.$transaction([
      this.prisma.attendanceEntry.findMany({
        where,
        include: ENTRY_INCLUDE,
        orderBy: [{ schedule: { startsAt: 'desc' } }, { student: { fullName: 'asc' } }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.attendanceEntry.count({ where }),
    ]);

    return {
      items: entries.map((entry) => this.serializeEntry(entry)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getById(caller: AuthenticatedUser, id: string): Promise<Record<string, unknown>> {
    const entry = await this.prisma.attendanceEntry.findUnique({
      where: { id },
      include: ENTRY_INCLUDE,
    });
    if (entry === null) {
      throw new NotFoundException('Not found');
    }

    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      if (!scope.studentIds.includes(entry.studentId)) {
        throw new NotFoundException('Not found');
      }
    } else {
      assertStaffScheduleAccess(caller, scope, {
        id: entry.schedule.id,
        classId: entry.schedule.classId,
        instructorId: entry.schedule.instructorId,
        class: entry.schedule.class,
      });
    }

    const changes = await this.prisma.attendanceChange.findMany({
      where: { scheduleId: entry.scheduleId, studentId: entry.studentId },
      orderBy: { createdAt: 'asc' },
    });

    return {
      ...this.serializeEntry(entry),
      changes: changes.map((c) => ({
        id: c.id,
        action: c.action,
        beforeStatus: c.beforeStatus,
        afterStatus: c.afterStatus,
        reason: c.reason,
        actorId: c.actorId,
        actorName: c.actorName,
        unlockRequestId: c.unlockRequestId,
        createdAt: c.createdAt,
      })),
    };
  }

  /** Attendance history for one student, guarded by plan 7.3 for every role. */
  async history(
    caller: AuthenticatedUser,
    studentId: string,
    query: AttendanceHistoryQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    await this.ownership.assertCanAccess(caller, studentId);
    const sessionDate: Prisma.DateTimeFilter = {
      ...(query.from === undefined ? {} : { gte: new Date(query.from) }),
      ...(query.to === undefined ? {} : { lte: new Date(query.to) }),
    };
    const where: Prisma.AttendanceEntryWhereInput = {
      studentId,
      status: { not: 'UNMARKED' },
      ...(query.from === undefined && query.to === undefined ? {} : { schedule: { sessionDate } }),
    };
    const [entries, total] = await this.prisma.$transaction([
      this.prisma.attendanceEntry.findMany({
        where,
        include: {
          schedule: {
            select: {
              id: true,
              sessionDate: true,
              classId: true,
              class: { select: { name: true } },
            },
          },
        },
        orderBy: { schedule: { sessionDate: 'desc' } },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.attendanceEntry.count({ where }),
    ]);
    return {
      items: entries.map((entry) => ({
        id: entry.id,
        sessionId: entry.scheduleId,
        scheduleId: entry.scheduleId,
        sessionDate: entry.schedule.sessionDate,
        classId: entry.schedule.classId,
        className: entry.schedule.class.name,
        status: entry.status,
        note: entry.note,
      })),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /** Monthly present/late/absent/excused counts (plan 8). */
  async summary(
    caller: AuthenticatedUser,
    query: AttendanceSummaryQueryDto,
  ): Promise<Record<string, unknown>> {
    await this.ownership.assertCanAccess(caller, query.studentId);
    const { start, end } = monthRangeUtc(query.month);
    const entries = await this.prisma.attendanceEntry.findMany({
      where: {
        studentId: query.studentId,
        status: { not: 'UNMARKED' },
        schedule: { sessionDate: { gte: start, lt: end } },
      },
      select: { status: true },
    });
    const counts: Record<Exclude<AttendanceEntryStatus, 'UNMARKED'>, number> = {
      PRESENT: 0,
      LATE: 0,
      ABSENT: 0,
      EXCUSED: 0,
    };
    for (const entry of entries) {
      if (entry.status !== 'UNMARKED') {
        counts[entry.status] += 1;
      }
    }
    return { studentId: query.studentId, month: query.month, ...counts, total: entries.length };
  }

  /**
   * Attendance report for one month (matrix row 26): per-class session counts and
   * status totals scoped via ScopeService.
   */
  async monthlyReport(
    caller: AuthenticatedUser,
    month: number,
    year: number,
  ): Promise<Array<Record<string, unknown>>> {
    const rangeStart = new Date(Date.UTC(year, month - 1, 1));
    const rangeEnd = new Date(Date.UTC(year, month, 1));
    const scope = await this.scope.resolve(caller);

    let classWhere: Prisma.ClassWhereInput;
    if (scope.level === 'PROVINCE') {
      classWhere =
        scope.provinceId === null
          ? {}
          : {
              OR: [{ clubId: null }, { club: { ward: { provinceId: scope.provinceId } } }],
            };
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) return [];
      classWhere = {
        club: {
          wardId: { in: scope.wardIds },
          ...(scope.provinceId !== null ? { ward: { provinceId: scope.provinceId } } : {}),
        },
      };
    } else if (scope.level === 'CLUB') {
      if (scope.clubId === null) return [];
      classWhere = { clubId: scope.clubId };
    } else if (scope.level === 'ASSIGNED') {
      classWhere = { instructorId: caller.id, status: { not: 'ARCHIVED' } };
    } else {
      return [];
    }

    const classes = await this.prisma.class.findMany({
      where: classWhere,
      select: { id: true, name: true, status: true },
    });
    if (classes.length === 0) return [];

    const sessions = await this.prisma.attendanceSession.findMany({
      where: {
        classId: { in: classes.map((c) => c.id) },
        schedule: { sessionDate: { gte: rangeStart, lt: rangeEnd }, status: { not: 'CANCELLED' } },
      },
      select: { scheduleId: true, classId: true },
    });
    if (sessions.length === 0) {
      return classes.map((cls) => ({
        classId: cls.id,
        className: cls.name,
        sessionsHeld: 0,
        PRESENT: 0,
        LATE: 0,
        ABSENT: 0,
        EXCUSED: 0,
        markedRecords: 0,
        attendanceRate: null,
      }));
    }

    const grouped = await this.prisma.attendanceEntry.groupBy({
      by: ['status', 'scheduleId'],
      where: {
        scheduleId: { in: sessions.map((s) => s.scheduleId) },
        status: { not: 'UNMARKED' },
      },
      _count: { _all: true },
    });

    const statusBySchedule = new Map<string, Record<string, number>>();
    for (const row of grouped) {
      const bucket = statusBySchedule.get(row.scheduleId) ?? {};
      bucket[row.status] = row._count._all;
      statusBySchedule.set(row.scheduleId, bucket);
    }

    return classes.map((cls) => {
      const classSessions = sessions.filter((s) => s.classId === cls.id);
      let present = 0;
      let late = 0;
      let absent = 0;
      let excused = 0;
      for (const session of classSessions) {
        for (const [status, count] of Object.entries(
          statusBySchedule.get(session.scheduleId) ?? {},
        )) {
          if (status === 'PRESENT') present += count;
          else if (status === 'LATE') late += count;
          else if (status === 'ABSENT') absent += count;
          else if (status === 'EXCUSED') excused += count;
        }
      }
      const marked = present + late + absent + excused;
      return {
        classId: cls.id,
        className: cls.name,
        sessionsHeld: classSessions.length,
        PRESENT: present,
        LATE: late,
        ABSENT: absent,
        EXCUSED: excused,
        markedRecords: marked,
        attendanceRate: marked === 0 ? null : Math.round(((present + late) / marked) * 1000) / 10,
      };
    });
  }

  private serializeEntry(entry: EntryWithDetails): Record<string, unknown> {
    const session = entry.schedule.sessions[0] ?? null;
    return {
      id: entry.id,
      scheduleId: entry.scheduleId,
      classId: entry.schedule.classId,
      className: entry.schedule.class.name,
      clubId: entry.schedule.class.clubId ?? null,
      clubName: entry.schedule.class.club?.name ?? null,
      sessionDate: formatUtcDate(entry.schedule.sessionDate),
      startTime: formatVietnamTime(entry.schedule.startsAt),
      endTime: formatVietnamTime(entry.schedule.endsAt),
      sessionStatus: session?.status ?? 'OPEN',
      studentId: entry.studentId,
      studentCode: entry.student.studentCode ?? null,
      studentName: entry.student.fullName,
      fullName: entry.student.fullName,
      enrollmentId: entry.enrollmentId,
      status: entry.status,
      note: entry.note,
      confirmedAt: entry.confirmedAt,
      confirmedBy: entry.confirmedBy,
      confirmedByName:
        entry.confirmedByUser?.person?.fullName ?? entry.confirmedByUser?.email ?? null,
    };
  }
}
