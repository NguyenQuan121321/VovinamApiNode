import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BeltRankGroup, Prisma, type BeltRank } from '@prisma/client';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateBeltRankDto, ListBeltRanksQueryDto, UpdateBeltRankDto } from './dto/belts.dto';

/** Maps the two unique constraints (code, orderIndex) to distinct 409 messages. */
function mapRankConflict(error: unknown): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    const target = (error.meta as { target?: string[] } | undefined)?.target ?? [];
    if (target.includes('orderIndex') || target.includes('order_index')) {
      return new ConflictException('Order index already exists');
    }
    return new ConflictException('Belt rank code already exists');
  }
  return error;
}

function isForeignKeyRestrictError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
    return true;
  }
  if (error instanceof Prisma.PrismaClientUnknownRequestError) {
    return error.message.includes('23001') || error.message.includes('23503');
  }
  return false;
}

function serializeBeltRank(rank: BeltRank): Record<string, unknown> {
  return {
    id: rank.id,
    code: rank.code,
    name: rank.name,
    rankGroup: rank.rankGroup,
    orderIndex: rank.orderIndex,
    level: rank.orderIndex,
    color: rank.color,
    description: rank.description,
    isActive: rank.isActive,
    status: rank.isActive ? 'ACTIVE' : 'PAUSED',
  };
}

/**
 * Belt ranks (plan sections 6, 8, UC-20.01..UC-20.08): seeded catalog, admin/master-editable,
 * readable by any authenticated role with ranks:V.
 */
@Injectable()
export class BeltsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  async list(query: ListBeltRanksQueryDto = {}): Promise<Array<Record<string, unknown>>> {
    const filters: Prisma.BeltRankWhereInput[] = [];
    if (query.status !== undefined) {
      filters.push({ isActive: query.status === 'ACTIVE' });
    }
    if (query.rankGroup !== undefined) {
      filters.push({ rankGroup: query.rankGroup });
    }
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { code: { contains: term, mode: 'insensitive' } },
          { name: { contains: term, mode: 'insensitive' } },
          { description: { contains: term, mode: 'insensitive' } },
        ],
      });
    }
    const where: Prisma.BeltRankWhereInput = filters.length > 0 ? { AND: filters } : {};
    const ranks = await this.prisma.beltRank.findMany({
      where,
      orderBy: { orderIndex: 'asc' },
    });
    return ranks.map(serializeBeltRank);
  }

  async getById(rankId: number): Promise<Record<string, unknown>> {
    const rank = await this.prisma.beltRank.findUnique({ where: { id: rankId } });
    if (rank === null) {
      throw new NotFoundException('Not found');
    }
    return serializeBeltRank(rank);
  }

  async create(
    dto: CreateBeltRankDto,
    caller?: AuthenticatedUser,
  ): Promise<Record<string, unknown>> {
    await this.assertCatalogWriteScope(caller);
    const orderIndex = this.resolveOrderIndex(dto.orderIndex, dto.level, true);
    const isActive = this.resolveIsActive(dto.isActive, dto.status) ?? true;
    const rankGroup = dto.rankGroup ?? BeltRankGroup.LAM;
    const code = (dto.code ?? `${rankGroup}_${orderIndex}`).trim();
    if (code.length < 2 || code.length > 30) {
      throw new BadRequestException('Invalid belt rank code');
    }
    const name = dto.name.trim();
    if (name.length < 2) {
      throw new BadRequestException('Belt rank name is too short');
    }

    try {
      const rank = await this.prisma.beltRank.create({
        data: {
          code,
          name,
          rankGroup,
          orderIndex,
          color: dto.color?.trim() ?? null,
          description: dto.description?.trim() ?? null,
          isActive,
        },
      });
      this.audit.record({
        ...(caller !== undefined ? { userId: caller.id } : {}),
        event: 'belt_rank_created',
        success: true,
        detail: `belt_rank:${rank.id} code:${rank.code}`,
      });
      return serializeBeltRank(rank);
    } catch (error) {
      throw mapRankConflict(error);
    }
  }

  async update(
    rankId: number,
    dto: UpdateBeltRankDto,
    caller?: AuthenticatedUser,
  ): Promise<Record<string, unknown>> {
    await this.assertCatalogWriteScope(caller);
    const existing = await this.prisma.beltRank.findUnique({ where: { id: rankId } });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }

    const nextOrder = this.resolveOrderIndex(dto.orderIndex, dto.level, false);
    const nextIsActive = this.resolveIsActive(dto.isActive, dto.status);

    if (nextOrder !== undefined && nextOrder !== existing.orderIndex) {
      const inUse = await this.isRankInUse(rankId);
      if (inUse) {
        throw new ConflictException('Cannot change belt rank level while it is in use');
      }
    }

    const data: Prisma.BeltRankUpdateInput = {};
    if (dto.code !== undefined) {
      const trimmedCode = dto.code.trim();
      if (trimmedCode.length < 2 || trimmedCode.length > 30) {
        throw new BadRequestException('Invalid belt rank code');
      }
      data.code = trimmedCode;
    }
    if (dto.name !== undefined) {
      const trimmed = dto.name.trim();
      if (trimmed.length < 2) {
        throw new BadRequestException('Belt rank name is too short');
      }
      data.name = trimmed;
    }
    if (dto.rankGroup !== undefined) data.rankGroup = dto.rankGroup;
    if (nextOrder !== undefined) data.orderIndex = nextOrder;
    if (dto.color !== undefined) data.color = dto.color.trim();
    if (dto.description !== undefined) data.description = dto.description.trim();
    if (nextIsActive !== undefined) data.isActive = nextIsActive;

    try {
      const rank = await this.prisma.beltRank.update({ where: { id: rankId }, data });
      this.audit.record({
        ...(caller !== undefined ? { userId: caller.id } : {}),
        event: 'belt_rank_updated',
        success: true,
        detail: `belt_rank:${rankId}`,
      });
      return serializeBeltRank(rank);
    } catch (error) {
      throw mapRankConflict(error);
    }
  }

  async remove(rankId: number, caller?: AuthenticatedUser): Promise<{ id: number; deleted: true }> {
    await this.assertProvinceDeleteScope(caller);
    const existing = await this.prisma.beltRank.findUnique({ where: { id: rankId } });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        if (await this.isRankInUse(rankId, tx)) {
          throw new ConflictException(
            'Cannot delete belt rank because it is referenced by existing records',
          );
        }
        await tx.beltRank.delete({ where: { id: rankId } });
      });
    } catch (error) {
      if (error instanceof ConflictException) {
        throw error;
      }
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException(
          'Cannot delete belt rank because it is referenced by existing records',
        );
      }
      throw error;
    }
    this.audit.record({
      ...(caller !== undefined ? { userId: caller.id } : {}),
      event: 'belt_rank_deleted',
      success: true,
      detail: `belt_rank:${rankId} code:${existing.code}`,
    });
    return { id: rankId, deleted: true };
  }

  private async assertCatalogWriteScope(caller?: AuthenticatedUser): Promise<void> {
    if (caller === undefined) {
      return;
    }
    const scope = await this.scope.resolve(caller);
    const allowed =
      scope.level === 'PROVINCE' || (scope.level === 'WARD' && scope.wardIds.length > 0);
    if (!allowed) {
      throw new ForbiddenException(
        'Only PROVINCE admins or ward-assigned masters can manage belt ranks',
      );
    }
  }

  private async assertProvinceDeleteScope(caller?: AuthenticatedUser): Promise<void> {
    if (caller === undefined) {
      return;
    }
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE') {
      throw new ForbiddenException('Only PROVINCE admins can delete belt ranks');
    }
  }

  private resolveOrderIndex(
    orderIndex: number | undefined,
    level: number | undefined,
    required: true,
  ): number;
  private resolveOrderIndex(
    orderIndex: number | undefined,
    level: number | undefined,
    required: false,
  ): number | undefined;
  private resolveOrderIndex(
    orderIndex: number | undefined,
    level: number | undefined,
    required: boolean,
  ): number | undefined {
    if (orderIndex !== undefined && level !== undefined && orderIndex !== level) {
      throw new BadRequestException('orderIndex and level must match when both are provided');
    }
    const resolved = orderIndex ?? level;
    if (required && resolved === undefined) {
      throw new BadRequestException('orderIndex or level is required');
    }
    return resolved;
  }

  private resolveIsActive(
    isActive: boolean | undefined,
    status: 'ACTIVE' | 'PAUSED' | undefined,
  ): boolean | undefined {
    if (isActive !== undefined && status !== undefined) {
      const fromStatus = status === 'ACTIVE';
      if (isActive !== fromStatus) {
        throw new BadRequestException('isActive and status contradict each other');
      }
    }
    if (isActive !== undefined) {
      return isActive;
    }
    if (status !== undefined) {
      return status === 'ACTIVE';
    }
    return undefined;
  }

  private async isRankInUse(
    rankId: number,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<boolean> {
    const [students, exams, registrations, candidates, proposals, history] = await Promise.all([
      db.studentProfile.count({ where: { currentBeltRankId: rankId } }),
      db.beltExam.count({ where: { targetRankId: rankId } }),
      db.examRegistration.count({
        where: { OR: [{ currentRankId: rankId }, { targetRankId: rankId }] },
      }),
      db.examCandidate.count({ where: { targetRankId: rankId } }),
      db.promotionProposal.count({ where: { proposedRankId: rankId } }),
      db.beltHistory.count({ where: { rankId } }),
    ]);
    return students + exams + registrations + candidates + proposals + history > 0;
  }
}
