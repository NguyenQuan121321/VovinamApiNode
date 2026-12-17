import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ScopeService } from '../auth/scope/scope.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ListProvincesQueryDto } from './dto/organization.dto';

const PAGE_MAX = 100;

/**
 * Read-only reference listing for provinces (R2 gap resolution).
 * Scoped callers only see their own province; province creation/mutation stays
 * a seed/migration concern.
 */
@Injectable()
export class ProvincesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListProvincesQueryDto,
  ): Promise<Record<string, unknown>> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, PAGE_MAX);
    const scope = await this.scope.resolve(caller);

    const filters: Prisma.ProvinceWhereInput[] = [];
    if (scope.provinceId !== null) {
      filters.push({ id: scope.provinceId });
    } else if (scope.level !== 'PROVINCE') {
      return { items: [], total: 0, page, limit };
    }

    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.search !== undefined && query.search !== '') {
      filters.push({
        OR: [
          { code: { contains: query.search, mode: 'insensitive' } },
          { name: { contains: query.search, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.ProvinceWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [total, provinces] = await this.prisma.$transaction([
      this.prisma.province.count({ where }),
      this.prisma.province.findMany({
        where,
        include: { _count: { select: { wards: true, venues: true } } },
        orderBy: [{ name: 'asc' }, { code: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      items: provinces.map((province) => ({
        id: province.id,
        code: province.code,
        name: province.name,
        status: province.status,
        wardCount: province._count.wards,
        venueCount: province._count.venues,
        createdAt: province.createdAt,
      })),
      total,
      page,
      limit,
    };
  }
}
