import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { isUniqueConstraintError } from '../organization/organization.helpers';
import { serializeStudent } from '../students/serialize-student';
import {
  computeMaxOccupancyOverRange,
  deriveEnrollmentStatus,
  isEnrollmentOverlapConstraintError,
} from './enrollment-interval';
import {
  addDaysToYmd,
  formatUtcDate,
  getVietnamTodayDateString,
  parseIsoDateToUtcMidnight,
} from './vietnam-time';
import type {
  BatchTransferEnrollmentsDto,
  CreateEnrollmentDto,
  ListEnrollmentsQueryDto,
  UpdateEnrollmentDto,
} from './dto/enrollments.dto';

const ENROLLMENT_INCLUDE = {
  student: { include: { person: { select: { email: true } } } },
  class: {
    select: {
      id: true,
      name: true,
      status: true,
      clubId: true,
      instructorId: true,
      club: { select: { name: true, wardId: true, ward: { select: { provinceId: true } } } },
    },
  },
} satisfies Prisma.EnrollmentInclude;

type EnrollmentWithDetails = Prisma.EnrollmentGetPayload<{ include: typeof ENROLLMENT_INCLUDE }>;

/**
 * Enrollment management (UC-15.01..UC-15.11): interval-capacity checks,
 * PostgreSQL GiST overlap enforcement, attendance-cutoff protection on leftOn,
 * unused-future cancellation, and atomic per-item batch transfers.
 */
@Injectable()
export class EnrollmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  async create(
    caller: AuthenticatedUser,
    dto: CreateEnrollmentDto,
  ): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD' && scope.level !== 'CLUB') {
      throw new ForbiddenException('Forbidden');
    }

    if (dto.joinedOn !== undefined && dto.joinedAt !== undefined && dto.joinedOn !== dto.joinedAt) {
      throw new BadRequestException('joinedOn and joinedAt must match when both are provided');
    }
    const todayYmd = getVietnamTodayDateString();
    const joinedOnYmd = dto.joinedOn ?? dto.joinedAt ?? todayYmd;
    const joinedOnDate = parseIsoDateToUtcMidnight(joinedOnYmd);

    await this.scope.assertCanAccessClass(caller, dto.classId);
    await this.scope.assertCanAccessStudent(caller, dto.studentId);

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "classes" WHERE id = ${dto.classId}::uuid FOR UPDATE`;
        const cls = await tx.class.findUnique({
          where: { id: dto.classId },
          select: {
            id: true,
            status: true,
            capacity: true,
            clubId: true,
            club: { select: { ward: { select: { provinceId: true } } } },
          },
        });
        if (cls === null) {
          throw new NotFoundException('Not found');
        }
        if (cls.status !== 'ACTIVE') {
          throw new ConflictException('Class is not active');
        }

        const profile = await tx.studentProfile.findFirst({
          where: { id: dto.studentId, deletedAt: null },
          select: { id: true, status: true, provinceId: true, clubId: true },
        });
        if (profile === null) {
          throw new NotFoundException('Not found');
        }
        if (profile.status !== 'ACTIVE') {
          throw new ConflictException('Student profile is not active');
        }

        const classProvinceId = cls.club?.ward.provinceId ?? null;
        if (
          classProvinceId !== null &&
          profile.provinceId !== null &&
          profile.provinceId !== classProvinceId
        ) {
          throw new BadRequestException('Student and class must belong to the same province');
        }

        const closedSession = await tx.attendanceSession.findFirst({
          where: {
            classId: dto.classId,
            status: 'CLOSED',
            schedule: { sessionDate: { gte: joinedOnDate } },
          },
          select: { scheduleId: true },
        });
        if (closedSession !== null) {
          throw new ConflictException(
            'Cannot backdate enrollment into dates that already have closed attendance sessions',
          );
        }

        const overlapping = await tx.enrollment.findFirst({
          where: {
            studentId: dto.studentId,
            classId: dto.classId,
            cancelledAt: null,
            OR: [{ leftAt: null }, { leftAt: { gt: joinedOnDate } }],
          },
          select: { id: true },
        });
        if (overlapping !== null) {
          throw new ConflictException(
            'Student already has an overlapping enrollment in this class',
          );
        }

        const classRows = await tx.enrollment.findMany({
          where: {
            classId: dto.classId,
            cancelledAt: null,
            OR: [{ leftAt: null }, { leftAt: { gt: joinedOnDate } }],
          },
          select: { enrolledAt: true, leftAt: true },
        });
        const peak = computeMaxOccupancyOverRange(
          classRows.map((row) => ({
            joinedOn: formatUtcDate(row.enrolledAt),
            leftOn: row.leftAt === null ? null : formatUtcDate(row.leftAt),
          })),
          joinedOnYmd,
          null,
        );
        if (peak >= cls.capacity) {
          throw new ConflictException('Class is full for the requested enrollment period');
        }

        const enrolledAt = await this.nextAvailableTimestampForDay(
          tx,
          dto.studentId,
          dto.classId,
          joinedOnYmd,
          joinedOnDate,
        );

        const enrollment = await tx.enrollment.create({
          data: {
            studentId: dto.studentId,
            classId: dto.classId,
            enrolledAt,
          },
          include: ENROLLMENT_INCLUDE,
        });

        if (profile.clubId === null && cls.clubId !== null) {
          await tx.studentProfile.update({
            where: { id: profile.id },
            data: { clubId: cls.clubId },
          });
        }

        return enrollment;
      });

      this.audit.record({
        userId: caller.id,
        event: 'enrollment_created',
        success: true,
        detail: `enrollment:${created.id} student:${dto.studentId} class:${dto.classId}`,
      });
      return this.serialize(created, caller.role, todayYmd, scope.level);
    } catch (error) {
      if (isEnrollmentOverlapConstraintError(error) || isUniqueConstraintError(error) !== null) {
        throw new ConflictException('Student already has an overlapping enrollment in this class');
      }
      throw error;
    }
  }

  async getById(caller: AuthenticatedUser, enrollmentId: string): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    const enrollment = await this.prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: ENROLLMENT_INCLUDE,
    });
    if (enrollment === null || enrollment.student.deletedAt !== null) {
      throw new NotFoundException('Not found');
    }
    await this.scope.assertCanAccessClass(caller, enrollment.classId);
    return this.serialize(enrollment, caller.role, getVietnamTodayDateString(), scope.level);
  }

  async list(
    caller: AuthenticatedUser,
    query: ListEnrollmentsQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const scope = await this.scope.resolve(caller);
    const todayYmd = getVietnamTodayDateString();
    const filters: Prisma.EnrollmentWhereInput[] = [{ student: { deletedAt: null } }];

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

    if (query.classId !== undefined) {
      filters.push({ classId: query.classId });
    }
    if (query.studentId !== undefined) {
      filters.push({ studentId: query.studentId });
    }
    if (query.clubId !== undefined) {
      filters.push({ class: { clubId: query.clubId } });
    }
    if (query.wardId !== undefined) {
      filters.push({ class: { club: { wardId: query.wardId } } });
    }
    if (query.status !== undefined) {
      const tomorrowUtc = parseIsoDateToUtcMidnight(addDaysToYmd(todayYmd, 1));
      if (query.status === 'CANCELLED') {
        filters.push({ cancelledAt: { not: null } });
      } else if (query.status === 'UPCOMING') {
        filters.push({ cancelledAt: null, enrolledAt: { gte: tomorrowUtc } });
      } else if (query.status === 'LEFT') {
        filters.push({ cancelledAt: null, leftAt: { lt: tomorrowUtc } });
      } else {
        filters.push({
          cancelledAt: null,
          enrolledAt: { lt: tomorrowUtc },
          OR: [{ leftAt: null }, { leftAt: { gte: tomorrowUtc } }],
        });
      }
    }

    const where: Prisma.EnrollmentWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [enrollments, total] = await this.prisma.$transaction([
      this.prisma.enrollment.findMany({
        where,
        include: ENROLLMENT_INCLUDE,
        orderBy: { enrolledAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.enrollment.count({ where }),
    ]);
    return {
      items: enrollments.map((e) => this.serialize(e, caller.role, todayYmd, scope.level)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async update(
    caller: AuthenticatedUser,
    enrollmentId: string,
    dto: UpdateEnrollmentDto,
  ): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD' && scope.level !== 'CLUB') {
      throw new ForbiddenException('Forbidden');
    }

    const existing = await this.prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      select: { id: true, studentId: true, classId: true, enrolledAt: true, cancelledAt: true },
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    await this.scope.assertCanAccessClass(caller, existing.classId);

    if (existing.cancelledAt !== null) {
      throw new ConflictException('Cancelled enrollment cannot be modified');
    }
    const leftOnDate = parseIsoDateToUtcMidnight(dto.leftOn);
    const joinedOnYmd = formatUtcDate(existing.enrolledAt);
    if (dto.leftOn <= joinedOnYmd) {
      throw new BadRequestException('leftOn must be after joinedOn');
    }

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "classes" WHERE id = ${existing.classId}::uuid FOR UPDATE`;
        const fresh = await tx.enrollment.findUnique({
          where: { id: enrollmentId },
          select: { id: true, cancelledAt: true },
        });
        if (fresh === null) {
          throw new NotFoundException('Not found');
        }
        if (fresh.cancelledAt !== null) {
          throw new ConflictException('Cancelled enrollment cannot be modified');
        }
        const entryAfterCutoff = await tx.attendanceEntry.findFirst({
          where: {
            enrollmentId,
            schedule: { sessionDate: { gte: leftOnDate } },
          },
          select: { scheduleId: true },
        });
        if (entryAfterCutoff !== null) {
          throw new ConflictException(
            'Cannot set leftOn on or before a date with attendance entries',
          );
        }
        return tx.enrollment.update({
          where: { id: enrollmentId },
          data: { leftAt: leftOnDate },
          include: ENROLLMENT_INCLUDE,
        });
      });
      this.audit.record({
        userId: caller.id,
        event: 'enrollment_updated',
        success: true,
        detail: `enrollment:${enrollmentId} leftOn:${dto.leftOn}`,
      });
      return this.serialize(updated, caller.role, getVietnamTodayDateString(), scope.level);
    } catch (error) {
      if (isEnrollmentOverlapConstraintError(error)) {
        throw new ConflictException('Updated enrollment period overlaps another enrollment');
      }
      throw error;
    }
  }

  async cancel(
    caller: AuthenticatedUser,
    enrollmentId: string,
    reason: string,
  ): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    const trimmedReason = reason.trim();
    if (trimmedReason === '') {
      throw new BadRequestException('Cancellation reason is required');
    }

    const existing = await this.prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      select: {
        id: true,
        studentId: true,
        classId: true,
        enrolledAt: true,
        leftAt: true,
        cancelledAt: true,
      },
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    await this.scope.assertCanAccessClass(caller, existing.classId);

    if (existing.cancelledAt !== null) {
      throw new ConflictException('Enrollment is already cancelled');
    }

    const todayYmd = getVietnamTodayDateString();
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "classes" WHERE id = ${existing.classId}::uuid FOR UPDATE`;
      const fresh = await tx.enrollment.findUnique({
        where: { id: enrollmentId },
        select: { id: true, enrolledAt: true, cancelledAt: true },
      });
      if (fresh === null) {
        throw new NotFoundException('Not found');
      }
      if (fresh.cancelledAt !== null) {
        throw new ConflictException('Enrollment is already cancelled');
      }
      if (formatUtcDate(fresh.enrolledAt) <= todayYmd) {
        throw new ConflictException(
          'Only future enrollments that have not started can be cancelled',
        );
      }
      const entryCount = await tx.attendanceEntry.count({
        where: { enrollmentId },
      });
      if (entryCount > 0) {
        throw new ConflictException(
          'Cannot cancel an enrollment that already has attendance entries',
        );
      }
      return tx.enrollment.update({
        where: { id: enrollmentId },
        data: {
          cancelledAt: new Date(),
          cancelledBy: caller.id,
          cancellationReason: trimmedReason,
        },
        include: ENROLLMENT_INCLUDE,
      });
    });
    this.audit.record({
      userId: caller.id,
      event: 'enrollment_cancelled',
      success: true,
      detail: `enrollment:${enrollmentId}`,
    });
    return this.serialize(updated, caller.role, todayYmd, scope.level);
  }

  async batchTransfer(
    caller: AuthenticatedUser,
    dto: BatchTransferEnrollmentsDto,
  ): Promise<{
    updated: number;
    skipped: number;
    failedIds: string[];
    errors: Record<string, string>;
  }> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD' && scope.level !== 'CLUB') {
      throw new ForbiddenException('Forbidden');
    }

    const effectiveDateUtc = parseIsoDateToUtcMidnight(dto.effectiveDate);
    await this.scope.assertCanAccessClass(caller, dto.targetClassId);
    const targetClass = await this.prisma.class.findUnique({
      where: { id: dto.targetClassId },
      select: {
        id: true,
        status: true,
        capacity: true,
        clubId: true,
        club: { select: { ward: { select: { provinceId: true } } } },
      },
    });
    if (targetClass === null) {
      throw new NotFoundException('Not found');
    }
    if (targetClass.status !== 'ACTIVE') {
      throw new ConflictException('Target class is not active');
    }

    const sortedIds = [...new Set(dto.ids)].sort();
    let updated = 0;
    let skipped = 0;
    const failedIds: string[] = [];
    const errors: Record<string, string> = {};

    for (const enrollmentId of sortedIds) {
      try {
        const outcome = await this.transferOneEnrollment(
          caller,
          enrollmentId,
          targetClass,
          dto.effectiveDate,
          effectiveDateUtc,
        );
        if (outcome === 'skipped') {
          skipped += 1;
        } else {
          updated += 1;
        }
      } catch (error) {
        failedIds.push(enrollmentId);
        errors[enrollmentId] = this.describeTransferError(error);
      }
    }

    this.audit.record({
      userId: caller.id,
      event: 'enrollment_batch_transferred',
      success: true,
      detail: `targetClass:${dto.targetClassId} updated:${updated} skipped:${skipped} failed:${failedIds.length}`,
    });

    return { updated, skipped, failedIds, errors };
  }

  private async transferOneEnrollment(
    caller: AuthenticatedUser,
    enrollmentId: string,
    targetClass: {
      id: string;
      status: string;
      capacity: number;
      clubId: string | null;
      club: { ward: { provinceId: string } } | null;
    },
    effectiveDateYmd: string,
    effectiveDateUtc: Date,
  ): Promise<'updated' | 'skipped'> {
    const existing = await this.prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      select: {
        id: true,
        studentId: true,
        classId: true,
        enrolledAt: true,
        leftAt: true,
        cancelledAt: true,
        student: {
          select: { id: true, status: true, deletedAt: true, provinceId: true, clubId: true },
        },
      },
    });
    if (existing === null) {
      throw new NotFoundException('Enrollment not found');
    }
    await this.scope.assertCanAccessClass(caller, existing.classId);

    if (existing.cancelledAt !== null) {
      throw new ConflictException('Cancelled enrollment cannot be transferred');
    }
    if (existing.classId === targetClass.id) {
      return 'skipped';
    }

    if (existing.leftAt !== null) {
      if (formatUtcDate(existing.leftAt) === effectiveDateYmd) {
        const nextDay = parseIsoDateToUtcMidnight(addDaysToYmd(effectiveDateYmd, 1));
        const alreadyTransferred = await this.prisma.enrollment.findFirst({
          where: {
            studentId: existing.studentId,
            classId: targetClass.id,
            cancelledAt: null,
            enrolledAt: { gte: effectiveDateUtc, lt: nextDay },
          },
          select: { id: true },
        });
        if (alreadyTransferred !== null) {
          return 'skipped';
        }
      }
      throw new ConflictException('Enrollment is already closed');
    }

    if (existing.student.deletedAt !== null || existing.student.status !== 'ACTIVE') {
      throw new ConflictException('Student profile is not active');
    }
    if (effectiveDateYmd <= formatUtcDate(existing.enrolledAt)) {
      throw new BadRequestException('effectiveDate must be after enrollment joinedOn');
    }
    const targetProvinceId = targetClass.club?.ward.provinceId ?? null;
    if (
      targetProvinceId !== null &&
      existing.student.provinceId !== null &&
      existing.student.provinceId !== targetProvinceId
    ) {
      throw new BadRequestException('Student and target class must belong to the same province');
    }

    await this.prisma.$transaction(async (tx) => {
      const lockOrder = [existing.classId, targetClass.id].sort();
      for (const lockId of lockOrder) {
        await tx.$queryRaw`SELECT id FROM "classes" WHERE id = ${lockId}::uuid FOR UPDATE`;
      }

      const freshOld = await tx.enrollment.findUnique({
        where: { id: enrollmentId },
        select: { id: true, leftAt: true, cancelledAt: true },
      });
      if (freshOld === null || freshOld.cancelledAt !== null || freshOld.leftAt !== null) {
        throw new ConflictException('Enrollment state changed concurrently');
      }

      const [entryAfter, closedTargetSession] = await Promise.all([
        tx.attendanceEntry.findFirst({
          where: { enrollmentId, schedule: { sessionDate: { gte: effectiveDateUtc } } },
          select: { scheduleId: true },
        }),
        tx.attendanceSession.findFirst({
          where: {
            classId: targetClass.id,
            status: 'CLOSED',
            schedule: { sessionDate: { gte: effectiveDateUtc } },
          },
          select: { scheduleId: true },
        }),
      ]);
      if (entryAfter !== null) {
        throw new ConflictException(
          'Source enrollment has attendance entries on or after effectiveDate',
        );
      }
      if (closedTargetSession !== null) {
        throw new ConflictException(
          'Target class has closed attendance sessions on or after effectiveDate',
        );
      }

      const targetOverlap = await tx.enrollment.findFirst({
        where: {
          studentId: existing.studentId,
          classId: targetClass.id,
          cancelledAt: null,
          OR: [{ leftAt: null }, { leftAt: { gt: effectiveDateUtc } }],
        },
        select: { id: true },
      });
      if (targetOverlap !== null) {
        throw new ConflictException(
          'Student already has an overlapping enrollment in the target class',
        );
      }

      const targetRows = await tx.enrollment.findMany({
        where: {
          classId: targetClass.id,
          cancelledAt: null,
          OR: [{ leftAt: null }, { leftAt: { gt: effectiveDateUtc } }],
        },
        select: { enrolledAt: true, leftAt: true },
      });
      const peak = computeMaxOccupancyOverRange(
        targetRows.map((row) => ({
          joinedOn: formatUtcDate(row.enrolledAt),
          leftOn: row.leftAt === null ? null : formatUtcDate(row.leftAt),
        })),
        effectiveDateYmd,
        null,
      );
      if (peak >= targetClass.capacity) {
        throw new ConflictException('Target class is full for the transfer period');
      }

      const enrolledAt = await this.nextAvailableTimestampForDay(
        tx,
        existing.studentId,
        targetClass.id,
        effectiveDateYmd,
        effectiveDateUtc,
      );

      await tx.enrollment.update({
        where: { id: enrollmentId },
        data: { leftAt: effectiveDateUtc },
      });
      await tx.enrollment.create({
        data: {
          studentId: existing.studentId,
          classId: targetClass.id,
          enrolledAt,
        },
      });
      if (targetClass.clubId !== null) {
        await tx.studentProfile.update({
          where: { id: existing.studentId },
          data: { clubId: targetClass.clubId },
        });
      }
    });

    return 'updated';
  }

  private async nextAvailableTimestampForDay(
    tx: Prisma.TransactionClient,
    studentId: string,
    classId: string,
    ymd: string,
    dayStartUtc: Date,
  ): Promise<Date> {
    const dayEndUtc = parseIsoDateToUtcMidnight(addDaysToYmd(ymd, 1));
    const sameDayRows = await tx.enrollment.findMany({
      where: {
        studentId,
        classId,
        enrolledAt: { gte: dayStartUtc, lt: dayEndUtc },
      },
      select: { enrolledAt: true },
    });
    const usedMs = new Set(sameDayRows.map((r) => r.enrolledAt.getTime()));
    let candidate = dayStartUtc.getTime();
    while (usedMs.has(candidate)) {
      candidate += 1;
    }
    return new Date(candidate);
  }

  private describeTransferError(error: unknown): string {
    if (error instanceof NotFoundException) {
      return 'Enrollment not found';
    }
    if (isEnrollmentOverlapConstraintError(error) || isUniqueConstraintError(error) !== null) {
      return 'Student already has an overlapping enrollment in the target class';
    }
    if (error instanceof HttpException) {
      return error.message;
    }
    return 'Failed to transfer enrollment';
  }

  private serialize(
    enrollment: EnrollmentWithDetails,
    callerRole: string,
    todayYmd: string,
    callerScopeLevel?: string,
  ): Record<string, unknown> {
    return {
      id: enrollment.id,
      studentId: enrollment.studentId,
      student: serializeStudent(enrollment.student, callerRole, callerScopeLevel),
      classId: enrollment.classId,
      className: enrollment.class.name,
      classStatus: enrollment.class.status,
      clubId: enrollment.class.clubId ?? null,
      clubName: enrollment.class.club?.name ?? null,
      joinedOn: formatUtcDate(enrollment.enrolledAt),
      leftOn: enrollment.leftAt === null ? null : formatUtcDate(enrollment.leftAt),
      enrolledAt: enrollment.enrolledAt,
      leftAt: enrollment.leftAt,
      status: deriveEnrollmentStatus(enrollment, todayYmd),
      cancelledAt: enrollment.cancelledAt,
      cancelledBy: enrollment.cancelledBy,
      cancellationReason: enrollment.cancellationReason,
    };
  }
}
