import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import {
  generateEntityCode,
  isForeignKeyRestrictError,
  isUniqueConstraintError,
} from './organization.helpers';
import type { CreateWardDto, ListWardsQueryDto, UpdateWardDto } from './dto/organization.dto';

const PAGE_MAX = 100;

const WARD_INCLUDE = {
  province: { select: { id: true, name: true } },
  _count: { select: { clubs: true } },
  masterWards: {
    select: {
      master: {
        select: {
          id: true,
          person: { select: { fullName: true } },
        },
      },
    },
  },
} satisfies Prisma.WardInclude;

type WardWithDetails = Prisma.WardGetPayload<{ include: typeof WARD_INCLUDE }>;

function serializeWard(ward: WardWithDetails): Record<string, unknown> {
  const responsibleMaster = ward.masterWards[0]?.master;
  return {
    id: ward.id,
    provinceId: ward.provinceId,
    provinceName: ward.province.name,
    code: ward.code,
    name: ward.name,
    address: ward.address,
    status: ward.status,
    clubCount: ward._count.clubs,
    masterId: responsibleMaster?.id ?? null,
    masterName: responsibleMaster?.person.fullName ?? null,
    createdAt: ward.createdAt,
  };
}

/**
 * Ward management (UC-07.01..UC-07.10).
 * Server-generated read-only codes (`W-...`), unique within province.
 * Writes are restricted to ADMIN (PROVINCE scope); reads are scoped by ScopeService.
 */
@Injectable()
export class WardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListWardsQueryDto,
  ): Promise<Record<string, unknown>> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, PAGE_MAX);
    const scope = await this.scope.resolve(caller);

    const filters: Prisma.WardWhereInput[] = [];
    if (scope.level === 'PROVINCE') {
      if (
        scope.provinceId !== null &&
        query.provinceId !== undefined &&
        query.provinceId !== scope.provinceId
      ) {
        return { items: [], total: 0, page, limit };
      }
      const effectiveProvinceId = scope.provinceId ?? query.provinceId;
      if (effectiveProvinceId !== undefined && effectiveProvinceId !== null) {
        filters.push({ provinceId: effectiveProvinceId });
      }
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        return { items: [], total: 0, page, limit };
      }
      if (
        scope.provinceId !== null &&
        query.provinceId !== undefined &&
        query.provinceId !== scope.provinceId
      ) {
        return { items: [], total: 0, page, limit };
      }
      filters.push({ id: { in: scope.wardIds } });
      if (scope.provinceId !== null) {
        filters.push({ provinceId: scope.provinceId });
      }
    } else {
      return { items: [], total: 0, page, limit };
    }

    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.classId !== undefined) {
      filters.push({ clubs: { some: { classes: { some: { id: query.classId } } } } });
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

    const where: Prisma.WardWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [total, wards] = await this.prisma.$transaction([
      this.prisma.ward.count({ where }),
      this.prisma.ward.findMany({
        where,
        include: WARD_INCLUDE,
        orderBy: [{ name: 'asc' }, { code: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return { items: wards.map(serializeWard), total, page, limit };
  }

  async getById(caller: AuthenticatedUser, wardId: string): Promise<Record<string, unknown>> {
    await this.scope.assertCanAccessWard(caller, wardId);
    const ward = await this.prisma.ward.findUnique({
      where: { id: wardId },
      include: WARD_INCLUDE,
    });
    if (ward === null) {
      throw new NotFoundException('Not found');
    }
    return serializeWard(ward);
  }

  async create(caller: AuthenticatedUser, dto: CreateWardDto): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE') {
      throw new NotFoundException('Not found');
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

    const address = dto.address !== undefined ? dto.address || null : null;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateEntityCode('W');
      try {
        const created = await this.prisma.ward.create({
          data: {
            provinceId,
            code,
            name: dto.name,
            address,
            status: dto.status ?? 'ACTIVE',
          },
          include: WARD_INCLUDE,
        });
        this.audit.record({
          userId: caller.id,
          event: 'ward_created',
          success: true,
          detail: `ward:${created.id} code:${created.code}`,
        });
        return serializeWard(created);
      } catch (error) {
        if (isUniqueConstraintError(error) !== null) {
          continue;
        }
        throw error;
      }
    }
    throw new ConflictException('Could not generate a unique ward code');
  }

  async update(
    caller: AuthenticatedUser,
    wardId: string,
    dto: UpdateWardDto,
  ): Promise<Record<string, unknown>> {
    if (dto.name === undefined && dto.address === undefined && dto.status === undefined) {
      throw new BadRequestException('Nothing to update');
    }
    await this.scope.assertCanAccessWard(caller, wardId);
    const updated = await this.prisma.ward.update({
      where: { id: wardId },
      data: {
        ...(dto.name === undefined ? {} : { name: dto.name }),
        ...(dto.address === undefined
          ? {}
          : { address: dto.address === null ? null : dto.address || null }),
        ...(dto.status === undefined ? {} : { status: dto.status }),
      },
      include: WARD_INCLUDE,
    });
    this.audit.record({
      userId: caller.id,
      event: 'ward_updated',
      success: true,
      detail: `ward:${wardId}`,
    });
    return serializeWard(updated);
  }

  async remove(
    caller: AuthenticatedUser,
    wardId: string,
  ): Promise<{ id: string; deleted: boolean }> {
    await this.scope.assertCanAccessWard(caller, wardId);
    const [clubs, exams, users, masterWards, guestCandidates] = await this.prisma.$transaction([
      this.prisma.club.count({ where: { wardId } }),
      this.prisma.beltExam.count({ where: { wardId } }),
      this.prisma.user.count({ where: { wardId } }),
      this.prisma.masterWard.count({ where: { wardId } }),
      this.prisma.examCandidate.count({ where: { sourceWardId: wardId } }),
    ]);
    if (clubs > 0 || exams > 0 || users > 0 || masterWards > 0 || guestCandidates > 0) {
      throw new ConflictException('Ward is referenced by clubs, exams, users, or masters');
    }
    try {
      await this.prisma.ward.delete({ where: { id: wardId } });
    } catch (error) {
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException('Ward is in use and cannot be deleted');
      }
      throw error;
    }
    this.audit.record({
      userId: caller.id,
      event: 'ward_deleted',
      success: true,
      detail: `ward:${wardId}`,
    });
    return { id: wardId, deleted: true };
  }
}
