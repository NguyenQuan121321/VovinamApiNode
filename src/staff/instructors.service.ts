import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ActivityState, ClassStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EnvService } from '../config/env.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import {
  isForeignKeyRestrictError,
  isUniqueConstraintError,
} from '../organization/organization.helpers';
import {
  assertPhoneCapForPerson,
  suspendLinkedUserTx,
  validateOptionalPhone,
} from './staff-session.helper';
import type {
  CreateInstructorDto,
  ListInstructorsQueryDto,
  UpdateInstructorDto,
} from './dto/staff.dto';

const PAGE_MAX = 100;

const INSTRUCTOR_INCLUDE = {
  person: {
    select: {
      id: true,
      fullName: true,
      email: true,
      phone: true,
      address: true,
      userAccount: { select: { id: true, isActive: true } },
    },
  },
  club: {
    select: {
      id: true,
      code: true,
      name: true,
      wardId: true,
      ward: { select: { id: true, name: true, provinceId: true } },
    },
  },
  clubInstructors: {
    select: {
      id: true,
      clubId: true,
      assignedAt: true,
      club: { select: { id: true, code: true, name: true, wardId: true } },
    },
    orderBy: { assignedAt: 'asc' },
  },
} satisfies Prisma.InstructorInclude;

type InstructorWithDetails = Prisma.InstructorGetPayload<{ include: typeof INSTRUCTOR_INCLUDE }>;

function serializeInstructor(inst: InstructorWithDetails): Record<string, unknown> {
  return {
    id: inst.id,
    personId: inst.personId,
    clubId: inst.clubId,
    clubCode: inst.club.code,
    clubName: inst.club.name,
    wardId: inst.club.wardId,
    wardName: inst.club.ward.name,
    provinceId: inst.club.ward.provinceId,
    fullName: inst.person.fullName,
    email: inst.person.email,
    phone: inst.person.phone,
    address: inst.person.address,
    qualification: inst.qualification,
    status: inst.status,
    userId: inst.person.userAccount?.id ?? null,
    assignedClubIds: inst.clubInstructors.map((ci) => ci.clubId),
    assignedClubs: inst.clubInstructors.map((ci) => ({
      id: ci.club.id,
      code: ci.club.code,
      name: ci.club.name,
      wardId: ci.club.wardId,
      assignedAt: ci.assignedAt,
    })),
    createdAt: inst.createdAt,
  };
}

/**
 * Instructor staff profile management (UC-13.01..UC-13.10).
 * Email is optional if no login account is provisioned yet; `personId` and
 * origin `clubId` are immutable once created. Pausing or deleting an
 * instructor suspends the linked user account and revokes active sessions.
 */
@Injectable()
export class InstructorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
    private readonly env: EnvService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListInstructorsQueryDto,
  ): Promise<Record<string, unknown>> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, PAGE_MAX);
    const scope = await this.scope.resolve(caller);

    const filters: Prisma.InstructorWhereInput[] = [];
    if (scope.level === 'PROVINCE') {
      if (scope.provinceId !== null) {
        filters.push({ club: { ward: { provinceId: scope.provinceId } } });
      }
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        return { items: [], total: 0, page, limit };
      }
      if (scope.provinceId !== null) {
        filters.push({ club: { ward: { provinceId: scope.provinceId } } });
      }
      filters.push({
        OR: [
          { club: { wardId: { in: scope.wardIds } } },
          { clubInstructors: { some: { club: { wardId: { in: scope.wardIds } } } } },
        ],
      });
    } else {
      return { items: [], total: 0, page, limit };
    }

    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.clubId !== undefined) {
      filters.push({
        OR: [{ clubId: query.clubId }, { clubInstructors: { some: { clubId: query.clubId } } }],
      });
    }
    if (query.wardId !== undefined) {
      filters.push({
        OR: [
          { club: { wardId: query.wardId } },
          { clubInstructors: { some: { club: { wardId: query.wardId } } } },
        ],
      });
    }
    if (query.classId !== undefined) {
      filters.push({
        person: { userAccount: { taughtClasses: { some: { id: query.classId } } } },
      });
    }
    if (query.search !== undefined && query.search !== '') {
      filters.push({
        OR: [
          { qualification: { contains: query.search, mode: 'insensitive' } },
          { person: { fullName: { contains: query.search, mode: 'insensitive' } } },
          { person: { email: { contains: query.search, mode: 'insensitive' } } },
          { person: { phone: { contains: query.search, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.InstructorWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [total, instructors] = await this.prisma.$transaction([
      this.prisma.instructor.count({ where }),
      this.prisma.instructor.findMany({
        where,
        include: INSTRUCTOR_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return { items: instructors.map(serializeInstructor), total, page, limit };
  }

  async getById(caller: AuthenticatedUser, instructorId: string): Promise<Record<string, unknown>> {
    const instructor = await this.loadScopedInstructor(caller, instructorId, 'read');
    return serializeInstructor(instructor);
  }

  async create(
    caller: AuthenticatedUser,
    dto: CreateInstructorDto,
  ): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    await this.scope.assertCanAccessClub(caller, dto.clubId);
    const normalizedPhone = validateOptionalPhone(dto.phone) ?? null;

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const person = await tx.person.create({
          data: {
            fullName: dto.fullName,
            email: dto.email ?? null,
            phone: normalizedPhone,
            address: dto.address ?? null,
          },
          select: { id: true },
        });
        const instructor = await tx.instructor.create({
          data: {
            personId: person.id,
            clubId: dto.clubId,
            qualification: dto.qualification ?? null,
            status: dto.status ?? ActivityState.ACTIVE,
          },
          select: { id: true },
        });
        return tx.instructor.findUniqueOrThrow({
          where: { id: instructor.id },
          include: INSTRUCTOR_INCLUDE,
        });
      });
      this.audit.record({
        userId: caller.id,
        event: 'instructor_created',
        success: true,
        detail: `instructor:${created.id} club:${created.clubId}`,
      });
      return serializeInstructor(created);
    } catch (error) {
      this.rethrowPrismaError(error);
    }
  }

  async update(
    caller: AuthenticatedUser,
    instructorId: string,
    dto: UpdateInstructorDto,
  ): Promise<Record<string, unknown>> {
    if (
      dto.fullName === undefined &&
      dto.email === undefined &&
      dto.phone === undefined &&
      dto.address === undefined &&
      dto.qualification === undefined &&
      dto.status === undefined
    ) {
      throw new BadRequestException('Nothing to update');
    }

    const existing = await this.loadScopedInstructor(caller, instructorId, 'update');
    const linkedUser = existing.person.userAccount;
    if (dto.email === null && linkedUser !== null) {
      throw new BadRequestException('Cannot clear email on a profile linked to a login account');
    }
    const normalizedPhone = validateOptionalPhone(dto.phone);
    if (
      typeof normalizedPhone === 'string' &&
      normalizedPhone !== existing.person.phone &&
      linkedUser !== null &&
      linkedUser.isActive
    ) {
      await assertPhoneCapForPerson(
        this.prisma,
        this.env.authMaxAccountsPerPhone,
        normalizedPhone,
        existing.personId,
      );
    }

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const txUserRepo = tx.user as unknown as {
          findUnique?: (args: {
            where: { personId: string };
            select: { id: true };
          }) => Promise<{ id: string } | null>;
        };
        const freshLinkedUser =
          typeof txUserRepo?.findUnique === 'function'
            ? await txUserRepo.findUnique({
                where: { personId: existing.personId },
                select: { id: true },
              })
            : linkedUser;
        if (
          dto.fullName !== undefined ||
          dto.email !== undefined ||
          normalizedPhone !== undefined ||
          dto.address !== undefined
        ) {
          await tx.person.update({
            where: { id: existing.personId },
            data: {
              ...(dto.fullName === undefined ? {} : { fullName: dto.fullName }),
              ...(dto.email === undefined ? {} : { email: dto.email }),
              ...(normalizedPhone === undefined ? {} : { phone: normalizedPhone }),
              ...(dto.address === undefined ? {} : { address: dto.address }),
            },
          });
        }

        if (dto.qualification !== undefined || dto.status !== undefined) {
          await tx.instructor.update({
            where: { id: instructorId },
            data: {
              ...(dto.qualification === undefined ? {} : { qualification: dto.qualification }),
              ...(dto.status === undefined ? {} : { status: dto.status }),
            },
          });
        }

        if (typeof dto.email === 'string' && freshLinkedUser !== null) {
          await tx.user.update({
            where: { id: freshLinkedUser.id },
            data: { email: dto.email },
          });
        }

        if (dto.status === ActivityState.PAUSED && freshLinkedUser !== null) {
          await suspendLinkedUserTx(tx, freshLinkedUser.id);
        }

        return tx.instructor.findUniqueOrThrow({
          where: { id: instructorId },
          include: INSTRUCTOR_INCLUDE,
        });
      });

      this.audit.record({
        userId: caller.id,
        event: 'instructor_updated',
        success: true,
        detail: `instructor:${instructorId} status:${updated.status}`,
      });
      return serializeInstructor(updated);
    } catch (error) {
      this.rethrowPrismaError(error);
    }
  }

  async remove(
    caller: AuthenticatedUser,
    instructorId: string,
  ): Promise<{ id: string; deleted: boolean }> {
    const existing = await this.loadScopedInstructor(caller, instructorId, 'delete');
    const linkedUserId = existing.person.userAccount?.id;
    if (linkedUserId !== undefined) {
      const [activeClasses, futureSchedules] = await this.prisma.$transaction([
        this.prisma.class.count({
          where: { instructorId: linkedUserId, status: { not: ClassStatus.ARCHIVED } },
        }),
        this.prisma.trainingSchedule.count({
          where: {
            instructorId: linkedUserId,
            status: 'SCHEDULED',
            endsAt: { gt: new Date() },
          },
        }),
      ]);
      if (activeClasses > 0 || futureSchedules > 0) {
        throw new ConflictException(
          'Cannot delete instructor while they own active classes or upcoming schedules',
        );
      }
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        if (linkedUserId !== undefined) {
          await suspendLinkedUserTx(tx, linkedUserId);
        }
        await tx.instructor.delete({ where: { id: instructorId } });
      });
    } catch (error) {
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException('Instructor profile is in use and cannot be deleted');
      }
      throw error;
    }

    this.audit.record({
      userId: caller.id,
      event: 'instructor_deleted',
      success: true,
      detail: `instructor:${instructorId}`,
    });
    return { id: instructorId, deleted: true };
  }

  private async loadScopedInstructor(
    caller: AuthenticatedUser,
    instructorId: string,
    mode: 'read' | 'update' | 'delete',
  ): Promise<InstructorWithDetails> {
    const scope = await this.scope.resolve(caller);
    if (mode === 'delete' && scope.level !== 'PROVINCE') {
      throw new ForbiddenException('Forbidden');
    }
    if (mode === 'update' && scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    if (mode === 'read' && scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new NotFoundException('Not found');
    }
    if (scope.level === 'WARD' && scope.wardIds.length === 0) {
      throw new NotFoundException('Not found');
    }

    const instructor = await this.prisma.instructor.findUnique({
      where: { id: instructorId },
      include: INSTRUCTOR_INCLUDE,
    });
    if (instructor === null) {
      throw new NotFoundException('Not found');
    }
    if (scope.provinceId !== null && instructor.club.ward.provinceId !== scope.provinceId) {
      throw new NotFoundException('Not found');
    }
    if (scope.level === 'WARD') {
      const inWards =
        mode === 'update'
          ? scope.wardIds.includes(instructor.club.wardId)
          : scope.wardIds.includes(instructor.club.wardId) ||
            instructor.clubInstructors.some((ci) => scope.wardIds.includes(ci.club.wardId));
      if (!inWards) {
        throw new NotFoundException('Not found');
      }
    }
    return instructor;
  }

  private rethrowPrismaError(error: unknown): never {
    const unique = isUniqueConstraintError(error);
    if (unique !== null) {
      const target = String(unique.meta?.target ?? '');
      if (target.includes('email')) {
        throw new ConflictException('Email already exists');
      }
      throw new ConflictException('Unique constraint violated');
    }
    if (isForeignKeyRestrictError(error)) {
      throw new ConflictException('Referenced record is in use');
    }
    throw error;
  }
}
