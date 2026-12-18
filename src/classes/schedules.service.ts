import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ActivityState, ClassStatus, Prisma, ScheduleState } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import {
  dateTimeToUtcMinutes,
  extractJsonSlots,
  isForeignKeyRestrictError,
  type WeeklySlot,
} from '../organization/organization.helpers';
import { getScheduleOverlapConstraintKind } from './enrollment-interval';
import {
  addDaysToYmd,
  formatUtcDate,
  formatVietnamTime,
  getVietnamTodayDateString,
  getVietnamWeekday,
  parseIsoDateToUtcMidnight,
  vietnamDateTimeToUtc,
} from './vietnam-time';
import type {
  CreateTrainingScheduleDto,
  ListSchedulesQueryDto,
  SyncClubSchedulesDto,
  UpdateTrainingScheduleDto,
} from './dto/schedules.dto';

const SCHEDULE_INCLUDE = {
  class: {
    select: {
      id: true,
      name: true,
      clubId: true,
      instructorId: true,
      club: {
        select: { id: true, name: true, wardId: true, ward: { select: { provinceId: true } } },
      },
    },
  },
  instructor: {
    select: {
      id: true,
      person: { select: { fullName: true } },
    },
  },
  venue: { select: { id: true, name: true, provinceId: true } },
  sessions: { select: { status: true }, take: 1 },
} satisfies Prisma.TrainingScheduleInclude;

type ScheduleWithDetails = Prisma.TrainingScheduleGetPayload<{ include: typeof SCHEDULE_INCLUDE }>;

interface DatedSlot extends WeeklySlot {
  effectiveFrom?: Date;
  effectiveTo?: Date | null;
}

function minutesToHhMm(minutes: number): string {
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Concrete training schedules (`training_schedules`, UC-16.01..UC-16.13) and R3
 * club schedule sync (`POST /clubs/:id/sync-schedules`, UC-08.13).
 */
@Injectable()
export class SchedulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListSchedulesQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const scope = await this.scope.resolve(caller);
    const filters: Prisma.TrainingScheduleWhereInput[] = [];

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
      filters.push({
        OR: [
          { instructorId: caller.id },
          { class: { instructorId: caller.id } },
          ...(scope.clubIds.length > 0 ? [{ class: { clubId: { in: scope.clubIds } } }] : []),
        ],
      });
    } else {
      if (scope.studentIds.length === 0) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      const tomorrowUtc = parseIsoDateToUtcMidnight(addDaysToYmd(getVietnamTodayDateString(), 1));
      filters.push({
        class: {
          enrollments: {
            some: {
              studentId: { in: scope.studentIds },
              cancelledAt: null,
              OR: [{ leftAt: null }, { leftAt: { gte: tomorrowUtc } }],
            },
          },
        },
      });
    }

    if (query.classId !== undefined) {
      filters.push({ classId: query.classId });
    }
    if (query.clubId !== undefined) {
      filters.push({ class: { clubId: query.clubId } });
    }
    if (query.venueId !== undefined) {
      filters.push({ venueId: query.venueId });
    }
    if (query.status !== undefined) {
      if (query.status === 'COMPLETED') {
        filters.push({
          OR: [
            { status: ScheduleState.COMPLETED },
            { status: ScheduleState.SCHEDULED, sessions: { some: { status: 'CLOSED' } } },
          ],
        });
      } else if (query.status === 'SCHEDULED') {
        filters.push({
          status: ScheduleState.SCHEDULED,
          sessions: { none: { status: 'CLOSED' } },
        });
      } else {
        filters.push({ status: ScheduleState.CANCELLED });
      }
    }
    if (query.month !== undefined) {
      const monthStart = parseIsoDateToUtcMidnight(`${query.month}-01`);
      const nextMonth = new Date(
        Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1),
      );
      filters.push({ sessionDate: { gte: monthStart, lt: nextMonth } });
    }
    if (query.fromDate !== undefined) {
      filters.push({ sessionDate: { gte: parseIsoDateToUtcMidnight(query.fromDate) } });
    }
    if (query.toDate !== undefined) {
      filters.push({ sessionDate: { lte: parseIsoDateToUtcMidnight(query.toDate) } });
    }
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { class: { name: { contains: term, mode: 'insensitive' } } },
          { venue: { name: { contains: term, mode: 'insensitive' } } },
          { instructor: { person: { fullName: { contains: term, mode: 'insensitive' } } } },
        ],
      });
    }

    const where: Prisma.TrainingScheduleWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [items, total] = await this.prisma.$transaction([
      this.prisma.trainingSchedule.findMany({
        where,
        include: SCHEDULE_INCLUDE,
        orderBy: [{ startsAt: 'asc' }, { createdAt: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.trainingSchedule.count({ where }),
    ]);

    return {
      items: items.map((item) => this.serialize(item)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getById(caller: AuthenticatedUser, scheduleId: string): Promise<Record<string, unknown>> {
    const schedule = await this.prisma.trainingSchedule.findUnique({
      where: { id: scheduleId },
      include: SCHEDULE_INCLUDE,
    });
    if (schedule === null) {
      throw new NotFoundException('Not found');
    }
    await this.assertCanReadSchedule(caller, schedule);
    return this.serialize(schedule);
  }

  async create(
    caller: AuthenticatedUser,
    dto: CreateTrainingScheduleDto,
  ): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      throw new ForbiddenException('Forbidden');
    }

    const cls = await this.prisma.class.findUnique({
      where: { id: dto.classId },
      select: {
        id: true,
        status: true,
        instructorId: true,
        defaultVenueId: true,
        clubId: true,
        club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
      },
    });
    if (cls === null) {
      throw new NotFoundException('Not found');
    }
    await this.assertCanWriteClassSchedule(caller, scope.level, cls);
    if (cls.status !== ClassStatus.ACTIVE) {
      throw new ConflictException('Class is not active');
    }
    await this.assertActiveClassInstructor(cls.instructorId);

    const venueId = dto.venueId ?? cls.defaultVenueId;
    if (venueId === null) {
      throw new BadRequestException('venueId is required when class has no defaultVenueId');
    }
    await this.assertValidVenue(venueId, cls.club?.ward.provinceId ?? null, scope.provinceId);

    const repeatWeeks = dto.repeatWeeks ?? 1;
    const targetStatus = dto.status ?? ScheduleState.SCHEDULED;
    const occurrences: Array<{ dateStr: string; sessionDate: Date; startsAt: Date; endsAt: Date }> =
      [];

    for (let week = 0; week < repeatWeeks; week += 1) {
      const dateStr = addDaysToYmd(dto.sessionDate, week * 7);
      const sessionDate = parseIsoDateToUtcMidnight(dateStr);
      const startsAt = vietnamDateTimeToUtc(dateStr, dto.startTime);
      const endsAt = vietnamDateTimeToUtc(dateStr, dto.endTime);
      if (startsAt.getTime() >= endsAt.getTime()) {
        throw new BadRequestException('startTime must be before endTime');
      }
      occurrences.push({ dateStr, sessionDate, startsAt, endsAt });
    }

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const rows: ScheduleWithDetails[] = [];
        for (const occ of occurrences) {
          if (targetStatus !== ScheduleState.CANCELLED) {
            await this.assertNoOverlapTx(tx, {
              classId: cls.id,
              instructorId: cls.instructorId,
              venueId,
              startsAt: occ.startsAt,
              endsAt: occ.endsAt,
            });
          }
          const row = await tx.trainingSchedule.create({
            data: {
              classId: cls.id,
              instructorId: cls.instructorId,
              venueId,
              sessionDate: occ.sessionDate,
              startsAt: occ.startsAt,
              endsAt: occ.endsAt,
              status: targetStatus,
            },
            include: SCHEDULE_INCLUDE,
          });
          rows.push(row);
        }
        return rows;
      });

      this.audit.record({
        userId: caller.id,
        event: 'schedule_created',
        success: true,
        detail: `class:${cls.id} count:${created.length}`,
      });

      const first = created[0];
      if (first === undefined) {
        throw new ConflictException('No schedule created');
      }
      const serializedFirst = this.serialize(first);
      if (repeatWeeks === 1) {
        return serializedFirst;
      }
      return {
        ...serializedFirst,
        createdCount: created.length,
        items: created.map((item) => this.serialize(item)),
      };
    } catch (error) {
      this.rethrowOverlapConflict(error);
    }
  }

  async update(
    caller: AuthenticatedUser,
    scheduleId: string,
    dto: UpdateTrainingScheduleDto,
  ): Promise<Record<string, unknown>> {
    if (
      dto.sessionDate === undefined &&
      dto.startTime === undefined &&
      dto.endTime === undefined &&
      dto.venueId === undefined &&
      dto.status === undefined
    ) {
      throw new BadRequestException('Nothing to update');
    }

    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      throw new ForbiddenException('Forbidden');
    }

    const existing = await this.prisma.trainingSchedule.findUnique({
      where: { id: scheduleId },
      include: {
        class: {
          select: {
            id: true,
            instructorId: true,
            clubId: true,
            club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
          },
        },
        sessions: { select: { status: true } },
        _count: { select: { entries: true, leaveRequests: true } },
      },
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    await this.assertCanWriteClassSchedule(caller, scope.level, existing.class);

    if (existing._count.entries > 0) {
      throw new ConflictException('Cannot update a schedule that already has attendance entries');
    }
    if (existing.sessions.some((s) => s.status === 'CLOSED')) {
      throw new ConflictException('Cannot update a schedule with a closed attendance session');
    }
    if (existing._count.leaveRequests > 0) {
      throw new ConflictException('Cannot update a schedule that already has leave requests');
    }

    const nextDateStr = dto.sessionDate ?? formatUtcDate(existing.sessionDate);
    const nextStartTime = dto.startTime ?? formatVietnamTime(existing.startsAt);
    const nextEndTime = dto.endTime ?? formatVietnamTime(existing.endsAt);
    const nextSessionDate = parseIsoDateToUtcMidnight(nextDateStr);
    const nextStartsAt = vietnamDateTimeToUtc(nextDateStr, nextStartTime);
    const nextEndsAt = vietnamDateTimeToUtc(nextDateStr, nextEndTime);
    if (nextStartsAt.getTime() >= nextEndsAt.getTime()) {
      throw new BadRequestException('startTime must be before endTime');
    }

    const nextVenueId = dto.venueId ?? existing.venueId;
    if (dto.venueId !== undefined) {
      await this.assertValidVenue(
        nextVenueId,
        existing.class.club?.ward.provinceId ?? null,
        scope.provinceId,
      );
    }

    const nextStatus = dto.status ?? existing.status;

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM "training_schedules" WHERE id = ${scheduleId}::uuid FOR UPDATE`;
        }
        const fresh = await tx.trainingSchedule.findUnique({
          where: { id: scheduleId },
          select: {
            id: true,
            sessions: { select: { status: true } },
            _count: { select: { entries: true, leaveRequests: true } },
          },
        });
        if (fresh === null) {
          throw new NotFoundException('Not found');
        }
        if (fresh._count.entries > 0) {
          throw new ConflictException(
            'Cannot update a schedule that already has attendance entries',
          );
        }
        if (fresh.sessions.some((s) => s.status === 'CLOSED')) {
          throw new ConflictException('Cannot update a schedule with a closed attendance session');
        }
        if (fresh._count.leaveRequests > 0) {
          throw new ConflictException('Cannot update a schedule that already has leave requests');
        }
        if (nextStatus !== ScheduleState.CANCELLED) {
          await this.assertNoOverlapTx(tx, {
            excludeId: scheduleId,
            classId: existing.classId,
            instructorId: existing.instructorId,
            venueId: nextVenueId,
            startsAt: nextStartsAt,
            endsAt: nextEndsAt,
          });
        }
        return tx.trainingSchedule.update({
          where: { id: scheduleId },
          data: {
            sessionDate: nextSessionDate,
            startsAt: nextStartsAt,
            endsAt: nextEndsAt,
            venueId: nextVenueId,
            status: nextStatus,
          },
          include: SCHEDULE_INCLUDE,
        });
      });

      this.audit.record({
        userId: caller.id,
        event: 'schedule_updated',
        success: true,
        detail: `schedule:${scheduleId}`,
      });
      return this.serialize(updated);
    } catch (error) {
      this.rethrowOverlapConflict(error);
    }
  }

  async remove(
    caller: AuthenticatedUser,
    scheduleId: string,
  ): Promise<{ id: string; deleted: boolean }> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }

    const existing = await this.prisma.trainingSchedule.findUnique({
      where: { id: scheduleId },
      include: {
        class: {
          select: {
            id: true,
            instructorId: true,
            clubId: true,
            club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
          },
        },
        sessions: { select: { status: true } },
        _count: {
          select: { entries: true, leaveRequests: true, changes: true, unlockRequests: true },
        },
      },
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    await this.assertCanWriteClassSchedule(caller, scope.level, existing.class);

    if (
      existing._count.entries > 0 ||
      existing._count.leaveRequests > 0 ||
      existing._count.changes > 0 ||
      existing._count.unlockRequests > 0 ||
      existing.sessions.some((s) => s.status === 'CLOSED')
    ) {
      throw new ConflictException(
        'Cannot delete a schedule with attendance entries, closed sessions, or leave requests',
      );
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM "training_schedules" WHERE id = ${scheduleId}::uuid FOR UPDATE`;
        }
        const fresh = await tx.trainingSchedule.findUnique({
          where: { id: scheduleId },
          select: {
            id: true,
            sessions: { select: { status: true } },
            _count: {
              select: { entries: true, leaveRequests: true, changes: true, unlockRequests: true },
            },
          },
        });
        if (fresh === null) {
          throw new NotFoundException('Not found');
        }
        if (
          fresh._count.entries > 0 ||
          fresh._count.leaveRequests > 0 ||
          fresh._count.changes > 0 ||
          fresh._count.unlockRequests > 0 ||
          fresh.sessions.some((s) => s.status === 'CLOSED')
        ) {
          throw new ConflictException(
            'Cannot delete a schedule with attendance entries, closed sessions, or leave requests',
          );
        }
        if (fresh.sessions.length > 0) {
          await tx.attendanceSession.deleteMany({ where: { scheduleId } });
        }
        await tx.trainingSchedule.delete({ where: { id: scheduleId } });
      });
    } catch (error) {
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException(
          'Schedule is referenced by existing records and cannot be deleted',
        );
      }
      throw error;
    }

    this.audit.record({
      userId: caller.id,
      event: 'schedule_deleted',
      success: true,
      detail: `schedule:${scheduleId}`,
    });
    return { id: scheduleId, deleted: true };
  }

  /**
   * R3: generates concrete `training_schedules` for a club's active classes
   * using per-class `scheduleSlots` (or legacy `ClassSchedule` rows) first,
   * falling back to `club.scheduleSlots`. Never hardcodes 3 sessions/week.
   */
  async syncClubSchedules(
    caller: AuthenticatedUser,
    clubId: string,
    dto: SyncClubSchedulesDto,
  ): Promise<{
    clubId: string;
    startDate: string;
    weeks: number;
    created: number;
    skippedConflicts: number;
    classesSynced: number;
    classesSkipped: Array<{ classId: string; className: string; reason: string }>;
  }> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    await this.scope.assertCanAccessClub(caller, clubId);

    const club = await this.prisma.club.findUnique({
      where: { id: clubId },
      select: {
        id: true,
        status: true,
        scheduleSlots: true,
        ward: { select: { provinceId: true } },
        classes: {
          where: {
            status: ClassStatus.ACTIVE,
            ...(dto.classIds === undefined ? {} : { id: { in: dto.classIds } }),
          },
          select: {
            id: true,
            name: true,
            instructorId: true,
            defaultVenueId: true,
            scheduleSlots: true,
            schedules: {
              select: {
                weekday: true,
                startTime: true,
                endTime: true,
                effectiveFrom: true,
                effectiveTo: true,
              },
            },
            defaultVenue: { select: { id: true, status: true, provinceId: true } },
          },
          orderBy: { name: 'asc' },
        },
      },
    });
    if (club === null) {
      throw new NotFoundException('Not found');
    }
    if (club.status !== ActivityState.ACTIVE) {
      throw new ConflictException('Club is not active');
    }

    if (dto.classIds !== undefined) {
      const requested = new Set(dto.classIds);
      const found = new Set(club.classes.map((c) => c.id));
      for (const reqId of requested) {
        if (!found.has(reqId)) {
          throw new NotFoundException('One or more classes not found in this club or not active');
        }
      }
    }

    const weeks = dto.weeks ?? 4;
    const startDate = dto.startDate ?? getVietnamTodayDateString();
    parseIsoDateToUtcMidnight(startDate);

    const clubFallbackSlots: DatedSlot[] = extractJsonSlots(club.scheduleSlots);
    let created = 0;
    let skippedConflicts = 0;
    let classesSynced = 0;
    const classesSkipped: Array<{ classId: string; className: string; reason: string }> = [];

    for (const cls of club.classes) {
      const venueId = cls.defaultVenueId;
      if (venueId === null || cls.defaultVenue === null) {
        classesSkipped.push({
          classId: cls.id,
          className: cls.name,
          reason: 'Missing defaultVenueId',
        });
        continue;
      }
      if (cls.defaultVenue.status !== ActivityState.ACTIVE) {
        classesSkipped.push({
          classId: cls.id,
          className: cls.name,
          reason: 'Default venue is paused',
        });
        continue;
      }
      if (cls.defaultVenue.provinceId !== club.ward.provinceId) {
        classesSkipped.push({
          classId: cls.id,
          className: cls.name,
          reason: 'Default venue belongs to another province',
        });
        continue;
      }

      const slots = this.resolveClassWeeklySlots(cls, clubFallbackSlots);
      if (slots.length === 0) {
        classesSkipped.push({
          classId: cls.id,
          className: cls.name,
          reason: 'No schedule slots configured on class or club',
        });
        continue;
      }

      classesSynced += 1;
      for (let dayOffset = 0; dayOffset < weeks * 7; dayOffset += 1) {
        const dateStr = addDaysToYmd(startDate, dayOffset);
        const dayUtc = parseIsoDateToUtcMidnight(dateStr);
        const weekday = getVietnamWeekday(dateStr);

        for (const slot of slots) {
          if (slot.weekday !== weekday) {
            continue;
          }
          if (slot.effectiveFrom !== undefined && dayUtc < slot.effectiveFrom) {
            continue;
          }
          if (
            slot.effectiveTo !== undefined &&
            slot.effectiveTo !== null &&
            dayUtc > slot.effectiveTo
          ) {
            continue;
          }

          const startsAt = vietnamDateTimeToUtc(dateStr, minutesToHhMm(slot.startMinutes));
          const endsAt = vietnamDateTimeToUtc(dateStr, minutesToHhMm(slot.endMinutes));

          const conflict = await this.prisma.trainingSchedule.findFirst({
            where: {
              status: { not: ScheduleState.CANCELLED },
              startsAt: { lt: endsAt },
              endsAt: { gt: startsAt },
              OR: [{ classId: cls.id }, { instructorId: cls.instructorId }, { venueId }],
            },
            select: { id: true },
          });
          if (conflict !== null) {
            skippedConflicts += 1;
            continue;
          }

          try {
            await this.prisma.trainingSchedule.create({
              data: {
                classId: cls.id,
                instructorId: cls.instructorId,
                venueId,
                sessionDate: dayUtc,
                startsAt,
                endsAt,
                status: ScheduleState.SCHEDULED,
              },
            });
            created += 1;
          } catch (error) {
            if (getScheduleOverlapConstraintKind(error) !== null) {
              skippedConflicts += 1;
              continue;
            }
            throw error;
          }
        }
      }
    }

    this.audit.record({
      userId: caller.id,
      event: 'club_schedules_synced',
      success: true,
      detail: `club:${clubId} weeks:${weeks} created:${created} skipped:${skippedConflicts}`,
    });

    return {
      clubId,
      startDate,
      weeks,
      created,
      skippedConflicts,
      classesSynced,
      classesSkipped,
    };
  }

  private resolveClassWeeklySlots(
    cls: {
      scheduleSlots: unknown;
      schedules: Array<{
        weekday: number;
        startTime: Date;
        endTime: Date;
        effectiveFrom: Date;
        effectiveTo: Date | null;
      }>;
    },
    clubFallback: DatedSlot[],
  ): DatedSlot[] {
    const classJsonSlots = extractJsonSlots(cls.scheduleSlots);
    if (classJsonSlots.length > 0) {
      return classJsonSlots;
    }
    if (cls.schedules.length > 0) {
      return cls.schedules.map((s) => ({
        weekday: s.weekday,
        startMinutes: dateTimeToUtcMinutes(s.startTime),
        endMinutes: dateTimeToUtcMinutes(s.endTime),
        effectiveFrom: s.effectiveFrom,
        effectiveTo: s.effectiveTo,
      }));
    }
    return clubFallback;
  }

  private async assertCanReadSchedule(
    caller: AuthenticatedUser,
    schedule: ScheduleWithDetails,
  ): Promise<void> {
    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      if (scope.studentIds.length === 0) {
        throw new NotFoundException('Not found');
      }
      const tomorrowUtc = parseIsoDateToUtcMidnight(addDaysToYmd(getVietnamTodayDateString(), 1));
      const enrolled = await this.prisma.enrollment.findFirst({
        where: {
          classId: schedule.classId,
          studentId: { in: scope.studentIds },
          cancelledAt: null,
          OR: [{ leftAt: null }, { leftAt: { gte: tomorrowUtc } }],
        },
        select: { id: true },
      });
      if (enrolled === null) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    await this.scope.assertCanAccessClass(caller, schedule.classId);
  }

  private async assertCanWriteClassSchedule(
    caller: AuthenticatedUser,
    scopeLevel: string,
    cls: { id: string; instructorId: string },
  ): Promise<void> {
    if (scopeLevel === 'ASSIGNED') {
      if (cls.instructorId !== caller.id) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    await this.scope.assertCanAccessClass(caller, cls.id);
  }

  private async assertActiveClassInstructor(instructorUserId: string): Promise<void> {
    const userRepo = this.prisma.user as unknown as {
      findUnique?: (args: {
        where: { id: string };
        select: {
          isActive: boolean;
          deletedAt: boolean;
          person: { select: { instructorProfile: { select: { status: boolean } } } };
        };
      }) => Promise<{
        isActive: boolean;
        deletedAt: Date | null;
        person: { instructorProfile: { status: ActivityState } | null } | null;
      } | null>;
    };
    if (typeof userRepo?.findUnique !== 'function') {
      return;
    }
    const instUser = await userRepo.findUnique({
      where: { id: instructorUserId },
      select: {
        isActive: true,
        deletedAt: true,
        person: { select: { instructorProfile: { select: { status: true } } } },
      },
    });
    if (instUser === null || instUser.deletedAt !== null || !instUser.isActive) {
      throw new ConflictException('Assigned class instructor account is not active');
    }
    if (instUser.person?.instructorProfile?.status === ActivityState.PAUSED) {
      throw new ConflictException('Assigned class instructor profile is paused');
    }
  }

  private async assertValidVenue(
    venueId: string,
    clubProvinceId: string | null,
    callerProvinceId: string | null,
  ): Promise<void> {
    const venue = await this.prisma.venue.findUnique({
      where: { id: venueId },
      select: { id: true, provinceId: true, status: true },
    });
    if (venue === null) {
      throw new NotFoundException('Not found');
    }
    if (callerProvinceId !== null && venue.provinceId !== callerProvinceId) {
      throw new NotFoundException('Not found');
    }
    if (clubProvinceId !== null && venue.provinceId !== clubProvinceId) {
      throw new BadRequestException('Venue must belong to the same province as the class');
    }
    if (venue.status !== ActivityState.ACTIVE) {
      throw new ConflictException('Venue is not active');
    }
  }

  private async assertNoOverlapTx(
    tx: Prisma.TransactionClient,
    params: {
      excludeId?: string;
      classId: string;
      instructorId: string;
      venueId: string;
      startsAt: Date;
      endsAt: Date;
    },
  ): Promise<void> {
    const overlapping = await tx.trainingSchedule.findMany({
      where: {
        ...(params.excludeId === undefined ? {} : { id: { not: params.excludeId } }),
        status: { not: ScheduleState.CANCELLED },
        startsAt: { lt: params.endsAt },
        endsAt: { gt: params.startsAt },
        OR: [
          { classId: params.classId },
          { instructorId: params.instructorId },
          { venueId: params.venueId },
        ],
      },
      select: { id: true, classId: true, instructorId: true, venueId: true },
    });
    for (const conflict of overlapping) {
      if (conflict.classId === params.classId) {
        throw new ConflictException('Class already has an overlapping training schedule');
      }
      if (conflict.instructorId === params.instructorId) {
        throw new ConflictException('Instructor already has an overlapping training schedule');
      }
      if (conflict.venueId === params.venueId) {
        throw new ConflictException('Venue already has an overlapping training schedule');
      }
    }
  }

  private rethrowOverlapConflict(error: unknown): never {
    const kind = getScheduleOverlapConstraintKind(error);
    if (kind === 'class') {
      throw new ConflictException('Class already has an overlapping training schedule');
    }
    if (kind === 'instructor') {
      throw new ConflictException('Instructor already has an overlapping training schedule');
    }
    if (kind === 'venue') {
      throw new ConflictException('Venue already has an overlapping training schedule');
    }
    throw error;
  }

  private serialize(schedule: ScheduleWithDetails): Record<string, unknown> {
    const sessionStatus = schedule.sessions[0]?.status ?? null;
    const effectiveStatus =
      schedule.status !== ScheduleState.CANCELLED && sessionStatus === 'CLOSED'
        ? ScheduleState.COMPLETED
        : schedule.status;

    return {
      id: schedule.id,
      classId: schedule.classId,
      className: schedule.class.name,
      clubId: schedule.class.clubId ?? null,
      clubName: schedule.class.club?.name ?? null,
      instructorId: schedule.instructorId,
      instructorName: schedule.instructor.person?.fullName ?? null,
      venueId: schedule.venueId,
      venueName: schedule.venue.name,
      sessionDate: formatUtcDate(schedule.sessionDate),
      startTime: formatVietnamTime(schedule.startsAt),
      endTime: formatVietnamTime(schedule.endsAt),
      startsAt: schedule.startsAt,
      endsAt: schedule.endsAt,
      status: effectiveStatus,
      sessionStatus,
      createdAt: schedule.createdAt,
    };
  }
}
