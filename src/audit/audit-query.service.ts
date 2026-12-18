import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { SECURITY_AUTH_EVENT_LIST } from '../auth/audit/audit-sanitizer';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService } from '../auth/scope/scope.service';
import { addDaysToYmd, vietnamDateTimeToUtc } from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';
import type { ListAuditQueryDto } from './dto/audit.dto';

/**
 * Scoped audit log query service (`UC-37.01`..`UC-37.05`, `API-133`..`API-134`):
 * - `ADMIN` (`PROVINCE`): sees audit entries within their province.
 * - `MASTER` (`WARD`): sees only non-security domain entries for their assigned
 *   wards/clubs/classes (0 wards -> empty dataset).
 * - `INSTRUCTOR` (`ASSIGNED`): sees only non-security domain entries for their
 *   assigned classes or own actions.
 * - Never exposes caller IP addresses on `/audit`.
 */
@Injectable()
export class AuditQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListAuditQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const scopeWhere = await this.buildScopeWhere(caller);
    const filters: Prisma.AuditLogWhereInput[] = [scopeWhere];

    const eventFilter = query.event?.trim() ?? query.action?.trim();
    if (eventFilter !== undefined && eventFilter.length > 0) {
      filters.push({ event: eventFilter });
    }
    if (query.entityType !== undefined && query.entityType.trim().length > 0) {
      filters.push({ entityType: query.entityType.trim() });
    }
    if (query.entityId !== undefined) {
      filters.push({ entityId: query.entityId });
    }
    if (query.actorId !== undefined) {
      filters.push({ userId: query.actorId });
    }
    if (query.success !== undefined) {
      filters.push({ success: query.success });
    }
    if (query.from !== undefined) {
      filters.push({ createdAt: { gte: vietnamDateTimeToUtc(query.from, '00:00') } });
    }
    if (query.to !== undefined) {
      filters.push({
        createdAt: { lt: vietnamDateTimeToUtc(addDaysToYmd(query.to, 1), '00:00') },
      });
    }
    const search = query.search?.trim();
    if (search !== undefined && search.length > 0) {
      filters.push({
        OR: [
          { event: { contains: search, mode: 'insensitive' } },
          { actorName: { contains: search, mode: 'insensitive' } },
          { detail: { contains: search, mode: 'insensitive' } },
          { reason: { contains: search, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.AuditLogWhereInput = filters.length === 1 ? scopeWhere : { AND: filters };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      items: rows.map((row) => this.serialize(row)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getById(caller: AuthenticatedUser, id: string): Promise<Record<string, unknown>> {
    const scopeWhere = await this.buildScopeWhere(caller);
    const row = await this.prisma.auditLog.findFirst({
      where: { AND: [{ eventId: id }, scopeWhere] },
    });
    if (row === null) {
      throw new NotFoundException('Not found');
    }
    return this.serialize(row);
  }

  async listForExport(
    caller: AuthenticatedUser,
    limit: number,
  ): Promise<Array<Record<string, unknown>>> {
    const scopeWhere = await this.buildScopeWhere(caller);
    const rows = await this.prisma.auditLog.findMany({
      where: scopeWhere,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    return rows.map((row) => this.serialize(row));
  }

  async buildScopeWhere(caller: AuthenticatedUser): Promise<Prisma.AuditLogWhereInput> {
    const callerScope = await this.scope.resolve(caller);
    if (callerScope.level === 'PROVINCE') {
      if (callerScope.provinceId === null) {
        return {};
      }
      return {
        OR: [
          { provinceId: callerScope.provinceId },
          { provinceId: null, user: { provinceId: callerScope.provinceId } },
        ],
      };
    }

    const nonSecurityConstraint: Prisma.AuditLogWhereInput = {
      event: { notIn: [...SECURITY_AUTH_EVENT_LIST] },
      ...(callerScope.provinceId !== null ? { provinceId: callerScope.provinceId } : {}),
    };

    if (callerScope.level === 'WARD') {
      if (callerScope.wardIds.length === 0) {
        return { eventId: { in: [] } };
      }
      const [wardClubs, wardClasses] = await Promise.all([
        this.prisma.club.findMany({
          where: { wardId: { in: callerScope.wardIds } },
          select: { id: true },
        }),
        this.prisma.class.findMany({
          where: { club: { wardId: { in: callerScope.wardIds } } },
          select: { id: true },
        }),
      ]);
      const wardClubIds = wardClubs.map((c) => c.id);
      const wardClassIds = wardClasses.map((c) => c.id);
      return {
        ...nonSecurityConstraint,
        OR: [
          { userId: caller.id },
          ...callerScope.wardIds.map((wid) => ({
            scopeSnapshot: { path: ['wardId'], equals: wid },
          })),
          ...wardClubIds.map((cid) => ({
            scopeSnapshot: { path: ['clubId'], equals: cid },
          })),
          ...wardClassIds.map((clsId) => ({
            scopeSnapshot: { path: ['classId'], equals: clsId },
          })),
          { entityType: 'wards', entityId: { in: callerScope.wardIds } },
          ...(wardClubIds.length > 0
            ? [{ entityType: 'clubs', entityId: { in: wardClubIds } }]
            : []),
          ...(wardClassIds.length > 0
            ? [{ entityType: 'classes', entityId: { in: wardClassIds } }]
            : []),
        ],
      };
    }

    if (callerScope.level === 'CLUB') {
      if (callerScope.clubId === null) {
        return { eventId: { in: [] } };
      }
      const clubClasses = await this.prisma.class.findMany({
        where: { clubId: callerScope.clubId },
        select: { id: true },
      });
      const clubClassIds = clubClasses.map((c) => c.id);
      return {
        ...nonSecurityConstraint,
        OR: [
          { userId: caller.id },
          { scopeSnapshot: { path: ['clubId'], equals: callerScope.clubId } },
          ...clubClassIds.map((clsId) => ({
            scopeSnapshot: { path: ['classId'], equals: clsId },
          })),
          { entityType: 'clubs', entityId: callerScope.clubId },
          ...(clubClassIds.length > 0
            ? [{ entityType: 'classes', entityId: { in: clubClassIds } }]
            : []),
        ],
      };
    }

    if (callerScope.level === 'ASSIGNED') {
      return {
        ...nonSecurityConstraint,
        OR: [
          { userId: caller.id },
          ...callerScope.classIds.map((clsId) => ({
            scopeSnapshot: { path: ['classId'], equals: clsId },
          })),
          ...(callerScope.classIds.length > 0
            ? [{ entityType: 'classes', entityId: { in: callerScope.classIds } }]
            : []),
        ],
      };
    }

    return { eventId: { in: [] } };
  }

  private serialize(row: {
    eventId: string;
    id: number;
    userId: string | null;
    event: string;
    success: boolean;
    detail: string | null;
    createdAt: Date;
    provinceId: string | null;
    actorName: string | null;
    actorRole: string | null;
    entityType: string | null;
    entityId: string | null;
    beforeData: Prisma.JsonValue | null;
    afterData: Prisma.JsonValue | null;
    scopeSnapshot: Prisma.JsonValue | null;
    reason: string | null;
    requestId: string | null;
  }): Record<string, unknown> {
    return {
      id: row.eventId,
      eventId: row.eventId,
      sequenceId: row.id,
      event: row.event,
      action: row.event,
      provinceId: row.provinceId,
      actorId: row.userId,
      actorName: row.actorName,
      actorRole: row.actorRole,
      entityType: row.entityType,
      entityId: row.entityId,
      beforeData: row.beforeData,
      afterData: row.afterData,
      scopeSnapshot: row.scopeSnapshot,
      reason: row.reason,
      requestId: row.requestId,
      success: row.success,
      detail: row.detail,
      createdAt: row.createdAt,
    };
  }
}
