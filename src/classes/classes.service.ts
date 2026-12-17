import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ActivityState, Prisma, type Class } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import {
  isForeignKeyRestrictError,
  isUniqueConstraintError,
  validateScheduleSlots,
} from '../organization/organization.helpers';
import { computeMaxOccupancyOverRange } from './enrollment-interval';
import {
  formatUtcDate,
  getVietnamTodayDateString,
  parseIsoDateToUtcMidnight,
} from './vietnam-time';
import { parseHhMm } from './time';
import { serializeClass } from './serialize-class';
import type {
  CreateClassDto,
  CreateScheduleDto,
  ListClassesQueryDto,
  UpdateClassDto,
} from './dto/classes.dto';

const CLASS_DETAIL_INCLUDE = {
  schedules: true,
  club: { select: { id: true, name: true, wardId: true, ward: { select: { provinceId: true } } } },
  defaultVenue: { select: { id: true, name: true } },
  instructor: {
    select: {
      id: true,
      person: {
        select: {
          fullName: true,
          instructorProfile: { select: { id: true } },
        },
      },
    },
  },
} satisfies Prisma.ClassInclude;

/**
 * Classes and weekly slot metadata (UC-14.01..UC-14.10).
 * Reads/writes enforce ScopeService unit boundaries and DB permissions;
 * class deletion is blocked with 409 when enrollments, schedules, or dependent
 * records exist (use PAUSED/ARCHIVED status instead).
 */
@Injectable()
export class ClassesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListClassesQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const scope = await this.scope.resolve(caller);
    const filters: Prisma.ClassWhereInput[] = [];

    if (scope.level === 'PROVINCE') {
      if (scope.provinceId !== null) {
        filters.push({
          OR: [{ clubId: null }, { club: { ward: { provinceId: scope.provinceId } } }],
        });
      }
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({
        club: {
          wardId: { in: scope.wardIds },
          ...(scope.provinceId !== null ? { ward: { provinceId: scope.provinceId } } : {}),
        },
      });
    } else if (scope.level === 'CLUB') {
      if (scope.clubId === null) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({ clubId: scope.clubId });
    } else if (scope.level === 'ASSIGNED') {
      filters.push({
        OR: [
          { instructorId: caller.id },
          ...(scope.clubIds.length > 0 ? [{ clubId: { in: scope.clubIds } }] : []),
        ],
      });
    } else {
      if (scope.studentIds.length === 0) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({
        enrollments: {
          some: { studentId: { in: scope.studentIds }, leftAt: null, cancelledAt: null },
        },
      });
    }

    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.clubId !== undefined) {
      filters.push({ clubId: query.clubId });
    }
    if (query.wardId !== undefined) {
      filters.push({ club: { wardId: query.wardId } });
    }
    if (query.instructorId !== undefined) {
      filters.push({
        OR: [
          { instructorId: query.instructorId },
          { instructor: { person: { instructorProfile: { id: query.instructorId } } } },
        ],
      });
    }
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { name: { contains: term, mode: 'insensitive' } },
          { location: { contains: term, mode: 'insensitive' } },
          { club: { name: { contains: term, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.ClassWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [classes, total] = await this.prisma.$transaction([
      this.prisma.class.findMany({
        where,
        include: CLASS_DETAIL_INCLUDE,
        orderBy: { createdAt: 'asc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.class.count({ where }),
    ]);
    return {
      items: classes.map((cls) => serializeClass(cls, cls.schedules)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getById(caller: AuthenticatedUser, classId: string): Promise<Record<string, unknown>> {
    await this.scope.assertCanAccessClass(caller, classId);
    const cls = await this.prisma.class.findUnique({
      where: { id: classId },
      include: {
        ...CLASS_DETAIL_INCLUDE,
        _count: { select: { enrollments: { where: { leftAt: null, cancelledAt: null } } } },
      },
    });
    if (cls === null) {
      throw new NotFoundException('Not found');
    }
    return serializeClass(cls, cls.schedules, cls._count.enrollments);
  }

  async create(caller: AuthenticatedUser, dto: CreateClassDto): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD' && scope.level !== 'CLUB') {
      throw new ForbiddenException('Forbidden');
    }

    await this.scope.assertCanAccessClub(caller, dto.clubId);
    const club = await this.prisma.club.findUnique({
      where: { id: dto.clubId },
      select: { id: true, status: true, ward: { select: { provinceId: true } } },
    });
    if (club === null) {
      throw new NotFoundException('Not found');
    }
    if (club.status !== ActivityState.ACTIVE) {
      throw new ConflictException('Club is not active');
    }

    const venueId = this.resolveVenueIdInput(dto.defaultVenueId, dto.venueId, true);
    if (venueId !== undefined) {
      await this.assertValidVenueForProvince(venueId, club.ward.provinceId, scope.provinceId);
    }

    const instructorUserId = await this.resolveActiveClubInstructorUserId(
      dto.instructorId,
      dto.clubId,
    );
    const slots = validateScheduleSlots(dto.scheduleSlots);

    const duplicate = await this.prisma.class.findFirst({
      where: { clubId: dto.clubId, name: dto.name },
      select: { id: true },
    });
    if (duplicate !== null) {
      throw new ConflictException('Class name already exists in this club');
    }

    try {
      const cls = await this.prisma.class.create({
        data: {
          clubId: dto.clubId,
          name: dto.name,
          instructorId: instructorUserId,
          defaultVenueId: venueId,
          location: dto.location,
          capacity: dto.capacity,
          defaultTuition: dto.defaultTuition,
          status: dto.status ?? 'ACTIVE',
          ...(slots === undefined
            ? {}
            : { scheduleSlots: slots as unknown as Prisma.InputJsonValue }),
        },
        include: CLASS_DETAIL_INCLUDE,
      });
      this.audit.record({
        userId: caller.id,
        event: 'class_created',
        success: true,
        detail: `class:${cls.id}`,
      });
      return serializeClass(cls, cls.schedules);
    } catch (error) {
      if (isUniqueConstraintError(error) !== null) {
        throw new ConflictException('Class constraint conflict');
      }
      throw error;
    }
  }

  async update(
    caller: AuthenticatedUser,
    classId: string,
    dto: UpdateClassDto,
  ): Promise<Record<string, unknown>> {
    await this.scope.assertCanAccessClass(caller, classId);
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD' && scope.level !== 'CLUB') {
      throw new ForbiddenException('Forbidden');
    }

    const existing = await this.prisma.class.findUnique({
      where: { id: classId },
      select: {
        id: true,
        clubId: true,
        club: { select: { ward: { select: { provinceId: true } } } },
      },
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }

    let nextInstructorUserId: string | undefined;
    if (dto.instructorId !== undefined) {
      nextInstructorUserId = await this.resolveActiveClubInstructorUserId(
        dto.instructorId,
        existing.clubId,
      );
    }

    const nextVenueId = this.resolveVenueIdInput(dto.defaultVenueId, dto.venueId, false);
    if (nextVenueId !== undefined) {
      const clubProvinceId = existing.club?.ward.provinceId ?? scope.provinceId;
      await this.assertValidVenueForProvince(nextVenueId, clubProvinceId, scope.provinceId);
    }

    const slots = validateScheduleSlots(dto.scheduleSlots);
    if (dto.name !== undefined && existing.clubId !== null) {
      const duplicate = await this.prisma.class.findFirst({
        where: { clubId: existing.clubId, name: dto.name, id: { not: classId } },
        select: { id: true },
      });
      if (duplicate !== null) {
        throw new ConflictException('Class name already exists in this club');
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.capacity !== undefined) {
        await tx.$queryRaw`SELECT id FROM "classes" WHERE id = ${classId}::uuid FOR UPDATE`;
        const todayYmd = getVietnamTodayDateString();
        const todayUtc = parseIsoDateToUtcMidnight(todayYmd);
        const enrollments = await tx.enrollment.findMany({
          where: {
            classId,
            cancelledAt: null,
            OR: [{ leftAt: null }, { leftAt: { gt: todayUtc } }],
          },
          select: { enrolledAt: true, leftAt: true },
        });
        const peak = computeMaxOccupancyOverRange(
          enrollments.map((e) => ({
            joinedOn: formatUtcDate(e.enrolledAt),
            leftOn: e.leftAt === null ? null : formatUtcDate(e.leftAt),
          })),
          todayYmd,
          null,
        );
        if (dto.capacity < peak) {
          throw new ConflictException(
            'Capacity cannot be below the current or future scheduled enrollment count',
          );
        }
      }

      return tx.class.update({
        where: { id: classId },
        data: {
          ...(dto.name === undefined ? {} : { name: dto.name }),
          ...(nextInstructorUserId === undefined ? {} : { instructorId: nextInstructorUserId }),
          ...(nextVenueId === undefined ? {} : { defaultVenueId: nextVenueId }),
          ...(dto.location === undefined ? {} : { location: dto.location }),
          ...(dto.capacity === undefined ? {} : { capacity: dto.capacity }),
          ...(dto.defaultTuition === undefined ? {} : { defaultTuition: dto.defaultTuition }),
          ...(dto.status === undefined ? {} : { status: dto.status }),
          ...(slots === undefined
            ? {}
            : {
                scheduleSlots:
                  slots === null ? Prisma.JsonNull : (slots as unknown as Prisma.InputJsonValue),
              }),
        },
        include: CLASS_DETAIL_INCLUDE,
      });
    });

    this.audit.record({
      userId: caller.id,
      event: 'class_updated',
      success: true,
      detail: `class:${classId}`,
    });
    return serializeClass(updated, updated.schedules);
  }

  async remove(
    caller: AuthenticatedUser,
    classId: string,
  ): Promise<{ id: string; deleted: boolean }> {
    await this.scope.assertCanAccessClass(caller, classId);
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }

    const [
      enrollments,
      trainingSchedules,
      classSchedules,
      legacySessions,
      scheduleSessions,
      leaveRequests,
      invoices,
      examResults,
      tuitionRates,
      tuitionReliefs,
      proposals,
    ] = await this.prisma.$transaction([
      this.prisma.enrollment.count({ where: { classId } }),
      this.prisma.trainingSchedule.count({ where: { classId } }),
      this.prisma.classSchedule.count({ where: { classId } }),
      this.prisma.legacyAttendanceSession.count({ where: { classId } }),
      this.prisma.attendanceSession.count({ where: { classId } }),
      this.prisma.leaveRequest.count({ where: { classId } }),
      this.prisma.invoice.count({ where: { classId } }),
      this.prisma.examResult.count({ where: { classId } }),
      this.prisma.tuitionRate.count({ where: { classId } }),
      this.prisma.tuitionRelief.count({ where: { classId } }),
      this.prisma.promotionProposal.count({ where: { classId } }),
    ]);

    if (
      enrollments > 0 ||
      trainingSchedules > 0 ||
      classSchedules > 0 ||
      legacySessions > 0 ||
      scheduleSessions > 0 ||
      leaveRequests > 0 ||
      invoices > 0 ||
      examResults > 0 ||
      tuitionRates > 0 ||
      tuitionReliefs > 0 ||
      proposals > 0
    ) {
      throw new ConflictException(
        'Class has enrollments, schedules, or historical records and cannot be deleted; set status to PAUSED or ARCHIVED',
      );
    }

    try {
      await this.prisma.class.delete({ where: { id: classId } });
    } catch (error) {
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException('Class is in use and cannot be deleted');
      }
      throw error;
    }

    this.audit.record({
      userId: caller.id,
      event: 'class_deleted',
      success: true,
      detail: `class:${classId}`,
    });
    return { id: classId, deleted: true };
  }

  async addSchedule(
    caller: AuthenticatedUser,
    classId: string,
    dto: CreateScheduleDto,
  ): Promise<Record<string, unknown>> {
    await this.scope.assertCanAccessClass(caller, classId);
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD' && scope.level !== 'CLUB') {
      throw new ForbiddenException('Forbidden');
    }

    const start = parseHhMm(dto.startTime);
    const end = parseHhMm(dto.endTime);
    if (start.getTime() >= end.getTime()) {
      throw new BadRequestException('Start time must be before end time');
    }
    if (dto.effectiveTo !== undefined && new Date(dto.effectiveTo) < new Date(dto.effectiveFrom)) {
      throw new BadRequestException('Effective end date must not precede the start date');
    }
    const schedule = await this.prisma.classSchedule.create({
      data: {
        classId,
        weekday: dto.weekday,
        startTime: start,
        endTime: end,
        effectiveFrom: new Date(dto.effectiveFrom),
        effectiveTo: dto.effectiveTo === undefined ? undefined : new Date(dto.effectiveTo),
      },
    });
    return { id: schedule.id, classId: schedule.classId };
  }

  async removeSchedule(
    caller: AuthenticatedUser,
    classId: string,
    scheduleId: string,
  ): Promise<{ removed: boolean }> {
    await this.scope.assertCanAccessClass(caller, classId);
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD' && scope.level !== 'CLUB') {
      throw new ForbiddenException('Forbidden');
    }

    const schedule = await this.prisma.classSchedule.findFirst({
      where: { id: scheduleId, classId },
      select: { id: true },
    });
    if (schedule === null) {
      throw new NotFoundException('Not found');
    }
    await this.prisma.classSchedule.delete({ where: { id: scheduleId } });
    return { removed: true };
  }

  /**
   * Shared gate for management surfaces (attendance sessions and records):
   * ADMIN/MASTER within unit scope, INSTRUCTOR only on classes they teach — a
   * foreign class answers 404 so ids cannot be probed (plan 7.3 semantics).
   */
  async assertManageable(caller: AuthenticatedUser, classId: string): Promise<Class> {
    const cls = await this.prisma.class.findUnique({ where: { id: classId } });
    if (cls === null) {
      throw new NotFoundException('Not found');
    }
    if (caller.role === 'INSTRUCTOR') {
      if (cls.instructorId !== caller.id) {
        throw new NotFoundException('Not found');
      }
      return cls;
    }
    if (caller.role === 'ADMIN' || caller.role === 'MASTER') {
      await this.scope.assertCanAccessClass(caller, classId);
      return cls;
    }
    throw new NotFoundException('Not found');
  }

  private resolveVenueIdInput(
    defaultVenueId: string | undefined,
    venueId: string | undefined,
    required: boolean,
  ): string | undefined {
    if (defaultVenueId !== undefined && venueId !== undefined && defaultVenueId !== venueId) {
      throw new BadRequestException('defaultVenueId and venueId must match when both are provided');
    }
    const resolved = defaultVenueId ?? venueId;
    if (required && resolved === undefined) {
      throw new BadRequestException('defaultVenueId (or venueId) is required');
    }
    return resolved;
  }

  private async assertValidVenueForProvince(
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
      throw new BadRequestException('Venue must belong to the same province as the club');
    }
    if (venue.status !== ActivityState.ACTIVE) {
      throw new ConflictException('Venue is not active');
    }
  }

  private async resolveActiveClubInstructorUserId(
    instructorOrUserId: string,
    clubId: string | null,
  ): Promise<string> {
    const user = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        OR: [
          { id: instructorOrUserId },
          { person: { instructorProfile: { id: instructorOrUserId } } },
        ],
      },
      select: {
        id: true,
        role: true,
        isActive: true,
        roleRef: { select: { code: true } },
        person: {
          select: {
            instructorProfile: {
              select: {
                id: true,
                clubId: true,
                status: true,
                clubInstructors: { select: { clubId: true } },
              },
            },
          },
        },
      },
    });
    if (user === null) {
      throw new NotFoundException('Not found');
    }
    const roleCode = user.roleRef?.code ?? user.role;
    if (roleCode !== 'INSTRUCTOR') {
      throw new BadRequestException('Class instructor must have the INSTRUCTOR role');
    }
    if (!user.isActive) {
      throw new ConflictException('Instructor user account is not active');
    }
    const profile = user.person?.instructorProfile ?? null;
    if (clubId !== null) {
      if (profile === null) {
        throw new BadRequestException('Instructor profile is required for club assignment');
      }
      if (profile.status !== ActivityState.ACTIVE) {
        throw new ConflictException('Instructor profile is paused');
      }
      const assignedToClub =
        profile.clubId === clubId || profile.clubInstructors.some((ci) => ci.clubId === clubId);
      if (!assignedToClub) {
        throw new BadRequestException('Instructor is not assigned to this club');
      }
    }
    return user.id;
  }
}
