import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ClassStatus,
  LeaveRequestStatus,
  Prisma,
  ScheduleState,
  SessionState,
} from '@prisma/client';
import {
  assertStaffScheduleAccess,
  buildEnrollmentOnDateWhere,
  isEnrollmentCoveringDate,
  isExclusionConstraintError,
  monthRangeUtc,
  resolveActorDisplayName,
} from '../attendance/attendance.helpers';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService } from '../auth/scope/scope.service';
import { formatUtcDate, formatVietnamTime } from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import type {
  ApproveLeaveRequestDto,
  CreateLeaveRequestDto,
  ListLeaveRequestsQueryDto,
  RejectLeaveRequestDto,
  UpdateLeaveRequestDto,
} from './dto/leaves.dto';

const REQUEST_INCLUDE = {
  student: { select: { id: true, studentCode: true, fullName: true, userId: true } },
  class: {
    select: {
      id: true,
      name: true,
      instructorId: true,
      clubId: true,
      club: {
        select: { id: true, name: true, wardId: true, ward: { select: { provinceId: true } } },
      },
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
      sessions: { select: { status: true }, take: 1 },
    },
  },
} satisfies Prisma.LeaveRequestInclude;

type LeaveWithDetails = Prisma.LeaveRequestGetPayload<{ include: typeof REQUEST_INCLUDE }>;

/**
 * Absence requests ("xin nghỉ", UC-18.01..UC-18.12):
 * linked directly to `training_schedules.id` (`scheduleId`), enforcing active
 * enrollment on `sessionDate`, non-closed attendance session, 1 PENDING/APPROVED
 * per `(studentId, scheduleId)`, and optimistic locking via `expectedVersion`.
 */
@Injectable()
export class LeavesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ownership: StudentOwnershipService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListLeaveRequestsQueryDto,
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
    const filters: Prisma.LeaveRequestWhereInput[] = [];

    if (scope.level === 'PROVINCE') {
      if (scope.provinceId !== null) {
        filters.push({
          class: {
            OR: [{ clubId: null }, { club: { ward: { provinceId: scope.provinceId } } }],
          },
        });
      }
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({
        class: {
          club: {
            wardId: { in: scope.wardIds },
            ...(scope.provinceId !== null ? { ward: { provinceId: scope.provinceId } } : {}),
          },
        },
      });
    } else if (scope.level === 'CLUB') {
      if (scope.clubId === null) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({ class: { clubId: scope.clubId } });
    } else if (scope.level === 'ASSIGNED') {
      filters.push({ class: { instructorId: caller.id } });
    } else {
      if (scope.studentIds.length === 0) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({ studentId: { in: scope.studentIds } });
    }

    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.classId !== undefined) {
      filters.push({ classId: query.classId });
    }
    if (query.studentId !== undefined) {
      filters.push({ studentId: query.studentId });
    }
    if (query.scheduleId !== undefined) {
      filters.push({ scheduleId: query.scheduleId });
    }
    if (query.month !== undefined) {
      const { start, end } = monthRangeUtc(query.month);
      filters.push({ sessionDate: { gte: start, lt: end } });
    }
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { reason: { contains: term, mode: 'insensitive' } },
          { student: { fullName: { contains: term, mode: 'insensitive' } } },
          { student: { studentCode: { contains: term, mode: 'insensitive' } } },
          { class: { name: { contains: term, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.LeaveRequestWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [total, items] = await this.prisma.$transaction([
      this.prisma.leaveRequest.count({ where }),
      this.prisma.leaveRequest.findMany({
        where,
        include: REQUEST_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);

    return {
      items: items.map((item) => this.serialize(item)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getById(caller: AuthenticatedUser, id: string): Promise<Record<string, unknown>> {
    const request = await this.loadAccessibleRequest(caller, id);
    return this.serialize(request);
  }

  async create(
    caller: AuthenticatedUser,
    dto: CreateLeaveRequestDto,
  ): Promise<Record<string, unknown>> {
    const trimmedReason = dto.reason.trim();
    if (trimmedReason === '') {
      throw new BadRequestException('Reason is required');
    }

    await this.ownership.assertCanAccess(caller, dto.studentId);
    const scope = await this.scope.resolve(caller);

    const schedule = await this.loadAndValidateTargetSchedule(
      caller,
      scope,
      dto.scheduleId,
      dto.classId,
      dto.studentId,
    );

    const existing = await this.prisma.leaveRequest.findFirst({
      where: {
        studentId: dto.studentId,
        scheduleId: dto.scheduleId,
        status: { in: [LeaveRequestStatus.PENDING, LeaveRequestStatus.APPROVED] },
      },
      select: { id: true },
    });
    if (existing !== null) {
      throw new ConflictException('A leave request for this schedule already exists');
    }

    try {
      const request = await this.prisma.leaveRequest.create({
        data: {
          studentId: dto.studentId,
          classId: dto.classId,
          scheduleId: dto.scheduleId,
          requestedByUserId: caller.id,
          sessionDate: schedule.sessionDate,
          reason: trimmedReason,
          version: 1,
        },
        include: REQUEST_INCLUDE,
      });
      this.audit.record({
        userId: caller.id,
        event: 'leave_request_created',
        success: true,
        detail: `request:${request.id} student:${dto.studentId} schedule:${dto.scheduleId}`,
      });
      return this.serialize(request);
    } catch (error) {
      if (
        isExclusionConstraintError(error, 'leave_requests_one_valid_schedule_excl') ||
        (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
      ) {
        throw new ConflictException('A leave request for this schedule already exists');
      }
      throw error;
    }
  }

  async update(
    caller: AuthenticatedUser,
    id: string,
    dto: UpdateLeaveRequestDto,
  ): Promise<Record<string, unknown>> {
    if (dto.scheduleId === undefined && dto.reason === undefined) {
      throw new BadRequestException('Nothing to update');
    }

    const request = await this.loadAccessibleRequest(caller, id);
    if (request.status !== LeaveRequestStatus.PENDING) {
      throw new ConflictException('Only PENDING leave requests can be updated');
    }

    const scope = await this.scope.resolve(caller);
    const targetScheduleId = dto.scheduleId ?? request.scheduleId;
    if (targetScheduleId === null) {
      throw new BadRequestException('scheduleId is required');
    }

    const schedule = await this.loadAndValidateTargetSchedule(
      caller,
      scope,
      targetScheduleId,
      request.classId,
      request.studentId,
    );

    if (dto.scheduleId !== undefined && dto.scheduleId !== request.scheduleId) {
      const duplicate = await this.prisma.leaveRequest.findFirst({
        where: {
          id: { not: id },
          studentId: request.studentId,
          scheduleId: targetScheduleId,
          status: { in: [LeaveRequestStatus.PENDING, LeaveRequestStatus.APPROVED] },
        },
        select: { id: true },
      });
      if (duplicate !== null) {
        throw new ConflictException('A leave request for this schedule already exists');
      }
    }

    const nextReason = dto.reason !== undefined ? dto.reason.trim() : request.reason;
    if (nextReason === '') {
      throw new BadRequestException('Reason cannot be empty');
    }

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const res = await tx.leaveRequest.updateMany({
          where: { id, status: LeaveRequestStatus.PENDING },
          data: {
            scheduleId: targetScheduleId,
            sessionDate: schedule.sessionDate,
            reason: nextReason,
            version: { increment: 1 },
          },
        });
        if (res.count !== 1) {
          throw new ConflictException('Leave request is no longer PENDING');
        }
        return tx.leaveRequest.findUniqueOrThrow({
          where: { id },
          include: REQUEST_INCLUDE,
        });
      });
      this.audit.record({
        userId: caller.id,
        event: 'leave_request_updated',
        success: true,
        detail: `request:${id} schedule:${targetScheduleId}`,
      });
      return this.serialize(updated);
    } catch (error) {
      if (isExclusionConstraintError(error, 'leave_requests_one_valid_schedule_excl')) {
        throw new ConflictException('A leave request for this schedule already exists');
      }
      throw error;
    }
  }

  async approve(
    caller: AuthenticatedUser,
    id: string,
    dto: ApproveLeaveRequestDto,
  ): Promise<Record<string, unknown>> {
    const note = dto.note ?? dto.reason;
    return this.decide(caller, id, LeaveRequestStatus.APPROVED, dto.expectedVersion, note ?? null);
  }

  async reject(
    caller: AuthenticatedUser,
    id: string,
    dto: RejectLeaveRequestDto,
  ): Promise<Record<string, unknown>> {
    const reason = dto.reason.trim();
    if (reason === '') {
      throw new BadRequestException('Reason is required when rejecting a leave request');
    }
    return this.decide(caller, id, LeaveRequestStatus.REJECTED, dto.expectedVersion, reason);
  }

  async cancel(caller: AuthenticatedUser, id: string): Promise<Record<string, unknown>> {
    const request = await this.loadAccessibleRequest(caller, id);
    if (request.status !== LeaveRequestStatus.PENDING) {
      throw new ConflictException('Only pending requests can be cancelled');
    }
    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      const isOwner =
        request.requestedByUserId === caller.id ||
        request.student.userId === caller.id ||
        scope.studentIds.includes(request.studentId);
      if (!isOwner) {
        throw new NotFoundException('Not found');
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const res = await tx.leaveRequest.updateMany({
        where: { id, status: LeaveRequestStatus.PENDING },
        data: { status: LeaveRequestStatus.CANCELLED, version: { increment: 1 } },
      });
      if (res.count !== 1) {
        throw new ConflictException('Only pending requests can be cancelled');
      }
      return tx.leaveRequest.findUniqueOrThrow({
        where: { id },
        include: REQUEST_INCLUDE,
      });
    });
    this.audit.record({
      userId: caller.id,
      event: 'leave_request_cancelled',
      success: true,
      detail: `request:${id}`,
    });
    return this.serialize(updated);
  }

  async delete(caller: AuthenticatedUser, id: string): Promise<{ id: string; deleted: boolean }> {
    const existing = await this.loadAccessibleRequest(caller, id);
    if (existing.status !== LeaveRequestStatus.PENDING) {
      throw new ConflictException('Only pending requests can be deleted');
    }
    if (existing.schedule?.sessions[0]?.status === SessionState.CLOSED) {
      throw new ConflictException(
        'Cannot delete a leave request whose attendance session is already CLOSED',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const delRepo = tx.leaveRequest as unknown as {
        deleteMany?: (args: Prisma.LeaveRequestDeleteManyArgs) => Promise<{ count: number }>;
      };
      if (typeof delRepo?.deleteMany === 'function') {
        const res = await delRepo.deleteMany({
          where: { id, status: LeaveRequestStatus.PENDING },
        });
        if (res.count !== 1) {
          throw new ConflictException('Only pending requests can be deleted');
        }
      } else {
        await tx.leaveRequest.delete({ where: { id } });
      }
    });
    this.audit.record({
      userId: caller.id,
      event: 'leave_request_deleted',
      success: true,
      detail: `request:${id}`,
    });
    return { id, deleted: true };
  }

  private async decide(
    caller: AuthenticatedUser,
    id: string,
    targetStatus: 'APPROVED' | 'REJECTED',
    expectedVersion: number,
    reviewNote: string | null,
  ): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      throw new ForbiddenException('Forbidden');
    }

    const request = await this.loadAccessibleRequest(caller, id);
    if (request.status !== LeaveRequestStatus.PENDING) {
      throw new ConflictException('Only pending requests can be reviewed');
    }
    if (request.version !== expectedVersion) {
      throw new ConflictException('Leave request version mismatch; please reload');
    }

    if (request.schedule !== null) {
      if (request.schedule.status !== ScheduleState.SCHEDULED) {
        throw new ConflictException('Training schedule is no longer SCHEDULED');
      }
      if (request.schedule.sessions[0]?.status === SessionState.CLOSED) {
        throw new ConflictException('Attendance session is already CLOSED');
      }
      const sessionDateYmd = formatUtcDate(request.schedule.sessionDate);
      await this.assertStudentEnrolledOnDate(request.studentId, request.classId, sessionDateYmd);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM "leave_requests" WHERE id = ${id}::uuid FOR UPDATE`;
      }
      if (targetStatus === LeaveRequestStatus.APPROVED && request.scheduleId !== null) {
        const schedRepo = (tx as { trainingSchedule?: { findUnique?: unknown } }).trainingSchedule;
        if (typeof schedRepo?.findUnique === 'function') {
          const freshSched = await tx.trainingSchedule.findUnique({
            where: { id: request.scheduleId },
            select: { status: true, sessions: { select: { status: true }, take: 1 } },
          });
          if (
            freshSched !== null &&
            (freshSched.status !== ScheduleState.SCHEDULED ||
              freshSched.sessions[0]?.status === SessionState.CLOSED)
          ) {
            throw new ConflictException('Training schedule is no longer eligible for approval');
          }
        }
      }
      const actorName = await resolveActorDisplayName(tx, caller.id);
      const result = await tx.leaveRequest.updateMany({
        where: {
          id,
          status: LeaveRequestStatus.PENDING,
          version: expectedVersion,
        },
        data: {
          status: targetStatus,
          version: { increment: 1 },
          reviewedByUserId: caller.id,
          reviewedName: actorName,
          reviewedRole: caller.role,
          reviewedAt: new Date(),
          reviewNote: reviewNote !== null && reviewNote.trim() !== '' ? reviewNote.trim() : null,
        },
      });
      if (result.count === 0) {
        throw new ConflictException('Leave request was modified concurrently; please reload');
      }
      return tx.leaveRequest.findUniqueOrThrow({
        where: { id },
        include: REQUEST_INCLUDE,
      });
    });

    this.audit.record({
      userId: caller.id,
      event: 'leave_request_reviewed',
      success: true,
      detail: `request:${id} status:${targetStatus}`,
    });
    return this.serialize(updated);
  }

  private async loadAccessibleRequest(
    caller: AuthenticatedUser,
    id: string,
  ): Promise<LeaveWithDetails> {
    const request = await this.prisma.leaveRequest.findUnique({
      where: { id },
      include: REQUEST_INCLUDE,
    });
    if (request === null) {
      throw new NotFoundException('Not found');
    }

    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      if (!scope.studentIds.includes(request.studentId)) {
        throw new NotFoundException('Not found');
      }
      return request;
    }

    if (scope.level === 'ASSIGNED') {
      if (
        request.class.instructorId !== caller.id &&
        request.schedule?.instructorId !== caller.id
      ) {
        throw new NotFoundException('Not found');
      }
      return request;
    }

    await this.scope.assertCanAccessClass(caller, request.classId);
    return request;
  }

  private async loadAndValidateTargetSchedule(
    caller: AuthenticatedUser,
    scope: Awaited<ReturnType<ScopeService['resolve']>>,
    scheduleId: string,
    classId: string,
    studentId: string,
  ) {
    const schedule = await this.prisma.trainingSchedule.findUnique({
      where: { id: scheduleId },
      include: {
        class: {
          select: {
            id: true,
            status: true,
            instructorId: true,
            clubId: true,
            club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
          },
        },
        sessions: { select: { status: true }, take: 1 },
      },
    });
    if (schedule === null) {
      throw new NotFoundException('Not found');
    }
    if (schedule.classId !== classId) {
      throw new BadRequestException('scheduleId does not belong to the specified classId');
    }
    if (scope.level !== 'SELF') {
      assertStaffScheduleAccess(caller, scope, {
        id: schedule.id,
        classId: schedule.classId,
        instructorId: schedule.instructorId,
        class: schedule.class,
      });
    }
    if (schedule.class.status !== ClassStatus.ACTIVE) {
      throw new ConflictException('Class is not active');
    }
    if (schedule.status !== ScheduleState.SCHEDULED) {
      throw new ConflictException('Leave requests require a SCHEDULED training schedule');
    }
    if (schedule.sessions[0]?.status === SessionState.CLOSED) {
      throw new ConflictException('Cannot submit or modify leave for a CLOSED attendance session');
    }

    const sessionDateYmd = formatUtcDate(schedule.sessionDate);
    await this.assertStudentEnrolledOnDate(studentId, classId, sessionDateYmd);
    return schedule;
  }

  private async assertStudentEnrolledOnDate(
    studentId: string,
    classId: string,
    sessionDateYmd: string,
  ): Promise<void> {
    const candidates = await this.prisma.enrollment.findMany({
      where: {
        ...buildEnrollmentOnDateWhere(classId, sessionDateYmd),
        studentId,
      },
      select: { enrolledAt: true, leftAt: true, cancelledAt: true },
    });
    const enrolled = candidates.some((e) => isEnrollmentCoveringDate(e, sessionDateYmd));
    if (!enrolled) {
      throw new ConflictException('The student is not enrolled in this class on the session date');
    }
  }

  private serialize(request: LeaveWithDetails): Record<string, unknown> {
    return {
      id: request.id,
      studentId: request.studentId,
      studentCode: request.student.studentCode ?? null,
      studentName: request.student.fullName,
      classId: request.classId,
      className: request.class.name,
      scheduleId: request.scheduleId,
      sessionDate: formatUtcDate(request.sessionDate),
      startTime: request.schedule ? formatVietnamTime(request.schedule.startsAt) : null,
      endTime: request.schedule ? formatVietnamTime(request.schedule.endsAt) : null,
      reason: request.reason,
      status: request.status,
      version: request.version,
      reviewedByUserId: request.reviewedByUserId,
      reviewedName: request.reviewedName,
      reviewedRole: request.reviewedRole,
      reviewNote: request.reviewNote,
      reviewedAt: request.reviewedAt,
      createdAt: request.createdAt,
      updatedAt: request.updatedAt,
    };
  }
}
