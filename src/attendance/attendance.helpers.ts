import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { CallerScope } from '../auth/scope/scope.service';
import { addDaysToYmd, formatUtcDate, parseIsoDateToUtcMidnight } from '../classes/vietnam-time';
import type { PrismaService } from '../prisma/prisma.service';

export interface ScopedScheduleTarget {
  id: string;
  classId: string;
  instructorId: string;
  class: {
    id: string;
    instructorId: string;
    clubId: string | null;
    club: { wardId: string; ward: { provinceId: string } } | null;
  };
}

/** [start, end) month window in UTC — sessionDate is a DATE bucket. */
export function monthRangeUtc(month: string): { start: Date; end: Date } {
  const [year, monthIndex] = month.split('-').map(Number) as [number, number];
  return {
    start: new Date(Date.UTC(year, monthIndex - 1, 1)),
    end: new Date(Date.UTC(year, monthIndex, 1)),
  };
}

/**
 * Checks whether an enrollment covers `sessionDateYmd` under the half-open
 * `[joinedOn, leftOn)` interval semantics (matching `enrollments_period_overlap_excl`).
 */
export function isEnrollmentCoveringDate(
  enrollment: { enrolledAt: Date; leftAt: Date | null; cancelledAt: Date | null },
  sessionDateYmd: string,
): boolean {
  if (enrollment.cancelledAt !== null) {
    return false;
  }
  const joinedOn = formatUtcDate(enrollment.enrolledAt);
  if (joinedOn > sessionDateYmd) {
    return false;
  }
  if (enrollment.leftAt === null) {
    return true;
  }
  const leftOn = formatUtcDate(enrollment.leftAt);
  if (leftOn <= joinedOn) {
    return false;
  }
  return leftOn > sessionDateYmd;
}

/** Prisma where clause filtering candidate enrollments covering `sessionDateYmd`. */
export function buildEnrollmentOnDateWhere(
  classId: string,
  sessionDateYmd: string,
): Prisma.EnrollmentWhereInput {
  const nextDayUtc = parseIsoDateToUtcMidnight(addDaysToYmd(sessionDateYmd, 1));
  return {
    classId,
    cancelledAt: null,
    enrolledAt: { lt: nextDayUtc },
    OR: [{ leftAt: null }, { leftAt: { gte: nextDayUtc } }],
  };
}

/**
 * Builds a Prisma filter on `TrainingSchedule` matching the caller's scope.
 * Returns `null` when the caller's scope guarantees an empty result set.
 */
export function buildScheduleScopeWhere(
  callerId: string,
  scope: CallerScope,
): Prisma.TrainingScheduleWhereInput | null {
  if (scope.level === 'PROVINCE') {
    if (scope.provinceId === null) {
      return {};
    }
    return {
      class: {
        OR: [{ clubId: null }, { club: { ward: { provinceId: scope.provinceId } } }],
      },
    };
  }
  if (scope.level === 'WARD') {
    if (scope.wardIds.length === 0) {
      return null;
    }
    return {
      class: {
        club: {
          wardId: { in: scope.wardIds },
          ...(scope.provinceId !== null ? { ward: { provinceId: scope.provinceId } } : {}),
        },
      },
    };
  }
  if (scope.level === 'CLUB') {
    if (scope.clubId === null) {
      return null;
    }
    return { class: { clubId: scope.clubId } };
  }
  if (scope.level === 'ASSIGNED') {
    return {
      OR: [{ instructorId: callerId }, { class: { instructorId: callerId } }],
    };
  }
  return null;
}

/** Uniform 404 when a schedule lies outside caller's scope (never 403). */
export function assertStaffScheduleAccess(
  caller: AuthenticatedUser,
  scope: CallerScope,
  schedule: ScopedScheduleTarget,
): void {
  if (scope.level === 'SELF') {
    throw new ForbiddenException('Forbidden');
  }
  if (scope.level === 'PROVINCE') {
    if (
      scope.provinceId !== null &&
      schedule.class.club !== null &&
      schedule.class.club.ward.provinceId !== scope.provinceId
    ) {
      throw new NotFoundException('Not found');
    }
    return;
  }
  if (scope.level === 'WARD') {
    if (
      schedule.class.club === null ||
      (scope.provinceId !== null && schedule.class.club.ward.provinceId !== scope.provinceId) ||
      !scope.wardIds.includes(schedule.class.club.wardId)
    ) {
      throw new NotFoundException('Not found');
    }
    return;
  }
  if (scope.level === 'CLUB') {
    if (scope.clubId === null || schedule.class.clubId !== scope.clubId) {
      throw new NotFoundException('Not found');
    }
    return;
  }
  if (schedule.instructorId !== caller.id && schedule.class.instructorId !== caller.id) {
    throw new NotFoundException('Not found');
  }
}

export async function resolveActorDisplayName(
  prisma: Pick<PrismaService, 'user'> | Prisma.TransactionClient,
  userId: string,
): Promise<string> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, person: { select: { fullName: true } } },
  });
  return user?.person?.fullName ?? user?.email ?? 'System';
}

export function isExclusionConstraintError(error: unknown, constraintName: string): boolean {
  if (!(error instanceof Prisma.PrismaClientUnknownRequestError)) {
    return false;
  }
  return error.message.includes(constraintName) || error.message.includes('23P01');
}
