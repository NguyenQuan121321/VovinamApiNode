import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AttendanceChangeKind,
  AttendanceEntryStatus,
  Prisma,
  ReviewState,
  ScheduleState,
  SessionState,
} from '@prisma/client';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService } from '../auth/scope/scope.service';
import {
  formatUtcDate,
  formatVietnamTime,
  parseIsoDateToUtcMidnight,
} from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertStaffScheduleAccess,
  buildEnrollmentOnDateWhere,
  buildScheduleScopeWhere,
  isEnrollmentCoveringDate,
  isExclusionConstraintError,
  monthRangeUtc,
  resolveActorDisplayName,
} from './attendance.helpers';
import type {
  AttendanceWorkflowDatesQueryDto,
  AttendanceWorkflowSessionsQueryDto,
  CloseAttendanceSessionDto,
  CorrectAttendanceEntryDto,
  CreateUnlockRequestDto,
  MarkAttendancePresentDto,
  ReviewUnlockRequestDto,
  UndoAttendanceMarkDto,
} from './dto/attendance.dto';

const WORKFLOW_SCHEDULE_INCLUDE = {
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
  instructor: {
    select: {
      id: true,
      email: true,
      person: { select: { fullName: true } },
    },
  },
  venue: { select: { id: true, name: true } },
  sessions: {
    select: {
      scheduleId: true,
      status: true,
      closedAt: true,
      closedBy: true,
      unlockedAt: true,
      unlockedBy: true,
      unlockRequestId: true,
    },
    take: 1,
  },
  unlockRequests: {
    orderBy: { createdAt: 'desc' },
    take: 5,
    include: {
      requestedByUser: {
        select: { id: true, email: true, person: { select: { fullName: true } } },
      },
      reviewedByUser: { select: { id: true, email: true, person: { select: { fullName: true } } } },
    },
  },
} satisfies Prisma.TrainingScheduleInclude;

type WorkflowSchedule = Prisma.TrainingScheduleGetPayload<{
  include: typeof WORKFLOW_SCHEDULE_INCLUDE;
}>;

/**
 * V20 schedule-keyed attendance workflow (UC-17.09..UC-17.19, API-157..163,
 * API-173..174) with R6 unlock request & post-unlock correction audit trail.
 */
@Injectable()
export class AttendanceWorkflowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  async listDates(
    caller: AuthenticatedUser,
    query: AttendanceWorkflowDatesQueryDto,
  ): Promise<{
    dates: string[];
    items: Array<{
      date: string;
      totalSessions: number;
      openSessions: number;
      closedSessions: number;
    }>;
  }> {
    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      throw new ForbiddenException('Forbidden');
    }
    const scheduleScope = buildScheduleScopeWhere(caller.id, scope);
    if (scheduleScope === null) {
      return { dates: [], items: [] };
    }

    const filters: Prisma.TrainingScheduleWhereInput[] = [
      scheduleScope,
      { status: { not: ScheduleState.CANCELLED } },
    ];
    if (query.classId !== undefined) {
      filters.push({ classId: query.classId });
    }
    if (query.clubId !== undefined) {
      filters.push({ class: { clubId: query.clubId } });
    }
    if (query.month !== undefined) {
      const { start, end } = monthRangeUtc(query.month);
      filters.push({ sessionDate: { gte: start, lt: end } });
    }

    const schedules = await this.prisma.trainingSchedule.findMany({
      where: { AND: filters },
      select: {
        sessionDate: true,
        sessions: { select: { status: true }, take: 1 },
      },
      orderBy: { sessionDate: 'asc' },
    });

    const byDate = new Map<
      string,
      { totalSessions: number; openSessions: number; closedSessions: number }
    >();
    for (const item of schedules) {
      const ymd = formatUtcDate(item.sessionDate);
      const bucket = byDate.get(ymd) ?? { totalSessions: 0, openSessions: 0, closedSessions: 0 };
      bucket.totalSessions += 1;
      if (item.sessions[0]?.status === SessionState.CLOSED) {
        bucket.closedSessions += 1;
      } else {
        bucket.openSessions += 1;
      }
      byDate.set(ymd, bucket);
    }

    const items = [...byDate.entries()].map(([date, counts]) => ({ date, ...counts }));
    return { dates: items.map((i) => i.date), items };
  }

  async listSessions(
    caller: AuthenticatedUser,
    query: AttendanceWorkflowSessionsQueryDto,
  ): Promise<{ date: string; items: Array<Record<string, unknown>>; total: number }> {
    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      throw new ForbiddenException('Forbidden');
    }
    const scheduleScope = buildScheduleScopeWhere(caller.id, scope);
    if (scheduleScope === null) {
      return { date: query.date, items: [], total: 0 };
    }

    const sessionDate = parseIsoDateToUtcMidnight(query.date);
    const filters: Prisma.TrainingScheduleWhereInput[] = [
      scheduleScope,
      { sessionDate, status: { not: ScheduleState.CANCELLED } },
    ];
    if (query.classId !== undefined) {
      filters.push({ classId: query.classId });
    }
    if (query.clubId !== undefined) {
      filters.push({ class: { clubId: query.clubId } });
    }

    const schedules = await this.prisma.trainingSchedule.findMany({
      where: { AND: filters },
      include: {
        ...WORKFLOW_SCHEDULE_INCLUDE,
        _count: { select: { entries: true } },
      },
      orderBy: [{ startsAt: 'asc' }, { createdAt: 'asc' }],
    });

    return {
      date: query.date,
      items: schedules.map((s) => ({
        ...this.serializeScheduleSession(s),
        entryCount: s._count.entries,
      })),
      total: schedules.length,
    };
  }

  async getSessionRoster(
    caller: AuthenticatedUser,
    scheduleId: string,
  ): Promise<Record<string, unknown>> {
    const schedule = await this.loadScopedSchedule(caller, scheduleId);
    const sessionDateYmd = formatUtcDate(schedule.sessionDate);

    const [enrollments, entries, leaves, changes] = await this.prisma.$transaction([
      this.prisma.enrollment.findMany({
        where: buildEnrollmentOnDateWhere(schedule.classId, sessionDateYmd),
        include: {
          student: { select: { id: true, studentCode: true, fullName: true } },
        },
        orderBy: { student: { fullName: 'asc' } },
      }),
      this.prisma.attendanceEntry.findMany({
        where: { scheduleId },
        include: {
          confirmedByUser: {
            select: { id: true, email: true, person: { select: { fullName: true } } },
          },
        },
      }),
      this.prisma.leaveRequest.findMany({
        where: { scheduleId, status: { in: ['PENDING', 'APPROVED'] } },
        select: { id: true, studentId: true, status: true, reason: true },
      }),
      this.prisma.attendanceChange.findMany({
        where: { scheduleId },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const eligibleEnrollments = enrollments.filter((e) =>
      isEnrollmentCoveringDate(e, sessionDateYmd),
    );
    const entryByStudent = new Map(entries.map((e) => [e.studentId, e]));
    const leaveByStudent = new Map<string, (typeof leaves)[number]>();
    for (const leave of leaves) {
      const prev = leaveByStudent.get(leave.studentId);
      if (prev === undefined || leave.status === 'APPROVED') {
        leaveByStudent.set(leave.studentId, leave);
      }
    }

    const counts: Record<AttendanceEntryStatus, number> = {
      UNMARKED: 0,
      PRESENT: 0,
      LATE: 0,
      ABSENT: 0,
      EXCUSED: 0,
    };

    const roster = eligibleEnrollments.map((enrollment) => {
      const entry = entryByStudent.get(enrollment.studentId);
      const leave = leaveByStudent.get(enrollment.studentId);
      const status = entry?.status ?? AttendanceEntryStatus.UNMARKED;
      counts[status] += 1;
      return {
        entryId: entry?.id ?? null,
        enrollmentId: enrollment.id,
        studentId: enrollment.studentId,
        studentCode: enrollment.student.studentCode ?? null,
        fullName: enrollment.student.fullName,
        status,
        note: entry?.note ?? null,
        confirmedAt: entry?.confirmedAt ?? null,
        confirmedBy: entry?.confirmedBy ?? null,
        confirmedByName:
          entry?.confirmedByUser?.person?.fullName ?? entry?.confirmedByUser?.email ?? null,
        hasApprovedLeave: leave?.status === 'APPROVED',
        leaveStatus: leave?.status ?? null,
        leaveId: leave?.id ?? null,
      };
    });

    return {
      ...this.serializeScheduleSession(schedule),
      summary: {
        totalEligible: roster.length,
        ...counts,
      },
      roster,
      changes: changes.map((c) => this.serializeChange(c)),
    };
  }

  async markPresent(
    caller: AuthenticatedUser,
    scheduleId: string,
    dto: MarkAttendancePresentDto,
  ): Promise<Record<string, unknown>> {
    const uniqueIds = new Set(dto.studentIds);
    if (uniqueIds.size !== dto.studentIds.length) {
      throw new BadRequestException('Duplicate studentIds in request');
    }

    const schedule = await this.loadScopedSchedule(caller, scheduleId);
    if (schedule.status === ScheduleState.CANCELLED) {
      throw new ConflictException('Cancelled training schedule cannot record attendance');
    }
    const now = new Date();
    if (schedule.startsAt > now) {
      throw new ConflictException('Training schedule has not started yet');
    }

    const sessionDateYmd = formatUtcDate(schedule.sessionDate);
    const targetStatus: AttendanceEntryStatus = dto.status ?? AttendanceEntryStatus.PRESENT;
    const customReason = dto.reason?.trim() ?? '';

    const result = await this.prisma.$transaction(async (tx) => {
      await this.lockScheduleTx(tx, scheduleId);
      const session = await this.findOrCreateOpenSessionTx(tx, scheduleId, schedule.classId);
      if (session.status === SessionState.CLOSED) {
        throw new ConflictException('Attendance session is closed');
      }

      const candidateEnrollments = await tx.enrollment.findMany({
        where: {
          ...buildEnrollmentOnDateWhere(schedule.classId, sessionDateYmd),
          studentId: { in: dto.studentIds },
        },
        select: {
          id: true,
          studentId: true,
          enrolledAt: true,
          leftAt: true,
          cancelledAt: true,
        },
      });
      const enrollmentByStudent = new Map<string, string>();
      for (const e of candidateEnrollments) {
        if (isEnrollmentCoveringDate(e, sessionDateYmd)) {
          enrollmentByStudent.set(e.studentId, e.id);
        }
      }
      if (enrollmentByStudent.size !== dto.studentIds.length) {
        throw new BadRequestException(
          'Some students do not have an active enrollment covering this session date',
        );
      }

      const existingEntries = await tx.attendanceEntry.findMany({
        where: { scheduleId, studentId: { in: dto.studentIds } },
      });
      const existingMap = new Map(existingEntries.map((e) => [e.studentId, e]));
      const isPostUnlock = session.unlockedAt !== null;
      const actorName = isPostUnlock ? await resolveActorDisplayName(tx, caller.id) : '';
      const updatedItems = [];

      for (const studentId of dto.studentIds) {
        const enrollmentId = enrollmentByStudent.get(studentId);
        if (enrollmentId === undefined) {
          throw new BadRequestException('Student is not enrolled for this session date');
        }
        const prev = existingMap.get(studentId);
        const beforeStatus = prev?.status ?? AttendanceEntryStatus.UNMARKED;
        const nextNote = dto.note !== undefined ? dto.note : (prev?.note ?? null);

        const saved = await tx.attendanceEntry.upsert({
          where: { scheduleId_studentId: { scheduleId, studentId } },
          create: {
            scheduleId,
            studentId,
            enrollmentId,
            status: targetStatus,
            confirmedAt: now,
            confirmedBy: caller.id,
            note: nextNote,
          },
          update: {
            enrollmentId,
            status: targetStatus,
            confirmedAt: now,
            confirmedBy: caller.id,
            note: nextNote,
          },
        });
        updatedItems.push(saved);

        // R6 hardening: no silent edits after a session has been unlocked.
        if (isPostUnlock && beforeStatus !== targetStatus) {
          const fallbackReason =
            session.unlockRequestId !== null
              ? `Post-unlock attendance mark (${session.unlockRequestId})`
              : 'Post-unlock attendance mark';
          await tx.attendanceChange.create({
            data: {
              scheduleId,
              studentId,
              action: AttendanceChangeKind.CORRECTION,
              beforeStatus,
              afterStatus: targetStatus,
              reason: customReason !== '' ? customReason : fallbackReason,
              actorId: caller.id,
              actorName,
              unlockRequestId: session.unlockRequestId,
            },
          });
        }
      }

      return {
        scheduleId,
        status: session.status,
        postUnlockTracked: isPostUnlock,
        items: updatedItems.map((item) => ({
          id: item.id,
          scheduleId: item.scheduleId,
          studentId: item.studentId,
          enrollmentId: item.enrollmentId,
          status: item.status,
          confirmedAt: item.confirmedAt,
          confirmedBy: item.confirmedBy,
          note: item.note,
        })),
      };
    });

    const trimmedNote = dto.note?.trim() ?? '';
    this.audit.record({
      userId: caller.id,
      event: 'attendance_marked_present',
      success: true,
      detail: `schedule:${scheduleId} count:${dto.studentIds.length} status:${targetStatus}`,
      ...(customReason !== '' || trimmedNote !== ''
        ? { reason: customReason !== '' ? customReason : trimmedNote }
        : {}),
    });

    return result;
  }

  async undoMark(
    caller: AuthenticatedUser,
    scheduleId: string,
    dto: UndoAttendanceMarkDto,
  ): Promise<Record<string, unknown>> {
    const trimmedReason = dto.reason.trim();
    if (trimmedReason === '') {
      throw new BadRequestException('Reason is required to undo attendance');
    }

    const schedule = await this.loadScopedSchedule(caller, scheduleId);
    if (schedule.status === ScheduleState.CANCELLED) {
      throw new ConflictException('Cancelled training schedule cannot be modified');
    }
    if (schedule.startsAt > new Date()) {
      throw new ConflictException('Training schedule has not started yet');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      await this.lockScheduleTx(tx, scheduleId);
      const session = await tx.attendanceSession.findUnique({ where: { scheduleId } });
      if (session === null || session.status !== SessionState.OPEN) {
        throw new ConflictException('Only OPEN attendance sessions can be undone');
      }

      const entry = await tx.attendanceEntry.findUnique({
        where: { scheduleId_studentId: { scheduleId, studentId: dto.studentId } },
      });
      if (
        entry === null ||
        (entry.status !== AttendanceEntryStatus.PRESENT &&
          entry.status !== AttendanceEntryStatus.LATE)
      ) {
        throw new ConflictException('Only PRESENT or LATE marks can be undone');
      }

      const actorName = await resolveActorDisplayName(tx, caller.id);
      const updated = await tx.attendanceEntry.update({
        where: { scheduleId_studentId: { scheduleId, studentId: dto.studentId } },
        data: {
          status: AttendanceEntryStatus.UNMARKED,
          confirmedAt: null,
          confirmedBy: null,
          note: null,
        },
      });
      const change = await tx.attendanceChange.create({
        data: {
          scheduleId,
          studentId: dto.studentId,
          action: AttendanceChangeKind.UNDO,
          beforeStatus: entry.status,
          afterStatus: AttendanceEntryStatus.UNMARKED,
          reason: trimmedReason,
          actorId: caller.id,
          actorName,
          unlockRequestId: session.unlockRequestId,
        },
      });
      return {
        entry: {
          id: updated.id,
          scheduleId: updated.scheduleId,
          studentId: updated.studentId,
          status: updated.status,
        },
        change: this.serializeChange(change),
      };
    });

    this.audit.record({
      userId: caller.id,
      event: 'attendance_undone',
      success: true,
      detail: `schedule:${scheduleId} student:${dto.studentId}`,
    });
    return result;
  }

  async closeSession(
    caller: AuthenticatedUser,
    scheduleId: string,
    dto: CloseAttendanceSessionDto,
  ): Promise<Record<string, unknown>> {
    if (dto.confirm === false) {
      throw new BadRequestException('Confirmation is required to close the session');
    }

    const schedule = await this.loadScopedSchedule(caller, scheduleId);
    if (schedule.status === ScheduleState.CANCELLED) {
      throw new ConflictException('Cancelled training schedule cannot be closed');
    }
    const now = new Date();
    if (schedule.endsAt > now) {
      throw new ConflictException('Cannot close attendance session before schedule endsAt');
    }

    const sessionDateYmd = formatUtcDate(schedule.sessionDate);

    const summary = await this.prisma.$transaction(async (tx) => {
      await this.lockScheduleTx(tx, scheduleId);
      const session = await this.findOrCreateOpenSessionTx(tx, scheduleId, schedule.classId);
      if (session.status === SessionState.CLOSED) {
        throw new ConflictException('Attendance session is already closed');
      }

      const [enrollments, existingEntries, approvedLeaves] = await Promise.all([
        tx.enrollment.findMany({
          where: buildEnrollmentOnDateWhere(schedule.classId, sessionDateYmd),
          select: {
            id: true,
            studentId: true,
            enrolledAt: true,
            leftAt: true,
            cancelledAt: true,
          },
        }),
        tx.attendanceEntry.findMany({ where: { scheduleId } }),
        tx.leaveRequest.findMany({
          where: { scheduleId, status: 'APPROVED' },
          select: { studentId: true },
        }),
      ]);

      const eligible = enrollments.filter((e) => isEnrollmentCoveringDate(e, sessionDateYmd));
      const entryByStudent = new Map(existingEntries.map((e) => [e.studentId, e]));
      const approvedStudentIds = new Set(approvedLeaves.map((l) => l.studentId));
      const isPostUnlock = session.unlockedAt !== null;
      const actorName = isPostUnlock ? await resolveActorDisplayName(tx, caller.id) : '';

      let excusedCount = 0;
      let absentCount = 0;
      let alreadyMarkedCount = 0;

      for (const enrollment of eligible) {
        const existing = entryByStudent.get(enrollment.studentId);
        if (existing !== undefined && existing.status !== AttendanceEntryStatus.UNMARKED) {
          alreadyMarkedCount += 1;
          continue;
        }
        const finalStatus = approvedStudentIds.has(enrollment.studentId)
          ? AttendanceEntryStatus.EXCUSED
          : AttendanceEntryStatus.ABSENT;
        if (finalStatus === AttendanceEntryStatus.EXCUSED) {
          excusedCount += 1;
        } else {
          absentCount += 1;
        }

        await tx.attendanceEntry.upsert({
          where: { scheduleId_studentId: { scheduleId, studentId: enrollment.studentId } },
          create: {
            scheduleId,
            studentId: enrollment.studentId,
            enrollmentId: enrollment.id,
            status: finalStatus,
            confirmedAt: now,
            confirmedBy: caller.id,
          },
          update: {
            enrollmentId: enrollment.id,
            status: finalStatus,
            confirmedAt: now,
            confirmedBy: caller.id,
          },
        });

        if (isPostUnlock) {
          await tx.attendanceChange.create({
            data: {
              scheduleId,
              studentId: enrollment.studentId,
              action: AttendanceChangeKind.CORRECTION,
              beforeStatus: AttendanceEntryStatus.UNMARKED,
              afterStatus: finalStatus,
              reason: 'Post-unlock session close auto-fill',
              actorId: caller.id,
              actorName,
              unlockRequestId: session.unlockRequestId,
            },
          });
        }
      }

      const closedSession = await tx.attendanceSession.update({
        where: { scheduleId },
        data: {
          status: SessionState.CLOSED,
          closedAt: now,
          closedBy: caller.id,
        },
      });
      await tx.trainingSchedule.update({
        where: { id: scheduleId },
        data: { status: ScheduleState.COMPLETED },
      });

      return {
        scheduleId,
        status: closedSession.status,
        scheduleStatus: ScheduleState.COMPLETED,
        closedAt: closedSession.closedAt,
        closedBy: closedSession.closedBy,
        excusedCount,
        absentCount,
        alreadyMarkedCount,
        totalStudents: eligible.length,
      };
    });

    this.audit.record({
      userId: caller.id,
      event: 'attendance_session_closed',
      success: true,
      detail: `schedule:${scheduleId} excused:${summary.excusedCount} absent:${summary.absentCount}`,
    });
    return summary;
  }

  async correctEntry(
    caller: AuthenticatedUser,
    scheduleId: string,
    dto: CorrectAttendanceEntryDto,
  ): Promise<Record<string, unknown>> {
    const trimmedReason = dto.reason.trim();
    if (trimmedReason === '') {
      throw new BadRequestException('Reason is required to correct closed attendance');
    }

    const schedule = await this.loadScopedSchedule(caller, scheduleId);
    if (schedule.status === ScheduleState.CANCELLED) {
      throw new ConflictException('Cancelled training schedule cannot be corrected');
    }

    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      await this.lockScheduleTx(tx, scheduleId);
      const session = await tx.attendanceSession.findUnique({ where: { scheduleId } });
      if (session === null || session.status !== SessionState.CLOSED) {
        throw new ConflictException('Only CLOSED attendance sessions can be corrected');
      }

      const entry = await tx.attendanceEntry.findUnique({
        where: { scheduleId_studentId: { scheduleId, studentId: dto.studentId } },
      });
      if (entry === null) {
        throw new NotFoundException('Not found');
      }
      if (entry.status === dto.status) {
        throw new ConflictException('Attendance entry already has this status');
      }

      const actorName = await resolveActorDisplayName(tx, caller.id);
      const updated = await tx.attendanceEntry.update({
        where: { scheduleId_studentId: { scheduleId, studentId: dto.studentId } },
        data: {
          status: dto.status,
          confirmedAt: now,
          confirmedBy: caller.id,
          ...(dto.note !== undefined ? { note: dto.note } : {}),
        },
      });
      const change = await tx.attendanceChange.create({
        data: {
          scheduleId,
          studentId: dto.studentId,
          action: AttendanceChangeKind.CORRECTION,
          beforeStatus: entry.status,
          afterStatus: dto.status,
          reason: trimmedReason,
          actorId: caller.id,
          actorName,
        },
      });

      return {
        entry: {
          id: updated.id,
          scheduleId: updated.scheduleId,
          studentId: updated.studentId,
          status: updated.status,
          note: updated.note,
          confirmedAt: updated.confirmedAt,
          confirmedBy: updated.confirmedBy,
        },
        change: this.serializeChange(change),
      };
    });

    this.audit.record({
      userId: caller.id,
      event: 'attendance_corrected',
      success: true,
      detail: `schedule:${scheduleId} student:${dto.studentId} status:${dto.status}`,
    });
    return result;
  }

  async requestUnlock(
    caller: AuthenticatedUser,
    scheduleId: string,
    dto: CreateUnlockRequestDto,
  ): Promise<Record<string, unknown>> {
    const trimmedReason = dto.reason.trim();
    if (trimmedReason === '') {
      throw new BadRequestException('Reason is required for unlock request');
    }

    const schedule = await this.loadScopedSchedule(caller, scheduleId);
    if (schedule.status === ScheduleState.CANCELLED) {
      throw new ConflictException('Cancelled training schedule cannot be unlocked');
    }
    const session = schedule.sessions[0] ?? null;
    if (session === null || session.status !== SessionState.CLOSED) {
      throw new ConflictException('Only CLOSED attendance sessions can be requested for unlock');
    }

    const existingPending = await this.prisma.attendanceUnlockRequest.findFirst({
      where: { scheduleId, status: ReviewState.PENDING },
      select: { id: true },
    });
    if (existingPending !== null) {
      throw new ConflictException('A pending unlock request already exists for this session');
    }

    try {
      const created = await this.prisma.attendanceUnlockRequest.create({
        data: {
          scheduleId,
          requestedBy: caller.id,
          reason: trimmedReason,
          status: ReviewState.PENDING,
        },
        include: {
          requestedByUser: {
            select: { id: true, email: true, person: { select: { fullName: true } } },
          },
          reviewedByUser: {
            select: { id: true, email: true, person: { select: { fullName: true } } },
          },
        },
      });

      this.audit.record({
        userId: caller.id,
        event: 'attendance_unlock_requested',
        success: true,
        detail: `schedule:${scheduleId} request:${created.id}`,
      });

      return this.serializeUnlockRequest(created);
    } catch (error) {
      if (isExclusionConstraintError(error, 'attendance_unlock_requests_one_pending_excl')) {
        throw new ConflictException('A pending unlock request already exists for this session');
      }
      throw error;
    }
  }

  async reviewUnlock(
    caller: AuthenticatedUser,
    scheduleId: string,
    dto: ReviewUnlockRequestDto,
  ): Promise<Record<string, unknown>> {
    const trimmedReason = dto.reason?.trim() ?? '';
    if (dto.decision === 'REJECTED' && trimmedReason === '') {
      throw new BadRequestException('Reason is required when rejecting an unlock request');
    }

    const schedule = await this.loadScopedSchedule(caller, scheduleId);
    if (schedule.status === ScheduleState.CANCELLED) {
      throw new ConflictException('Cancelled training schedule cannot be unlocked');
    }
    const session = schedule.sessions[0] ?? null;
    if (session === null || session.status !== SessionState.CLOSED) {
      throw new ConflictException('Attendance session is not CLOSED');
    }

    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockScheduleTx(tx, scheduleId);
      const freshSession = await tx.attendanceSession.findUnique({ where: { scheduleId } });
      if (freshSession != null && freshSession.status !== SessionState.CLOSED) {
        throw new ConflictException('Attendance session is not CLOSED');
      }
      const unlockRequest =
        dto.unlockRequestId !== undefined
          ? await tx.attendanceUnlockRequest.findFirst({
              where: { id: dto.unlockRequestId, scheduleId },
            })
          : await tx.attendanceUnlockRequest.findFirst({
              where: { scheduleId, status: ReviewState.PENDING },
              orderBy: { createdAt: 'desc' },
            });

      if (unlockRequest === null) {
        throw new NotFoundException('Not found');
      }
      if (unlockRequest.status !== ReviewState.PENDING) {
        throw new ConflictException('Unlock request has already been reviewed');
      }

      const claimed = await tx.attendanceUnlockRequest.updateMany({
        where: { id: unlockRequest.id, status: ReviewState.PENDING },
        data: {
          status: dto.decision,
          reviewedBy: caller.id,
          reviewedAt: now,
          reviewReason: trimmedReason !== '' ? trimmedReason : null,
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('Unlock request has already been reviewed');
      }

      const actorName = await resolveActorDisplayName(tx, caller.id);
      const provinceId = schedule.class.club?.ward.provinceId ?? null;

      let sessionStatus: SessionState = SessionState.CLOSED;
      let unlockedAt: Date | null = session.unlockedAt;
      let unlockedBy: string | null = session.unlockedBy;

      if (dto.decision === 'APPROVED') {
        const reopened = await tx.attendanceSession.update({
          where: { scheduleId },
          data: {
            status: SessionState.OPEN,
            closedAt: null,
            closedBy: null,
            unlockedAt: now,
            unlockedBy: caller.id,
            unlockRequestId: unlockRequest.id,
          },
        });
        await tx.trainingSchedule.update({
          where: { id: scheduleId },
          data: { status: ScheduleState.SCHEDULED },
        });
        sessionStatus = reopened.status;
        unlockedAt = reopened.unlockedAt;
        unlockedBy = reopened.unlockedBy;

        // R6 explicit UNLOCK audit entry in the same transaction.
        await tx.auditLog.create({
          data: {
            eventId: randomUUID(),
            userId: caller.id,
            event: 'attendance_session_unlocked',
            success: true,
            detail: `schedule:${scheduleId} unlockRequest:${unlockRequest.id} action:UNLOCK`,
            provinceId,
            actorName,
            actorRole: caller.role,
            entityType: 'attendance_session',
            entityId: scheduleId,
            reason: trimmedReason !== '' ? trimmedReason : unlockRequest.reason,
            beforeData: {
              status: SessionState.CLOSED,
              closedAt: session.closedAt?.toISOString() ?? null,
              closedBy: session.closedBy,
            },
            afterData: {
              action: 'UNLOCK',
              status: SessionState.OPEN,
              unlockedAt: now.toISOString(),
              unlockedBy: caller.id,
              unlockRequestId: unlockRequest.id,
            },
          },
        });
      } else {
        await tx.auditLog.create({
          data: {
            eventId: randomUUID(),
            userId: caller.id,
            event: 'attendance_unlock_rejected',
            success: true,
            detail: `schedule:${scheduleId} unlockRequest:${unlockRequest.id} action:REJECT_UNLOCK`,
            provinceId,
            actorName,
            actorRole: caller.role,
            entityType: 'attendance_unlock_request',
            entityId: unlockRequest.id,
            reason: trimmedReason,
            beforeData: { status: ReviewState.PENDING },
            afterData: { status: ReviewState.REJECTED, sessionStatus: SessionState.CLOSED },
          },
        });
      }

      const refreshedRequest = await tx.attendanceUnlockRequest.findUniqueOrThrow({
        where: { id: unlockRequest.id },
        include: {
          requestedByUser: {
            select: { id: true, email: true, person: { select: { fullName: true } } },
          },
          reviewedByUser: {
            select: { id: true, email: true, person: { select: { fullName: true } } },
          },
        },
      });

      return {
        unlockRequest: this.serializeUnlockRequest(refreshedRequest),
        scheduleId,
        sessionStatus,
        unlockedAt,
        unlockedBy,
      };
    });

    return outcome;
  }

  private async lockScheduleTx(tx: Prisma.TransactionClient, scheduleId: string): Promise<void> {
    if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
      await tx.$queryRaw`SELECT id FROM "training_schedules" WHERE id = ${scheduleId}::uuid FOR UPDATE`;
    }
  }

  private async findOrCreateOpenSessionTx(
    tx: Prisma.TransactionClient,
    scheduleId: string,
    classId: string,
  ) {
    const existing = await tx.attendanceSession.findUnique({ where: { scheduleId } });
    if (existing !== null) {
      return existing;
    }
    try {
      return await tx.attendanceSession.create({
        data: { scheduleId, classId, status: SessionState.OPEN },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await tx.attendanceSession.findUnique({ where: { scheduleId } });
        if (raced !== null) {
          return raced;
        }
      }
      throw error;
    }
  }

  private async loadScopedSchedule(
    caller: AuthenticatedUser,
    scheduleId: string,
  ): Promise<WorkflowSchedule> {
    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      throw new ForbiddenException('Forbidden');
    }
    const schedule = await this.prisma.trainingSchedule.findUnique({
      where: { id: scheduleId },
      include: WORKFLOW_SCHEDULE_INCLUDE,
    });
    if (schedule === null) {
      throw new NotFoundException('Not found');
    }
    assertStaffScheduleAccess(caller, scope, {
      id: schedule.id,
      classId: schedule.classId,
      instructorId: schedule.instructorId,
      class: schedule.class,
    });
    return schedule;
  }

  private serializeScheduleSession(schedule: WorkflowSchedule): Record<string, unknown> {
    const session = schedule.sessions[0] ?? null;
    const pendingUnlock =
      schedule.unlockRequests.find((r) => r.status === ReviewState.PENDING) ?? null;
    return {
      scheduleId: schedule.id,
      classId: schedule.classId,
      className: schedule.class.name,
      clubId: schedule.class.clubId ?? null,
      clubName: schedule.class.club?.name ?? null,
      instructorId: schedule.instructorId,
      instructorName: schedule.instructor.person?.fullName ?? schedule.instructor.email ?? null,
      venueId: schedule.venue.id,
      venueName: schedule.venue.name,
      sessionDate: formatUtcDate(schedule.sessionDate),
      startTime: formatVietnamTime(schedule.startsAt),
      endTime: formatVietnamTime(schedule.endsAt),
      startsAt: schedule.startsAt,
      endsAt: schedule.endsAt,
      scheduleStatus: schedule.status,
      sessionStatus: session?.status ?? SessionState.OPEN,
      closedAt: session?.closedAt ?? null,
      closedBy: session?.closedBy ?? null,
      unlockedAt: session?.unlockedAt ?? null,
      unlockedBy: session?.unlockedBy ?? null,
      unlockRequestId: session?.unlockRequestId ?? null,
      pendingUnlockRequest:
        pendingUnlock === null ? null : this.serializeUnlockRequest(pendingUnlock),
    };
  }

  private serializeChange(change: {
    id: string;
    scheduleId: string;
    studentId: string;
    action: AttendanceChangeKind;
    beforeStatus: AttendanceEntryStatus;
    afterStatus: AttendanceEntryStatus;
    reason: string;
    actorId: string;
    actorName: string;
    unlockRequestId: string | null;
    createdAt: Date;
  }): Record<string, unknown> {
    return {
      id: change.id,
      scheduleId: change.scheduleId,
      studentId: change.studentId,
      action: change.action,
      beforeStatus: change.beforeStatus,
      afterStatus: change.afterStatus,
      reason: change.reason,
      actorId: change.actorId,
      actorName: change.actorName,
      unlockRequestId: change.unlockRequestId,
      createdAt: change.createdAt,
    };
  }

  private serializeUnlockRequest(req: {
    id: string;
    scheduleId: string;
    requestedBy: string;
    reason: string;
    status: ReviewState;
    reviewedBy: string | null;
    reviewedAt: Date | null;
    reviewReason: string | null;
    createdAt: Date;
    requestedByUser?: { id: string; email: string; person: { fullName: string } | null } | null;
    reviewedByUser?: { id: string; email: string; person: { fullName: string } | null } | null;
  }): Record<string, unknown> {
    return {
      id: req.id,
      scheduleId: req.scheduleId,
      requestedBy: req.requestedBy,
      requestedByName: req.requestedByUser?.person?.fullName ?? req.requestedByUser?.email ?? null,
      reason: req.reason,
      status: req.status,
      reviewedBy: req.reviewedBy,
      reviewedByName: req.reviewedByUser?.person?.fullName ?? req.reviewedByUser?.email ?? null,
      reviewedAt: req.reviewedAt,
      reviewReason: req.reviewReason,
      createdAt: req.createdAt,
    };
  }
}
