import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ActivityState, ClassStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import {
  dateTimeToUtcMinutes,
  extractJsonSlots,
  generateEntityCode,
  hasSlotOverlap,
  isForeignKeyRestrictError,
  isUniqueConstraintError,
  validateScheduleSlots,
  type WeeklySlot,
} from './organization.helpers';
import type {
  AssignClubInstructorDto,
  CreateClubDto,
  ListClubsQueryDto,
  ReplaceClubDto,
  UpdateClubDto,
} from './dto/organization.dto';

const PAGE_MAX = 100;

const CLUB_INCLUDE = {
  ward: { select: { id: true, name: true, provinceId: true } },
  _count: { select: { classes: true, clubInstructors: true } },
  clubInstructors: {
    select: {
      id: true,
      assignedAt: true,
      instructor: {
        select: {
          id: true,
          status: true,
          person: { select: { fullName: true } },
        },
      },
    },
    orderBy: { assignedAt: 'asc' },
  },
} satisfies Prisma.ClubInclude;

type ClubWithDetails = Prisma.ClubGetPayload<{ include: typeof CLUB_INCLUDE }>;

function serializeClub(club: ClubWithDetails): Record<string, unknown> {
  return {
    id: club.id,
    wardId: club.wardId,
    wardName: club.ward.name,
    provinceId: club.ward.provinceId,
    code: club.code,
    name: club.name,
    address: club.address,
    monthlyTuition: club.monthlyTuition,
    scheduleSlots: club.scheduleSlots,
    status: club.status,
    classCount: club._count.classes,
    instructorCount: club._count.clubInstructors,
    instructors: club.clubInstructors.map((ci) => ({
      id: ci.id,
      instructorId: ci.instructor.id,
      fullName: ci.instructor.person.fullName,
      status: ci.instructor.status,
      assignedAt: ci.assignedAt,
    })),
    createdAt: club.createdAt,
  };
}

/**
 * Club management & multi-club instructor assignments (UC-08.01..UC-08.12).
 * Server-generated read-only codes (`C-...`), unique within ward.
 * Scoped to ADMIN (province) and MASTER (assigned master_wards).
 */
@Injectable()
export class ClubsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListClubsQueryDto,
  ): Promise<Record<string, unknown>> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, PAGE_MAX);
    const scope = await this.scope.resolve(caller);

    const filters: Prisma.ClubWhereInput[] = [];
    if (scope.level === 'PROVINCE') {
      if (scope.provinceId !== null) {
        filters.push({ ward: { provinceId: scope.provinceId } });
      }
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        return { items: [], total: 0, page, limit };
      }
      filters.push({ wardId: { in: scope.wardIds } });
      if (scope.provinceId !== null) {
        filters.push({ ward: { provinceId: scope.provinceId } });
      }
    } else if (scope.level === 'CLUB') {
      if (scope.clubId === null) {
        return { items: [], total: 0, page, limit };
      }
      filters.push({ id: scope.clubId });
    } else if (scope.level === 'ASSIGNED') {
      if (scope.clubIds.length === 0) {
        return { items: [], total: 0, page, limit };
      }
      filters.push({ id: { in: scope.clubIds } });
    } else {
      return { items: [], total: 0, page, limit };
    }

    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.wardId !== undefined) {
      filters.push({ wardId: query.wardId });
    }
    if (query.classId !== undefined) {
      filters.push({ classes: { some: { id: query.classId } } });
    }
    if (query.search !== undefined && query.search !== '') {
      filters.push({
        OR: [
          { code: { contains: query.search, mode: 'insensitive' } },
          { name: { contains: query.search, mode: 'insensitive' } },
          { address: { contains: query.search, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.ClubWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [total, clubs] = await this.prisma.$transaction([
      this.prisma.club.count({ where }),
      this.prisma.club.findMany({
        where,
        include: CLUB_INCLUDE,
        orderBy: [{ name: 'asc' }, { code: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return { items: clubs.map(serializeClub), total, page, limit };
  }

  async getById(caller: AuthenticatedUser, clubId: string): Promise<Record<string, unknown>> {
    await this.scope.assertCanAccessClub(caller, clubId);
    const club = await this.prisma.club.findUnique({
      where: { id: clubId },
      include: CLUB_INCLUDE,
    });
    if (club === null) {
      throw new NotFoundException('Not found');
    }
    return serializeClub(club);
  }

  async create(caller: AuthenticatedUser, dto: CreateClubDto): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    await this.scope.assertCanAccessWard(caller, dto.wardId);
    const slots = validateScheduleSlots(dto.scheduleSlots);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateEntityCode('C');
      try {
        const created = await this.prisma.club.create({
          data: {
            wardId: dto.wardId,
            code,
            name: dto.name,
            address: dto.address,
            monthlyTuition: dto.monthlyTuition ?? null,
            scheduleSlots:
              slots === undefined || slots === null
                ? Prisma.JsonNull
                : (slots as unknown as Prisma.InputJsonValue),
            status: dto.status ?? 'ACTIVE',
          },
          include: CLUB_INCLUDE,
        });
        this.audit.record({
          userId: caller.id,
          event: 'club_created',
          success: true,
          detail: `club:${created.id} code:${created.code}`,
        });
        return serializeClub(created);
      } catch (error) {
        if (isUniqueConstraintError(error) !== null) {
          continue;
        }
        throw error;
      }
    }
    throw new ConflictException('Could not generate a unique club code');
  }

  async update(
    caller: AuthenticatedUser,
    clubId: string,
    dto: UpdateClubDto,
  ): Promise<Record<string, unknown>> {
    if (
      dto.wardId === undefined &&
      dto.name === undefined &&
      dto.address === undefined &&
      dto.monthlyTuition === undefined &&
      dto.scheduleSlots === undefined &&
      dto.status === undefined
    ) {
      throw new BadRequestException('Nothing to update');
    }
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    await this.scope.assertCanAccessClub(caller, clubId);

    if (dto.wardId !== undefined) {
      const existing = await this.prisma.club.findUniqueOrThrow({
        where: { id: clubId },
        select: { wardId: true, ward: { select: { provinceId: true } } },
      });
      if (dto.wardId !== existing.wardId) {
        await this.scope.assertCanAccessWard(caller, dto.wardId);
        const targetWard = await this.prisma.ward.findUniqueOrThrow({
          where: { id: dto.wardId },
          select: { provinceId: true },
        });
        if (targetWard.provinceId !== existing.ward.provinceId) {
          throw new BadRequestException('Cannot move a club to a ward in another province');
        }
      }
    }

    const slots = validateScheduleSlots(dto.scheduleSlots);

    try {
      const updated = await this.prisma.club.update({
        where: { id: clubId },
        data: {
          ...(dto.wardId === undefined ? {} : { wardId: dto.wardId }),
          ...(dto.name === undefined ? {} : { name: dto.name }),
          ...(dto.address === undefined ? {} : { address: dto.address }),
          ...(dto.monthlyTuition === undefined ? {} : { monthlyTuition: dto.monthlyTuition }),
          ...(slots === undefined
            ? {}
            : {
                scheduleSlots:
                  slots === null ? Prisma.JsonNull : (slots as unknown as Prisma.InputJsonValue),
              }),
          ...(dto.status === undefined ? {} : { status: dto.status }),
        },
        include: CLUB_INCLUDE,
      });
      this.audit.record({
        userId: caller.id,
        event: 'club_updated',
        success: true,
        detail: `club:${clubId}`,
      });
      return serializeClub(updated);
    } catch (error) {
      if (isUniqueConstraintError(error) !== null) {
        throw new ConflictException('Club constraint conflict');
      }
      throw error;
    }
  }

  async replace(
    caller: AuthenticatedUser,
    clubId: string,
    dto: ReplaceClubDto,
  ): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    await this.scope.assertCanAccessClub(caller, clubId);

    const existing = await this.prisma.club.findUniqueOrThrow({
      where: { id: clubId },
      select: { wardId: true, ward: { select: { provinceId: true } } },
    });
    if (dto.wardId !== existing.wardId) {
      await this.scope.assertCanAccessWard(caller, dto.wardId);
      const targetWard = await this.prisma.ward.findUniqueOrThrow({
        where: { id: dto.wardId },
        select: { provinceId: true },
      });
      if (targetWard.provinceId !== existing.ward.provinceId) {
        throw new BadRequestException('Cannot move a club to a ward in another province');
      }
    }

    const slots = validateScheduleSlots(dto.scheduleSlots);

    try {
      const updated = await this.prisma.club.update({
        where: { id: clubId },
        data: {
          wardId: dto.wardId,
          name: dto.name,
          address: dto.address,
          monthlyTuition: dto.monthlyTuition ?? null,
          scheduleSlots:
            slots === undefined || slots === null
              ? Prisma.JsonNull
              : (slots as unknown as Prisma.InputJsonValue),
          status: dto.status ?? ActivityState.ACTIVE,
        },
        include: CLUB_INCLUDE,
      });
      this.audit.record({
        userId: caller.id,
        event: 'club_updated',
        success: true,
        detail: `club:${clubId} put`,
      });
      return serializeClub(updated);
    } catch (error) {
      if (isUniqueConstraintError(error) !== null) {
        throw new ConflictException('Club constraint conflict');
      }
      throw error;
    }
  }

  async remove(
    caller: AuthenticatedUser,
    clubId: string,
  ): Promise<{ id: string; deleted: boolean }> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    await this.scope.assertCanAccessClub(caller, clubId);

    const [classes, users, instructors, exams, candidates] = await this.prisma.$transaction([
      this.prisma.class.count({ where: { clubId } }),
      this.prisma.user.count({ where: { clubId } }),
      this.prisma.instructor.count({ where: { clubId } }),
      this.prisma.beltExam.count({ where: { hostClubId: clubId } }),
      this.prisma.examCandidate.count({ where: { clubId } }),
    ]);
    if (classes > 0 || users > 0 || instructors > 0 || exams > 0 || candidates > 0) {
      throw new ConflictException(
        'Club is referenced by classes, users, instructors, or exam records',
      );
    }
    try {
      await this.prisma.club.delete({ where: { id: clubId } });
    } catch (error) {
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException('Club is in use and cannot be deleted');
      }
      throw error;
    }
    this.audit.record({
      userId: caller.id,
      event: 'club_deleted',
      success: true,
      detail: `club:${clubId}`,
    });
    return { id: clubId, deleted: true };
  }

  async assignInstructor(
    caller: AuthenticatedUser,
    clubId: string,
    dto: AssignClubInstructorDto,
  ): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    await this.scope.assertCanAccessClub(caller, clubId);

    const [targetClub, instructor] = await Promise.all([
      this.prisma.club.findUniqueOrThrow({
        where: { id: clubId },
        select: {
          id: true,
          status: true,
          scheduleSlots: true,
          ward: { select: { provinceId: true } },
          classes: {
            where: { status: { not: ClassStatus.ARCHIVED } },
            select: {
              scheduleSlots: true,
              schedules: { select: { weekday: true, startTime: true, endTime: true } },
            },
          },
        },
      }),
      this.prisma.instructor.findUnique({
        where: { id: dto.instructorId },
        select: {
          id: true,
          status: true,
          clubId: true,
          club: {
            select: {
              id: true,
              wardId: true,
              scheduleSlots: true,
              ward: { select: { provinceId: true } },
            },
          },
          person: {
            select: {
              fullName: true,
              userAccount: { select: { id: true } },
            },
          },
          clubInstructors: {
            select: {
              clubId: true,
              club: { select: { wardId: true, scheduleSlots: true } },
            },
          },
        },
      }),
    ]);

    if (instructor === null) {
      throw new NotFoundException('Not found');
    }
    if (instructor.club.ward.provinceId !== targetClub.ward.provinceId) {
      throw new NotFoundException('Not found');
    }
    if (scope.level === 'WARD') {
      const inCallerWards =
        scope.wardIds.includes(instructor.club.wardId) ||
        instructor.clubInstructors.some((ci) => scope.wardIds.includes(ci.club.wardId));
      if (!inCallerWards) {
        throw new NotFoundException('Not found');
      }
    }

    if (targetClub.status !== ActivityState.ACTIVE) {
      throw new ConflictException('Target club is paused');
    }
    if (instructor.status !== ActivityState.ACTIVE) {
      throw new ConflictException('Instructor profile is paused');
    }
    if (instructor.clubId === clubId) {
      throw new ConflictException('Instructor already belongs to this primary club');
    }
    if (instructor.clubInstructors.some((ci) => ci.clubId === clubId)) {
      throw new ConflictException('Instructor is already assigned to this club');
    }

    // Collect weekly slots of the target club (class schedules/slots, fallback to club slots).
    const targetSlots = this.collectClubWeeklySlots(targetClub.scheduleSlots, targetClub.classes);
    if (targetSlots.length > 0) {
      const existingSlots = await this.collectInstructorOtherClubSlots(
        clubId,
        instructor.person.userAccount?.id ?? null,
        instructor.club,
        instructor.clubInstructors.map((ci) => ci.club),
      );
      if (hasSlotOverlap(targetSlots, existingSlots)) {
        throw new ConflictException('Instructor has a schedule conflict with another club');
      }
    }

    try {
      const assignment = await this.prisma.clubInstructor.create({
        data: {
          clubId,
          instructorId: instructor.id,
          assignedBy: caller.id,
        },
      });
      this.audit.record({
        userId: caller.id,
        event: 'club_instructor_assigned',
        success: true,
        detail: `club:${clubId} instructor:${instructor.id}`,
      });
      return {
        id: assignment.id,
        clubId: assignment.clubId,
        instructorId: assignment.instructorId,
        fullName: instructor.person.fullName,
        assignedBy: assignment.assignedBy,
        assignedAt: assignment.assignedAt,
      };
    } catch (error) {
      if (isUniqueConstraintError(error) !== null) {
        throw new ConflictException('Instructor is already assigned to this club');
      }
      throw error;
    }
  }

  async unassignInstructor(
    caller: AuthenticatedUser,
    clubId: string,
    instructorId: string,
  ): Promise<{ clubId: string; instructorId: string; unassigned: boolean }> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    await this.scope.assertCanAccessClub(caller, clubId);

    const existing = await this.prisma.clubInstructor.findUnique({
      where: { clubId_instructorId: { clubId, instructorId } },
      select: {
        id: true,
        instructor: { select: { person: { select: { userAccount: { select: { id: true } } } } } },
      },
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }

    const instructorUserId = existing.instructor.person.userAccount?.id;
    if (instructorUserId !== undefined) {
      const [activeClasses, futureSchedules] = await this.prisma.$transaction([
        this.prisma.class.count({
          where: { clubId, instructorId: instructorUserId, status: { not: ClassStatus.ARCHIVED } },
        }),
        this.prisma.trainingSchedule.count({
          where: {
            instructorId: instructorUserId,
            class: { clubId },
            status: 'SCHEDULED',
            endsAt: { gt: new Date() },
          },
        }),
      ]);
      if (activeClasses > 0 || futureSchedules > 0) {
        throw new ConflictException(
          'Cannot unassign instructor while they own active classes or upcoming schedules in this club',
        );
      }
    }

    await this.prisma.clubInstructor.delete({ where: { id: existing.id } });
    this.audit.record({
      userId: caller.id,
      event: 'club_instructor_unassigned',
      success: true,
      detail: `club:${clubId} instructor:${instructorId}`,
    });
    return { clubId, instructorId, unassigned: true };
  }

  private collectClubWeeklySlots(
    clubScheduleSlots: unknown,
    classes: Array<{
      scheduleSlots: unknown;
      schedules: Array<{ weekday: number; startTime: Date; endTime: Date }>;
    }>,
  ): WeeklySlot[] {
    const classSlots: WeeklySlot[] = [];
    for (const cls of classes) {
      for (const s of cls.schedules) {
        classSlots.push({
          weekday: s.weekday,
          startMinutes: dateTimeToUtcMinutes(s.startTime),
          endMinutes: dateTimeToUtcMinutes(s.endTime),
        });
      }
      classSlots.push(...extractJsonSlots(cls.scheduleSlots));
    }
    return classSlots.length > 0 ? classSlots : extractJsonSlots(clubScheduleSlots);
  }

  private async collectInstructorOtherClubSlots(
    targetClubId: string,
    instructorUserId: string | null,
    primaryClub: { id: string; scheduleSlots: unknown },
    assignedClubs: Array<{ scheduleSlots: unknown }>,
  ): Promise<WeeklySlot[]> {
    const slots: WeeklySlot[] = [];
    if (primaryClub.id !== targetClubId) {
      slots.push(...extractJsonSlots(primaryClub.scheduleSlots));
    }
    for (const club of assignedClubs) {
      slots.push(...extractJsonSlots(club.scheduleSlots));
    }
    if (instructorUserId !== null) {
      const taughtClasses = await this.prisma.class.findMany({
        where: {
          instructorId: instructorUserId,
          status: { not: ClassStatus.ARCHIVED },
          OR: [{ clubId: null }, { clubId: { not: targetClubId } }],
        },
        select: {
          scheduleSlots: true,
          schedules: { select: { weekday: true, startTime: true, endTime: true } },
        },
      });
      for (const cls of taughtClasses) {
        for (const s of cls.schedules) {
          slots.push({
            weekday: s.weekday,
            startMinutes: dateTimeToUtcMinutes(s.startTime),
            endMinutes: dateTimeToUtcMinutes(s.endTime),
          });
        }
        slots.push(...extractJsonSlots(cls.scheduleSlots));
      }
    }
    return slots;
  }
}
