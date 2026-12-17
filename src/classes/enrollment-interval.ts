import { Prisma } from '@prisma/client';
import { formatUtcDate } from './vietnam-time';

export interface EnrollmentInterval {
  joinedOn: string;
  leftOn: string | null;
}

export type DerivedEnrollmentStatus = 'UPCOMING' | 'ACTIVE' | 'LEFT' | 'CANCELLED';

export type ScheduleOverlapKind = 'class' | 'instructor' | 'venue';

/**
 * Detects PostgreSQL 23P01 exclusion-constraint violations on enrollments
 * (`enrollments_period_overlap_excl`), which Prisma surfaces as
 * `PrismaClientUnknownRequestError`.
 */
export function isEnrollmentOverlapConstraintError(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientUnknownRequestError)) {
    return false;
  }
  return (
    error.message.includes('enrollments_period_overlap_excl') || error.message.includes('23P01')
  );
}

/**
 * Maps PostgreSQL 23P01 exclusion-constraint errors on `training_schedules`
 * to the conflicting resource dimension.
 */
export function getScheduleOverlapConstraintKind(error: unknown): ScheduleOverlapKind | null {
  if (!(error instanceof Prisma.PrismaClientUnknownRequestError)) {
    return null;
  }
  if (error.message.includes('training_schedules_class_overlap_excl')) {
    return 'class';
  }
  if (error.message.includes('training_schedules_instructor_overlap_excl')) {
    return 'instructor';
  }
  if (error.message.includes('training_schedules_venue_overlap_excl')) {
    return 'venue';
  }
  if (error.message.includes('23P01')) {
    return 'class';
  }
  return null;
}

/**
 * Computes the peak number of concurrent enrollments on any calendar day within
 * the half-open query window `[rangeStart, rangeEnd)` using an exact sweep line.
 * Empty intervals (`leftOn <= joinedOn`) and intervals disjoint from the window
 * do not contribute. Leave events (`-1`) are processed before join events (`+1`)
 * on the same day because intervals are half-open `[joinedOn, leftOn)`.
 */
export function computeMaxOccupancyOverRange(
  enrollments: readonly EnrollmentInterval[],
  rangeStart: string,
  rangeEnd: string | null,
): number {
  let baseline = 0;
  const events: Array<{ date: string; delta: number }> = [];

  for (const item of enrollments) {
    if (item.leftOn !== null && item.leftOn <= item.joinedOn) {
      continue;
    }
    if (item.leftOn !== null && item.leftOn <= rangeStart) {
      continue;
    }
    if (rangeEnd !== null && item.joinedOn >= rangeEnd) {
      continue;
    }

    if (item.joinedOn <= rangeStart) {
      baseline += 1;
    } else {
      events.push({ date: item.joinedOn, delta: 1 });
    }

    if (item.leftOn !== null && (rangeEnd === null || item.leftOn < rangeEnd)) {
      events.push({ date: item.leftOn, delta: -1 });
    }
  }

  events.sort((a, b) => {
    if (a.date !== b.date) {
      return a.date < b.date ? -1 : 1;
    }
    return a.delta - b.delta;
  });

  let current = baseline;
  let peak = baseline;
  let i = 0;
  while (i < events.length) {
    const currentEvent = events[i];
    if (currentEvent === undefined) {
      break;
    }
    const day = currentEvent.date;
    while (i < events.length) {
      const nextEvent = events[i];
      if (nextEvent === undefined || nextEvent.date !== day) {
        break;
      }
      current += nextEvent.delta;
      i += 1;
    }
    if (current > peak) {
      peak = current;
    }
  }
  return peak;
}

export function deriveEnrollmentStatus(
  enrollment: { enrolledAt: Date; leftAt: Date | null; cancelledAt: Date | null },
  todayYmd: string,
): DerivedEnrollmentStatus {
  if (enrollment.cancelledAt !== null) {
    return 'CANCELLED';
  }
  const joinedOn = formatUtcDate(enrollment.enrolledAt);
  if (joinedOn > todayYmd) {
    return 'UPCOMING';
  }
  if (enrollment.leftAt !== null && formatUtcDate(enrollment.leftAt) <= todayYmd) {
    return 'LEFT';
  }
  return 'ACTIVE';
}
