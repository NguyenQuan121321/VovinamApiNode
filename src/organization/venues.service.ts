import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import {
  isForeignKeyRestrictError,
  isUniqueConstraintError,
  normalizeLocationKey,
} from './organization.helpers';
import type { CreateVenueDto, ListVenuesQueryDto, UpdateVenueDto } from './dto/organization.dto';

const PAGE_MAX = 100;

const VENUE_INCLUDE = {
  province: { select: { id: true, name: true } },
  _count: { select: { classes: true, trainingSchedules: true } },
} satisfies Prisma.VenueInclude;

type VenueWithDetails = Prisma.VenueGetPayload<{ include: typeof VENUE_INCLUDE }>;

function serializeVenue(venue: VenueWithDetails): Record<string, unknown> {
  return {
    id: venue.id,
    provinceId: venue.provinceId,
    provinceName: venue.province.name,
    name: venue.name,
    locationKey: venue.locationKey,
    address: venue.address,
    status: venue.status,
    classCount: venue._count.classes,
    scheduleCount: venue._count.trainingSchedules,
    createdAt: venue.createdAt,
  };
}

/**
 * Training venue management (R2 gap resolution).
 * Venues are scoped by provinceId so classes.defaultVenueId and
 * training_schedules.venueId can be managed via API.
 */
@Injectable()
export class VenuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListVenuesQueryDto,
  ): Promise<Record<string, unknown>> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, PAGE_MAX);
    const scope = await this.scope.resolve(caller);

    const filters: Prisma.VenueWhereInput[] = [];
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
    } else {
      if (scope.level === 'WARD' && scope.wardIds.length === 0) {
        return { items: [], total: 0, page, limit };
      }
      if (scope.provinceId === null) {
        return { items: [], total: 0, page, limit };
      }
      if (query.provinceId !== undefined && query.provinceId !== scope.provinceId) {
        return { items: [], total: 0, page, limit };
      }
      filters.push({ provinceId: scope.provinceId });
    }

    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.search !== undefined && query.search !== '') {
      filters.push({
        OR: [
          { name: { contains: query.search, mode: 'insensitive' } },
          { locationKey: { contains: query.search, mode: 'insensitive' } },
          { address: { contains: query.search, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.VenueWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [total, venues] = await this.prisma.$transaction([
      this.prisma.venue.count({ where }),
      this.prisma.venue.findMany({
        where,
        include: VENUE_INCLUDE,
        orderBy: [{ name: 'asc' }, { locationKey: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return { items: venues.map(serializeVenue), total, page, limit };
  }

  async getById(caller: AuthenticatedUser, venueId: string): Promise<Record<string, unknown>> {
    const venue = await this.assertAccessibleVenue(caller, venueId);
    return serializeVenue(venue);
  }

  async create(caller: AuthenticatedUser, dto: CreateVenueDto): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    if (scope.level === 'WARD' && scope.wardIds.length === 0) {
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

    const locationKey = normalizeLocationKey(dto.locationKey ?? dto.name);
    if (locationKey === '') {
      throw new BadRequestException('locationKey cannot be empty');
    }
    const address = dto.address !== undefined ? dto.address || null : null;

    try {
      const created = await this.prisma.venue.create({
        data: {
          provinceId,
          name: dto.name,
          locationKey,
          address,
          status: dto.status ?? 'ACTIVE',
        },
        include: VENUE_INCLUDE,
      });
      this.audit.record({
        userId: caller.id,
        event: 'venue_created',
        success: true,
        detail: `venue:${created.id} key:${created.locationKey}`,
      });
      return serializeVenue(created);
    } catch (error) {
      if (isUniqueConstraintError(error) !== null) {
        throw new ConflictException(
          'A venue with this locationKey already exists in this province',
        );
      }
      throw error;
    }
  }

  async update(
    caller: AuthenticatedUser,
    venueId: string,
    dto: UpdateVenueDto,
  ): Promise<Record<string, unknown>> {
    if (
      dto.name === undefined &&
      dto.locationKey === undefined &&
      dto.address === undefined &&
      dto.status === undefined
    ) {
      throw new BadRequestException('Nothing to update');
    }
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE' && scope.level !== 'WARD') {
      throw new ForbiddenException('Forbidden');
    }
    if (scope.level === 'WARD' && scope.wardIds.length === 0) {
      throw new NotFoundException('Not found');
    }
    await this.assertAccessibleVenue(caller, venueId, scope);

    let normalizedKey: string | undefined;
    if (dto.locationKey !== undefined) {
      normalizedKey = normalizeLocationKey(dto.locationKey);
      if (normalizedKey === '') {
        throw new BadRequestException('locationKey cannot be empty');
      }
    }

    try {
      const updated = await this.prisma.venue.update({
        where: { id: venueId },
        data: {
          ...(dto.name === undefined ? {} : { name: dto.name }),
          ...(normalizedKey === undefined ? {} : { locationKey: normalizedKey }),
          ...(dto.address === undefined
            ? {}
            : { address: dto.address === null ? null : dto.address || null }),
          ...(dto.status === undefined ? {} : { status: dto.status }),
        },
        include: VENUE_INCLUDE,
      });
      this.audit.record({
        userId: caller.id,
        event: 'venue_updated',
        success: true,
        detail: `venue:${venueId}`,
      });
      return serializeVenue(updated);
    } catch (error) {
      if (isUniqueConstraintError(error) !== null) {
        throw new ConflictException(
          'A venue with this locationKey already exists in this province',
        );
      }
      throw error;
    }
  }

  async remove(
    caller: AuthenticatedUser,
    venueId: string,
  ): Promise<{ id: string; deleted: boolean }> {
    const scope = await this.scope.resolve(caller);
    if (scope.level !== 'PROVINCE') {
      throw new ForbiddenException('Forbidden');
    }
    await this.assertAccessibleVenue(caller, venueId, scope);

    const [classes, schedules] = await this.prisma.$transaction([
      this.prisma.class.count({ where: { defaultVenueId: venueId } }),
      this.prisma.trainingSchedule.count({ where: { venueId } }),
    ]);
    if (classes > 0 || schedules > 0) {
      throw new ConflictException('Venue is referenced by classes or training schedules');
    }
    try {
      await this.prisma.venue.delete({ where: { id: venueId } });
    } catch (error) {
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException('Venue is in use and cannot be deleted');
      }
      throw error;
    }
    this.audit.record({
      userId: caller.id,
      event: 'venue_deleted',
      success: true,
      detail: `venue:${venueId}`,
    });
    return { id: venueId, deleted: true };
  }

  private async assertAccessibleVenue(
    caller: AuthenticatedUser,
    venueId: string,
    resolvedScope?: Awaited<ReturnType<ScopeService['resolve']>>,
  ): Promise<VenueWithDetails> {
    const venue = await this.prisma.venue.findUnique({
      where: { id: venueId },
      include: VENUE_INCLUDE,
    });
    if (venue === null) {
      throw new NotFoundException('Not found');
    }
    const scope = resolvedScope ?? (await this.scope.resolve(caller));
    if (scope.level === 'WARD' && scope.wardIds.length === 0) {
      throw new NotFoundException('Not found');
    }
    if (scope.level !== 'PROVINCE' && scope.provinceId === null) {
      throw new NotFoundException('Not found');
    }
    if (scope.provinceId !== null && venue.provinceId !== scope.provinceId) {
      throw new NotFoundException('Not found');
    }
    return venue;
  }
}
