import type { Class, ClassSchedule } from '@prisma/client';
import { formatHhMm } from './time';

export type SerializableClass = Class & {
  club?: {
    id: string;
    name: string;
    wardId: string;
    ward?: { provinceId: string } | null;
  } | null;
  defaultVenue?: {
    id: string;
    name: string;
  } | null;
  instructor?: {
    id: string;
    person?: {
      fullName: string;
      instructorProfile?: { id: string } | null;
    } | null;
  } | null;
};

export function serializeSchedule(schedule: ClassSchedule): Record<string, unknown> {
  return {
    id: schedule.id,
    weekday: schedule.weekday,
    startTime: formatHhMm(schedule.startTime),
    endTime: formatHhMm(schedule.endTime),
    effectiveFrom: schedule.effectiveFrom,
    effectiveTo: schedule.effectiveTo,
  };
}

export function serializeClass(
  cls: SerializableClass,
  schedules: ClassSchedule[] = [],
  activeEnrollmentCount?: number,
): Record<string, unknown> {
  const base = {
    id: cls.id,
    name: cls.name,
    clubId: cls.clubId ?? null,
    clubName: cls.club?.name ?? null,
    wardId: cls.club?.wardId ?? null,
    provinceId: cls.club?.ward?.provinceId ?? null,
    instructorId: cls.instructorId,
    instructorName: cls.instructor?.person?.fullName ?? null,
    instructorProfileId: cls.instructor?.person?.instructorProfile?.id ?? null,
    defaultVenueId: cls.defaultVenueId ?? null,
    venueId: cls.defaultVenueId ?? null,
    venueName: cls.defaultVenue?.name ?? null,
    location: cls.location,
    capacity: cls.capacity,
    defaultTuition: cls.defaultTuition ?? null,
    scheduleSlots: cls.scheduleSlots ?? null,
    status: cls.status,
    createdAt: cls.createdAt,
    updatedAt: cls.updatedAt,
    schedules: schedules.map(serializeSchedule),
  };
  return activeEnrollmentCount === undefined ? base : { ...base, activeEnrollmentCount };
}
