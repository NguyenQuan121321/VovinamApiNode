import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { type CallerScope, ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateAnnouncementDto,
  ListAnnouncementsQueryDto,
  PublishAnnouncementDto,
  UpdateAnnouncementDto,
} from './dto/announcements.dto';

const ANNOUNCEMENT_INCLUDE = {
  class: {
    select: {
      id: true,
      name: true,
      instructorId: true,
      clubId: true,
      club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
    },
  },
} satisfies Prisma.AnnouncementInclude;

type AnnouncementRow = Prisma.AnnouncementGetPayload<{ include: typeof ANNOUNCEMENT_INCLUDE }>;

/**
 * Club/class announcements with DRAFT -> PUBLISHED lifecycle and atomic
 * in-app notification fan-out (`UC-31.01`..`UC-31.11`, `API-118`..`API-123`).
 *
 * - `POST /announcements` creates a `DRAFT` row (author/ADMIN only may view/edit/delete).
 * - `PATCH` / `DELETE` reject `PUBLISHED` announcements with `409 Conflict`.
 * - `POST /announcements/:id/actions/process` verifies `expectedVersion` (`409` on
 *   mismatch), transitions `DRAFT -> PUBLISHED`, inserts one `notifications` record
 *   (`eventCode: 'ANNOUNCEMENT'`), and fans out `notification_recipients` in the same
 *   database transaction.
 */
@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListAnnouncementsQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const callerScope = await this.scope.resolve(caller);
    const visibility = this.buildVisibilityWhere(caller, callerScope);
    const filters: Prisma.AnnouncementWhereInput[] = [visibility];
    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.audience !== undefined) {
      filters.push({ audience: query.audience });
    }
    if (query.classId !== undefined) {
      filters.push({ classId: query.classId });
    }
    const trimmedSearch = query.search?.trim();
    if (trimmedSearch !== undefined && trimmedSearch.length > 0) {
      filters.push({
        OR: [
          { title: { contains: trimmedSearch, mode: 'insensitive' } },
          { body: { contains: trimmedSearch, mode: 'insensitive' } },
        ],
      });
    }
    const where: Prisma.AnnouncementWhereInput =
      filters.length === 1 ? visibility : { AND: filters };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.announcement.findMany({
        where,
        include: ANNOUNCEMENT_INCLUDE,
        orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.announcement.count({ where }),
    ]);
    return {
      items: rows.map((row) => this.serialize(row)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getById(caller: AuthenticatedUser, id: string): Promise<Record<string, unknown>> {
    const callerScope = await this.scope.resolve(caller);
    const visibility = this.buildVisibilityWhere(caller, callerScope);
    const row = await this.prisma.announcement.findFirst({
      where: { AND: [{ id }, visibility] },
      include: ANNOUNCEMENT_INCLUDE,
    });
    if (row === null) {
      throw new NotFoundException('Not found');
    }
    return this.serialize(row);
  }

  async create(
    caller: AuthenticatedUser,
    dto: CreateAnnouncementDto,
  ): Promise<Record<string, unknown>> {
    const callerScope = await this.scope.resolve(caller);
    const target = await this.resolveTarget(caller, callerScope, dto.audience, dto.classId);

    const created = await this.prisma.announcement.create({
      data: {
        title: dto.title.trim(),
        body: dto.body,
        audience: dto.audience,
        classId: target.classId,
        provinceId: target.provinceId,
        status: 'DRAFT',
        version: 1,
        publishedBy: null,
        createdBy: caller.id,
      },
      include: ANNOUNCEMENT_INCLUDE,
    });

    this.audit.record({
      userId: caller.id,
      event: 'announcement_created',
      success: true,
      detail: `announcement:${created.id} audience:${created.audience} status:DRAFT`,
      provinceId: created.provinceId,
      entityType: 'announcements',
      entityId: created.id,
      afterData: {
        id: created.id,
        title: created.title,
        audience: created.audience,
        classId: created.classId,
        provinceId: created.provinceId,
        status: created.status,
        version: created.version,
      },
      scopeSnapshot: this.buildScopeSnapshot(callerScope, created.class),
    });
    return this.serialize(created);
  }

  async update(
    caller: AuthenticatedUser,
    id: string,
    dto: UpdateAnnouncementDto,
  ): Promise<Record<string, unknown>> {
    const callerScope = await this.scope.resolve(caller);
    const existing = await this.prisma.announcement.findUnique({
      where: { id },
      include: ANNOUNCEMENT_INCLUDE,
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    this.assertDraftWriteAccess(caller, callerScope, existing);
    if (existing.status !== 'DRAFT') {
      throw new ConflictException('Only draft announcements can be updated');
    }

    const audience = dto.audience ?? existing.audience;
    const requestedClassId =
      audience === 'ALL' && dto.classId === undefined ? null : (dto.classId ?? existing.classId);
    const target = await this.resolveTarget(
      caller,
      callerScope,
      audience,
      requestedClassId,
      existing.provinceId,
    );

    let updated: AnnouncementRow;
    try {
      updated = await this.prisma.announcement.update({
        where: { id, status: 'DRAFT' },
        data: {
          ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
          ...(dto.body !== undefined ? { body: dto.body } : {}),
          audience,
          classId: target.classId,
          provinceId: target.provinceId,
          version: { increment: 1 },
        },
        include: ANNOUNCEMENT_INCLUDE,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException('Only draft announcements can be updated');
      }
      throw error;
    }

    this.audit.record({
      userId: caller.id,
      event: 'announcement_updated',
      success: true,
      detail: `announcement:${id}`,
      provinceId: updated.provinceId,
      entityType: 'announcements',
      entityId: id,
      beforeData: {
        id: existing.id,
        title: existing.title,
        audience: existing.audience,
        classId: existing.classId,
        status: existing.status,
        version: existing.version,
      },
      afterData: {
        id: updated.id,
        title: updated.title,
        audience: updated.audience,
        classId: updated.classId,
        status: updated.status,
        version: updated.version,
      },
      scopeSnapshot: this.buildScopeSnapshot(callerScope, updated.class),
    });
    return this.serialize(updated);
  }

  async remove(caller: AuthenticatedUser, id: string): Promise<{ deleted: boolean }> {
    const callerScope = await this.scope.resolve(caller);
    const existing = await this.prisma.announcement.findUnique({
      where: { id },
      include: ANNOUNCEMENT_INCLUDE,
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    this.assertDraftWriteAccess(caller, callerScope, existing);
    if (existing.status !== 'DRAFT') {
      throw new ConflictException('Only draft announcements can be deleted');
    }

    try {
      await this.prisma.announcement.delete({ where: { id, status: 'DRAFT' } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException('Only draft announcements can be deleted');
      }
      throw error;
    }
    this.audit.record({
      userId: caller.id,
      event: 'announcement_deleted',
      success: true,
      detail: `announcement:${id}`,
      provinceId: existing.provinceId,
      entityType: 'announcements',
      entityId: id,
      beforeData: {
        id: existing.id,
        title: existing.title,
        audience: existing.audience,
        classId: existing.classId,
        status: existing.status,
        version: existing.version,
      },
      scopeSnapshot: this.buildScopeSnapshot(callerScope, existing.class),
    });
    return { deleted: true };
  }

  async process(
    caller: AuthenticatedUser,
    id: string,
    dto: PublishAnnouncementDto,
  ): Promise<Record<string, unknown>> {
    const callerScope = await this.scope.resolve(caller);
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.announcement.findUnique({
        where: { id },
        include: ANNOUNCEMENT_INCLUDE,
      });
      if (existing === null) {
        throw new NotFoundException('Not found');
      }
      this.assertDraftWriteAccess(caller, callerScope, existing);
      if (existing.audience === 'ALL' && callerScope.level !== 'PROVINCE') {
        throw new ForbiddenException(
          'Only province-scoped admins may publish club-wide announcements',
        );
      }
      if (existing.audience === 'CLASS' && existing.classId !== null) {
        await this.scope.assertCanAccessClass(caller, existing.classId);
      }
      if (existing.status !== 'DRAFT') {
        throw new ConflictException('Announcement is already published');
      }
      if (existing.version !== dto.expectedVersion) {
        throw new ConflictException('Announcement version conflict; reload and retry');
      }

      const claimed = await tx.announcement.updateMany({
        where: { id, status: 'DRAFT', version: dto.expectedVersion },
        data: {
          status: 'PUBLISHED',
          publishedBy: caller.id,
          publishedAt: now,
          version: { increment: 1 },
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('Announcement version conflict; reload and retry');
      }

      const published = await tx.announcement.findUniqueOrThrow({
        where: { id },
        include: ANNOUNCEMENT_INCLUDE,
      });

      const notice = await tx.notification.create({
        data: {
          userId: null,
          channel: 'INAPP',
          templateCode: 'ANNOUNCEMENT',
          status: 'SENT',
          sentAt: now,
          workflowModule: 'announcements',
          workflowRecordId: published.id,
          payload: {
            eventCode: 'ANNOUNCEMENT',
            announcementId: published.id,
            title: published.title,
            body: published.body,
            audience: published.audience,
            classId: published.classId,
            className: published.class?.name ?? null,
            provinceId: published.provinceId,
          } as Prisma.InputJsonValue,
        },
        select: { id: true },
      });

      const recipientIds = await this.resolveRecipientUserIds(tx, published);
      const FANOUT_CHUNK_SIZE = 500;
      for (let i = 0; i < recipientIds.length; i += FANOUT_CHUNK_SIZE) {
        const chunk = recipientIds.slice(i, i + FANOUT_CHUNK_SIZE);
        await tx.notificationRecipient.createMany({
          data: chunk.map((userId) => ({
            notificationId: notice.id,
            userId,
          })),
          skipDuplicates: true,
        });
      }

      return {
        before: existing,
        published,
        notificationId: notice.id,
        recipientCount: recipientIds.length,
      };
    });

    this.audit.record({
      userId: caller.id,
      event: 'announcement_published',
      success: true,
      detail: `announcement:${id} recipients:${result.recipientCount}`,
      provinceId: result.published.provinceId,
      entityType: 'announcements',
      entityId: id,
      beforeData: {
        id: result.before.id,
        status: result.before.status,
        version: result.before.version,
      },
      afterData: {
        id: result.published.id,
        status: result.published.status,
        version: result.published.version,
        recipientCount: result.recipientCount,
      },
      scopeSnapshot: this.buildScopeSnapshot(callerScope, result.published.class),
    });

    return {
      ...this.serialize(result.published),
      notificationId: result.notificationId,
      recipientCount: result.recipientCount,
    };
  }

  private assertDraftWriteAccess(
    caller: AuthenticatedUser,
    callerScope: CallerScope,
    existing: AnnouncementRow,
  ): void {
    if (
      callerScope.provinceId !== null &&
      existing.provinceId !== null &&
      existing.provinceId !== callerScope.provinceId
    ) {
      throw new NotFoundException('Not found');
    }
    if (caller.role !== 'ADMIN' && existing.createdBy !== caller.id) {
      throw new NotFoundException('Not found');
    }
  }

  private async resolveTarget(
    caller: AuthenticatedUser,
    callerScope: CallerScope,
    audience: 'ALL' | 'CLASS',
    classId: string | undefined | null,
    fallbackProvinceId: string | null = null,
  ): Promise<{ classId: string | null; provinceId: string | null }> {
    if (audience === 'ALL') {
      if (callerScope.level !== 'PROVINCE') {
        throw new ForbiddenException(
          'Only province-scoped admins may create club-wide announcements',
        );
      }
      if (classId !== undefined && classId !== null) {
        throw new BadRequestException('A club-wide announcement cannot target a class');
      }
      return { classId: null, provinceId: callerScope.provinceId ?? fallbackProvinceId };
    }
    if (classId === undefined || classId === null) {
      throw new BadRequestException('A class announcement needs a class');
    }
    await this.scope.assertCanAccessClass(caller, classId);
    const cls = await this.prisma.class.findUnique({
      where: { id: classId },
      select: {
        id: true,
        club: { select: { ward: { select: { provinceId: true } } } },
      },
    });
    if (cls === null) {
      throw new NotFoundException('Not found');
    }
    return {
      classId: cls.id,
      provinceId: cls.club?.ward.provinceId ?? callerScope.provinceId ?? fallbackProvinceId,
    };
  }

  private buildVisibilityWhere(
    caller: AuthenticatedUser,
    callerScope: CallerScope,
  ): Prisma.AnnouncementWhereInput {
    const provinceGuard: Prisma.AnnouncementWhereInput =
      callerScope.provinceId !== null ? { provinceId: callerScope.provinceId } : {};

    let publishedWhere: Prisma.AnnouncementWhereInput;
    if (callerScope.level === 'PROVINCE') {
      publishedWhere = { AND: [{ status: 'PUBLISHED' }, provinceGuard] };
    } else if (callerScope.level === 'WARD') {
      const wardClassBranch: Prisma.AnnouncementWhereInput =
        callerScope.wardIds.length > 0
          ? { audience: 'CLASS', class: { club: { wardId: { in: callerScope.wardIds } } } }
          : { id: { in: [] } };
      publishedWhere = {
        AND: [
          { status: 'PUBLISHED' },
          provinceGuard,
          { OR: [{ audience: 'ALL' }, wardClassBranch] },
        ],
      };
    } else if (callerScope.level === 'CLUB') {
      const clubClassBranch: Prisma.AnnouncementWhereInput =
        callerScope.clubId !== null
          ? { audience: 'CLASS', class: { clubId: callerScope.clubId } }
          : { id: { in: [] } };
      publishedWhere = {
        AND: [
          { status: 'PUBLISHED' },
          provinceGuard,
          { OR: [{ audience: 'ALL' }, clubClassBranch] },
        ],
      };
    } else {
      publishedWhere = {
        AND: [
          { status: 'PUBLISHED' },
          provinceGuard,
          { OR: [{ audience: 'ALL' }, this.classAudience(caller, callerScope)] },
        ],
      };
    }

    if (callerScope.level === 'PROVINCE') {
      return {
        OR: [publishedWhere, { AND: [{ status: 'DRAFT' }, provinceGuard] }],
      };
    }
    if (callerScope.level === 'SELF') {
      return publishedWhere;
    }
    return {
      OR: [publishedWhere, { AND: [{ status: 'DRAFT', createdBy: caller.id }, provinceGuard] }],
    };
  }

  private classAudience(
    caller: AuthenticatedUser,
    callerScope: CallerScope,
  ): Prisma.AnnouncementWhereInput {
    const classOptions: Prisma.ClassWhereInput[] = [];
    if (callerScope.level === 'ASSIGNED') {
      classOptions.push({ instructorId: caller.id });
    }
    const studentFilters: Prisma.StudentProfileWhereInput[] = [
      { userId: caller.id },
      { parentLinks: { some: { parentUserId: caller.id, verified: true } } },
    ];
    if (callerScope.level === 'SELF' && callerScope.studentIds.length > 0) {
      studentFilters.push({ id: { in: callerScope.studentIds } });
    }
    classOptions.push({
      enrollments: {
        some: {
          leftAt: null,
          cancelledAt: null,
          student: {
            deletedAt: null,
            OR: studentFilters,
          },
        },
      },
    });
    return { audience: 'CLASS', class: { OR: classOptions } };
  }

  private async resolveRecipientUserIds(
    tx: Prisma.TransactionClient,
    announcement: AnnouncementRow,
  ): Promise<string[]> {
    if (announcement.audience === 'ALL') {
      const users = await tx.user.findMany({
        where: {
          isActive: true,
          deletedAt: null,
          ...(announcement.provinceId !== null ? { provinceId: announcement.provinceId } : {}),
        },
        select: { id: true },
      });
      return users.map((u) => u.id);
    }

    if (announcement.classId === null) {
      return [];
    }

    const recipients = new Set<string>();
    if (announcement.class?.instructorId !== undefined) {
      const instructorUser = await tx.user.findFirst({
        where: { id: announcement.class.instructorId, isActive: true, deletedAt: null },
        select: { id: true },
      });
      if (instructorUser !== null) {
        recipients.add(instructorUser.id);
      }
    }

    const enrollments = await tx.enrollment.findMany({
      where: {
        classId: announcement.classId,
        leftAt: null,
        cancelledAt: null,
        student: { deletedAt: null, status: 'ACTIVE' },
      },
      select: {
        student: {
          select: {
            userId: true,
            user: { select: { id: true, isActive: true, deletedAt: true } },
            person: {
              select: {
                userAccount: { select: { id: true, isActive: true, deletedAt: true } },
              },
            },
            parentLinks: {
              where: { verified: true },
              select: {
                parent: { select: { id: true, isActive: true, deletedAt: true } },
              },
            },
          },
        },
      },
    });

    for (const row of enrollments) {
      const sUser = row.student.user;
      if (sUser !== null && sUser.isActive && sUser.deletedAt === null) {
        recipients.add(sUser.id);
      }
      const pUser = row.student.person?.userAccount;
      if (pUser !== null && pUser !== undefined && pUser.isActive && pUser.deletedAt === null) {
        recipients.add(pUser.id);
      }
      for (const link of row.student.parentLinks) {
        if (link.parent.isActive && link.parent.deletedAt === null) {
          recipients.add(link.parent.id);
        }
      }
    }
    return [...recipients];
  }

  private buildScopeSnapshot(
    callerScope: CallerScope,
    cls: AnnouncementRow['class'] | null | undefined,
  ): Record<string, unknown> {
    return {
      actorScope: callerScope.level,
      provinceId: callerScope.provinceId,
      wardId: cls?.club?.wardId ?? null,
      clubId: cls?.clubId ?? null,
      classId: cls?.id ?? null,
    };
  }

  private serialize(row: AnnouncementRow): Record<string, unknown> {
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      audience: row.audience,
      classId: row.classId,
      className: row.class?.name ?? null,
      provinceId: row.provinceId,
      status: row.status,
      version: row.version,
      createdBy: row.createdBy,
      publishedBy: row.publishedBy,
      publishedAt: row.status === 'PUBLISHED' ? row.publishedAt : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
