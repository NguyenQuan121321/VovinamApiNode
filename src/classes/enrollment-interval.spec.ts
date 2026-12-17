import { Prisma } from '@prisma/client';
import {
  computeMaxOccupancyOverRange,
  deriveEnrollmentStatus,
  getScheduleOverlapConstraintKind,
  isEnrollmentOverlapConstraintError,
} from './enrollment-interval';

describe('enrollment-interval helpers', () => {
  it('computes peak occupancy over half-open intervals [joinedOn, leftOn)', () => {
    const enrollments = [
      { joinedOn: '2026-12-01', leftOn: '2026-12-10' },
      { joinedOn: '2026-12-10', leftOn: '2026-12-20' }, // adjacent: leaves Dec 10, joins Dec 10 -> max 1
      { joinedOn: '2026-12-15', leftOn: null }, // overlaps Dec 15..20 -> max 2
      { joinedOn: '2026-12-05', leftOn: '2026-12-05' }, // empty range -> ignored
    ];
    expect(computeMaxOccupancyOverRange(enrollments, '2026-12-01', null)).toBe(2);
    expect(computeMaxOccupancyOverRange(enrollments, '2026-12-01', '2026-12-15')).toBe(1);
    expect(computeMaxOccupancyOverRange(enrollments, '2026-12-25', null)).toBe(1);
  });

  it('derives enrollment status from joinedOn, leftOn, and cancelledAt', () => {
    const today = '2026-12-17';
    expect(
      deriveEnrollmentStatus(
        {
          enrolledAt: new Date('2026-12-20T00:00:00.000Z'),
          leftAt: null,
          cancelledAt: new Date(),
        },
        today,
      ),
    ).toBe('CANCELLED');
    expect(
      deriveEnrollmentStatus(
        { enrolledAt: new Date('2026-12-20T00:00:00.000Z'), leftAt: null, cancelledAt: null },
        today,
      ),
    ).toBe('UPCOMING');
    expect(
      deriveEnrollmentStatus(
        {
          enrolledAt: new Date('2026-12-01T00:00:00.000Z'),
          leftAt: new Date('2026-12-17T00:00:00.000Z'),
          cancelledAt: null,
        },
        today,
      ),
    ).toBe('LEFT');
    expect(
      deriveEnrollmentStatus(
        {
          enrolledAt: new Date('2026-12-01T00:00:00.000Z'),
          leftAt: new Date('2026-12-18T00:00:00.000Z'),
          cancelledAt: null,
        },
        today,
      ),
    ).toBe('ACTIVE');
  });

  it('detects 23P01 GiST exclusion constraint errors for enrollments and schedules', () => {
    const makeUnknown = (msg: string) =>
      new Prisma.PrismaClientUnknownRequestError(msg, { clientVersion: '6.12.0' });

    expect(
      isEnrollmentOverlapConstraintError(
        makeUnknown(
          'ERROR: conflicting key value violates exclusion constraint "enrollments_period_overlap_excl" (23P01)',
        ),
      ),
    ).toBe(true);
    expect(isEnrollmentOverlapConstraintError(new Error('other'))).toBe(false);

    expect(
      getScheduleOverlapConstraintKind(makeUnknown('training_schedules_class_overlap_excl')),
    ).toBe('class');
    expect(
      getScheduleOverlapConstraintKind(makeUnknown('training_schedules_instructor_overlap_excl')),
    ).toBe('instructor');
    expect(
      getScheduleOverlapConstraintKind(makeUnknown('training_schedules_venue_overlap_excl')),
    ).toBe('venue');
    expect(getScheduleOverlapConstraintKind(makeUnknown('SQLSTATE 23P01'))).toBe('class');
    expect(getScheduleOverlapConstraintKind(new Error('other'))).toBeNull();
  });
});
