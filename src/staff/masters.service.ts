import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ActivityState, Prisma } from '@prisma/client';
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
  CreateMasterDto,
  ListMastersQueryDto,
  SetMasterWardsDto,
  UpdateMasterDto,
} from './dto/staff.dto';

const PAGE_MAX = 100;

const MASTER_INCLUDE = {
  person: {
    select: {
      id: true,
      fullName: true,
      email: true,
      phone: true,
      address: true,
      userAccount: { select: { id: true, isActive: true, wardId: true } },
    },
  },
  province: { select: { id: true, name: true } },
  masterWards: {
    select: {
      wardId: true,
      assignedAt: true,
      ward: { select: { id: true, code: true, name: true } },
    },
    orderBy: { assignedAt: 'asc' },
  },
} satisfies Prisma.MasterInclude;

type MasterWithDetails = Prisma.MasterGetPayload<{ include: typeof MASTER_INCLUDE }>;

function serializeMaster(master: MasterWithDetails): Record<string, unknown> {
  return {
    id: master.id,
    personId: master.personId,
    provinceId: master.provinceId,
    provinceName: master.province.name,
    fullName: master.person.fullName,
    email: master.person.email,
    phone: master.person.phone,
    address: master.person.address,
    qualification: master.qualification,
    status: master.status,
    userId: master.person.userAccount?.id ?? null,
    wardIds: master.masterWards.map((mw) => mw.wardId),
    wards: master.masterWards.map((mw) => ({
      id: mw.ward.id,
      code: mw.ward.code,
      name: mw.ward.name,
      assignedAt: mw.assignedAt,
    })),
    createdAt: master.createdAt,
  };
}

/**
 * Master staff profile management (UC-12.01..UC-12.10).
 * Ward assignments live exclusively in master_wards (R5); 0 assigned wards is
 * valid and isolates WARD-scoped callers to an empty dataset. Pausing or
 * deleting a master suspends the linked user account and revokes all sessions.
 */
@Injectable()
export class MastersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
    private readonly env: EnvService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListMastersQueryDto,
  ): Promise<Record<string, unknown>> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, PAGE_MAX);
    const scope = await this.scope.resolve(caller);

    const filters: Prisma.MasterWhereInput[] = [];
    if (scope.level === 'PROVINCE') {
      if (scope.provinceId !== null) {
        filters.push({ provinceId: scope.provinceId });
      }
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        return { items: [], total: 0, page, limit };
      }
      if (scope.provinceId !== null) {
        filters.push({ provinceId: scope.provinceId });
      }
      filters.push({ masterWards: { some: { wardId: { in: scope.wardIds } } } });
    } else {
      return { items: [], total: 0, page, limit };
    }

    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.wardId !== undefined) {
      filters.push({ masterWards: { some: { wardId: query.wardId } } });
    }
    if (query.classId !== undefined) {
      filters.push({
        masterWards: {
          some: { ward: { clubs: { some: { classes: { some: { id: query.classId } } } } } },
        },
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

    const where: Prisma.MasterWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [total, masters] = await this.prisma.$transaction([
      this.prisma.master.count({ where }),
      this.prisma.master.findMany({
        where,
        include: MASTER_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return { items: masters.map(serializeMaster), total, page, limit };
  }

  async getById(caller: AuthenticatedUser, masterId: string): Promise<Record<string, unknown>> {
    const master = await this.loadScopedMaster(caller, masterId, 'read');
    return serializeMaster(master);
  }

  async create(caller: AuthenticatedUser, dto: CreateMasterDto): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE') {
      throw new ForbiddenException('Forbidden');
    }
    const provinceId = dto.provinceId ?? scope.provinceId;
    if (provinceId === null || provinceId === undefined) {
      throw new BadRequestException('provinceId is required when caller has no default province');
    }
    if (scope.provinceId !== null && provinceId !== scope.provinceId) {
      throw new NotFoundException('Not found');
    }
    const province = await this.prisma.province.findUnique({
      where: { id: provinceId },
      select: { id: true },
    });
    if (province === null) {
      throw new NotFoundException('Not found');
    }

    const normalizedPhone = validateOptionalPhone(dto.phone) ?? null;
    const wardIds = [...new Set(dto.wardIds ?? [])];
    await this.assertWardsAssignable(wardIds, provinceId);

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
        const master = await tx.master.create({
          data: {
            personId: person.id,
            provinceId,
            qualification: dto.qualification ?? null,
            status: dto.status ?? ActivityState.ACTIVE,
          },
          select: { id: true },
        });
        if (wardIds.length > 0) {
          await tx.masterWard.createMany({
            data: wardIds.map((wardId) => ({
              masterId: master.id,
              wardId,
              assignedBy: caller.id,
            })),
          });
        }
        return tx.master.findUniqueOrThrow({
          where: { id: master.id },
          include: MASTER_INCLUDE,
        });
      });
      this.audit.record({
        userId: caller.id,
        event: 'master_created',
        success: true,
        detail: `master:${created.id}`,
      });
      return serializeMaster(created);
    } catch (error) {
      this.rethrowPrismaError(error);
    }
  }

  async update(
    caller: AuthenticatedUser,
    masterId: string,
    dto: UpdateMasterDto,
  ): Promise<Record<string, unknown>> {
    if (
      dto.fullName === undefined &&
      dto.email === undefined &&
      dto.phone === undefined &&
      dto.address === undefined &&
      dto.qualification === undefined &&
      dto.wardIds === undefined &&
      dto.status === undefined
    ) {
      throw new BadRequestException('Nothing to update');
    }

    const existing = await this.loadScopedMaster(caller, masterId, 'write');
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

    const wardIds = dto.wardIds !== undefined ? [...new Set(dto.wardIds)] : undefined;
    if (wardIds !== undefined) {
      await this.assertWardsAssignable(wardIds, existing.provinceId, masterId);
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
          await tx.master.update({
            where: { id: masterId },
            data: {
              ...(dto.qualification === undefined ? {} : { qualification: dto.qualification }),
              ...(dto.status === undefined ? {} : { status: dto.status }),
            },
          });
        }

        if (wardIds !== undefined) {
          await tx.masterWard.deleteMany({ where: { masterId } });
          if (wardIds.length > 0) {
            await tx.masterWard.createMany({
              data: wardIds.map((wardId) => ({
                masterId,
                wardId,
                assignedBy: caller.id,
              })),
            });
          }
          if (freshLinkedUser !== null) {
            await tx.user.update({
              where: { id: freshLinkedUser.id },
              data: { wardId: wardIds[0] ?? null },
            });
          }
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

        return tx.master.findUniqueOrThrow({
          where: { id: masterId },
          include: MASTER_INCLUDE,
        });
      });

      this.audit.record({
        userId: caller.id,
        event: 'master_updated',
        success: true,
        detail: `master:${masterId} status:${updated.status}`,
      });
      return serializeMaster(updated);
    } catch (error) {
      this.rethrowPrismaError(error);
    }
  }

  async setWards(
    caller: AuthenticatedUser,
    masterId: string,
    dto: SetMasterWardsDto,
  ): Promise<Record<string, unknown>> {
    const existing = await this.loadScopedMaster(caller, masterId, 'write');
    const wardIds = [...new Set(dto.wardIds)];
    await this.assertWardsAssignable(wardIds, existing.provinceId, masterId);

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        await tx.masterWard.deleteMany({ where: { masterId } });
        if (wardIds.length > 0) {
          await tx.masterWard.createMany({
            data: wardIds.map((wardId) => ({
              masterId,
              wardId,
              assignedBy: caller.id,
            })),
          });
        }
        if (existing.person.userAccount !== null) {
          await tx.user.update({
            where: { id: existing.person.userAccount.id },
            data: { wardId: wardIds[0] ?? null },
          });
        }
        return tx.master.findUniqueOrThrow({
          where: { id: masterId },
          include: MASTER_INCLUDE,
        });
      });
      this.audit.record({
        userId: caller.id,
        event: 'master_wards_updated',
        success: true,
        detail: `master:${masterId} wards:${wardIds.length}`,
      });
      return serializeMaster(updated);
    } catch (error) {
      this.rethrowPrismaError(error);
    }
  }

  async remove(
    caller: AuthenticatedUser,
    masterId: string,
  ): Promise<{ id: string; deleted: boolean }> {
    const existing = await this.loadScopedMaster(caller, masterId, 'write');
    try {
      await this.prisma.$transaction(async (tx) => {
        if (existing.person.userAccount !== null) {
          await suspendLinkedUserTx(tx, existing.person.userAccount.id, true);
        }
        await tx.master.delete({ where: { id: masterId } });
      });
    } catch (error) {
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException('Master profile is in use and cannot be deleted');
      }
      throw error;
    }
    this.audit.record({
      userId: caller.id,
      event: 'master_deleted',
      success: true,
      detail: `master:${masterId}`,
    });
    return { id: masterId, deleted: true };
  }

  private async loadScopedMaster(
    caller: AuthenticatedUser,
    masterId: string,
    mode: 'read' | 'write',
  ): Promise<MasterWithDetails> {
    const scope = await this.scope.resolve(caller);
    if (mode === 'write' && scope.level !== 'PROVINCE') {
      throw new ForbiddenException('Forbidden');
    }
    if (mode === 'read' && scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new NotFoundException('Not found');
    }
    if (scope.level === 'WARD' && scope.wardIds.length === 0) {
      throw new NotFoundException('Not found');
    }

    const master = await this.prisma.master.findUnique({
      where: { id: masterId },
      include: MASTER_INCLUDE,
    });
    if (master === null) {
      throw new NotFoundException('Not found');
    }
    if (scope.provinceId !== null && master.provinceId !== scope.provinceId) {
      throw new NotFoundException('Not found');
    }
    if (
      scope.level === 'WARD' &&
      !master.masterWards.some((mw) => scope.wardIds.includes(mw.wardId))
    ) {
      throw new NotFoundException('Not found');
    }
    return master;
  }

  private async assertWardsAssignable(
    wardIds: string[],
    provinceId: string,
    currentMasterId?: string,
  ): Promise<void> {
    if (wardIds.length === 0) {
      return;
    }
    const wards = await this.prisma.ward.findMany({
      where: { id: { in: wardIds } },
      select: { id: true, provinceId: true },
    });
    if (wards.length !== wardIds.length || wards.some((w) => w.provinceId !== provinceId)) {
      throw new NotFoundException('Not found');
    }
    const conflicts = await this.prisma.masterWard.count({
      where: {
        wardId: { in: wardIds },
        ...(currentMasterId === undefined ? {} : { masterId: { not: currentMasterId } }),
      },
    });
    if (conflicts > 0) {
      throw new ConflictException('One or more wards are already assigned to another master');
    }
  }

  private rethrowPrismaError(error: unknown): never {
    const unique = isUniqueConstraintError(error);
    if (unique !== null) {
      const target = String(unique.meta?.target ?? '');
      if (target.includes('ward_id')) {
        throw new ConflictException('One or more wards are already assigned to another master');
      }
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
