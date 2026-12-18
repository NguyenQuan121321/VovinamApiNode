import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { CallerScope, ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import { AnnouncementsService } from './announcements.service';

function makePrismaMock() {
  return {
    announcement: {
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
    class: { findUnique: jest.fn(), findFirst: jest.fn() },
    user: { findMany: jest.fn(), findFirst: jest.fn() },
    enrollment: { findMany: jest.fn() },
    notification: { create: jest.fn() },
    notificationRecipient: { createMany: jest.fn() },
    $transaction: jest.fn(),
  };
}

type PrismaMock = ReturnType<typeof makePrismaMock>;

function makeService(prisma: PrismaMock) {
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg as Promise<unknown>[])
      : (arg as (tx: unknown) => unknown)(prisma),
  );
  const audit = { record: jest.fn() };
  const scope = {
    resolve: jest.fn(async (caller: AuthenticatedUser): Promise<CallerScope> => {
      if (caller.role === 'ADMIN') {
        return { level: 'PROVINCE', provinceId: 'prov-1' };
      }
      if (caller.role === 'MASTER') {
        return { level: 'WARD', provinceId: 'prov-1', wardIds: ['ward-1'] };
      }
      if (caller.role === 'INSTRUCTOR') {
        return {
          level: 'ASSIGNED',
          provinceId: 'prov-1',
          clubIds: ['club-1'],
          classIds: ['class-1'],
        };
      }
      return { level: 'SELF', provinceId: 'prov-1', personId: 'p-1', studentIds: ['stu-1'] };
    }),
    assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
  };
  return {
    service: new AnnouncementsService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      scope as unknown as ScopeService,
    ),
    auditRecord: audit.record as jest.Mock,
    scopeMock: scope,
  };
}

const admin: AuthenticatedUser = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' };
const master: AuthenticatedUser = { id: 'master-1', role: 'MASTER', sessionId: 's', jti: 'j' };
const student: AuthenticatedUser = { id: 'student-1', role: 'STUDENT', sessionId: 's', jti: 'j' };
const instructor: AuthenticatedUser = {
  id: 'instructor-1',
  role: 'INSTRUCTOR',
  sessionId: 's',
  jti: 'j',
};

const draftRow = {
  id: 'a1',
  title: 'Tet break',
  body: 'No training this week',
  audience: 'ALL' as const,
  classId: null,
  provinceId: 'prov-1',
  status: 'DRAFT' as const,
  version: 1,
  createdBy: 'admin-1',
  publishedBy: null,
  publishedAt: new Date('2026-09-16T00:00:00Z'),
  createdAt: new Date('2026-09-16T00:00:00Z'),
  updatedAt: new Date('2026-09-16T00:00:00Z'),
  class: null,
};

describe('AnnouncementsService', () => {
  let prisma: PrismaMock;
  let service: AnnouncementsService;
  let auditRecord: jest.Mock;
  let scopeMock: ReturnType<typeof makeService>['scopeMock'];

  beforeEach(() => {
    ({ service, auditRecord, scopeMock } = makeService((prisma = makePrismaMock())));
  });

  describe('create', () => {
    it('creates a DRAFT province-wide announcement for ADMIN without a class', async () => {
      prisma.announcement.create.mockResolvedValue(draftRow);
      const result = await service.create(admin, {
        title: 'Tet break',
        body: 'No training this week',
        audience: 'ALL',
      });
      expect(result).toMatchObject({
        id: 'a1',
        audience: 'ALL',
        classId: null,
        status: 'DRAFT',
        version: 1,
        publishedAt: null,
      });
      expect(prisma.announcement.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            audience: 'ALL',
            classId: null,
            provinceId: 'prov-1',
            status: 'DRAFT',
            version: 1,
            createdBy: 'admin-1',
          }),
        }),
      );
      expect(auditRecord).toHaveBeenCalled();
    });

    it('rejects non-PROVINCE scope creating ALL announcements with 403', async () => {
      await expect(
        service.create(instructor, { title: 'X', body: 'Y', audience: 'ALL' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.create(master, { title: 'X', body: 'Y', audience: 'ALL' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('creates a CLASS draft announcement and derives provinceId from class club', async () => {
      prisma.class.findUnique.mockResolvedValue({
        id: 'class-1',
        club: { ward: { provinceId: 'prov-1' } },
      });
      prisma.announcement.create.mockResolvedValue({
        ...draftRow,
        audience: 'CLASS',
        classId: 'class-1',
      });
      await service.create(instructor, {
        title: 'Moved',
        body: 'Training moved to hall B',
        audience: 'CLASS',
        classId: 'class-1',
      });
      expect(scopeMock.assertCanAccessClass).toHaveBeenCalledWith(instructor, 'class-1');
      expect(prisma.announcement.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ audience: 'CLASS', classId: 'class-1', status: 'DRAFT' }),
        }),
      );
    });

    it('rejects audience/classId inconsistencies and missing class with 400 / 404', async () => {
      await expect(
        service.create(admin, { title: 'X', body: 'Y', audience: 'ALL', classId: 'class-1' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.create(admin, { title: 'X', body: 'Y', audience: 'CLASS' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      scopeMock.assertCanAccessClass.mockRejectedValueOnce(new NotFoundException('Not found'));
      await expect(
        service.create(admin, { title: 'X', body: 'Y', audience: 'CLASS', classId: 'nope' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('update & remove', () => {
    it('updates DRAFT announcements and increments version', async () => {
      prisma.announcement.findUnique.mockResolvedValue({
        ...draftRow,
        audience: 'CLASS',
        classId: 'class-1',
      });
      prisma.announcement.update.mockResolvedValue({ ...draftRow, version: 2 });
      const result = await service.update(admin, 'a1', { audience: 'ALL' });
      expect(result).toMatchObject({ audience: 'ALL', classId: null, version: 2 });
      expect(prisma.announcement.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ classId: null, version: { increment: 1 } }),
        }),
      );
    });

    it('rejects update and delete on PUBLISHED announcements with 409', async () => {
      prisma.announcement.findUnique.mockResolvedValue({ ...draftRow, status: 'PUBLISHED' });
      await expect(service.update(admin, 'a1', { title: 'Edited' })).rejects.toBeInstanceOf(
        ConflictException,
      );
      await expect(service.remove(admin, 'a1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('returns 404 for unknown, foreign-province, or foreign non-admin drafts', async () => {
      prisma.announcement.findUnique.mockResolvedValue(null);
      await expect(service.update(admin, 'nope', { title: 'New' })).rejects.toBeInstanceOf(
        NotFoundException,
      );

      prisma.announcement.findUnique.mockResolvedValue({
        ...draftRow,
        provinceId: 'prov-other',
      });
      await expect(service.update(admin, 'a1', { title: 'New' })).rejects.toBeInstanceOf(
        NotFoundException,
      );

      prisma.announcement.findUnique.mockResolvedValue({
        ...draftRow,
        audience: 'CLASS',
        classId: 'class-1',
        createdBy: 'other-instructor',
      });
      await expect(service.update(instructor, 'a1', { title: 'New' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(service.remove(instructor, 'a1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('deletes own draft and audits beforeData', async () => {
      prisma.announcement.findUnique.mockResolvedValue({
        ...draftRow,
        createdBy: 'instructor-1',
      });
      prisma.announcement.delete.mockResolvedValue(draftRow);
      await expect(service.remove(instructor, 'a1')).resolves.toEqual({ deleted: true });
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'announcement_deleted', entityId: 'a1' }),
      );
    });
  });

  describe('process (DRAFT -> PUBLISHED fan-out)', () => {
    it('publishes an ALL draft and fans out notification_recipients to active province users', async () => {
      prisma.announcement.findUnique.mockResolvedValue(draftRow);
      prisma.announcement.updateMany.mockResolvedValue({ count: 1 });
      const publishedRow = {
        ...draftRow,
        status: 'PUBLISHED' as const,
        version: 2,
        publishedBy: 'admin-1',
      };
      prisma.announcement.findUniqueOrThrow.mockResolvedValue(publishedRow);
      prisma.notification.create.mockResolvedValue({ id: 'notif-1' });
      prisma.user.findMany.mockResolvedValue([{ id: 'u-1' }, { id: 'u-2' }]);
      prisma.notificationRecipient.createMany.mockResolvedValue({ count: 2 });

      const result = await service.process(admin, 'a1', { expectedVersion: 1 });
      expect(result).toMatchObject({
        id: 'a1',
        status: 'PUBLISHED',
        version: 2,
        notificationId: 'notif-1',
        recipientCount: 2,
      });
      expect(prisma.notification.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          templateCode: 'ANNOUNCEMENT',
          workflowModule: 'announcements',
          workflowRecordId: 'a1',
          payload: expect.objectContaining({ eventCode: 'ANNOUNCEMENT', announcementId: 'a1' }),
        }),
        select: { id: true },
      });
      expect(prisma.notificationRecipient.createMany).toHaveBeenCalledWith({
        data: [
          { notificationId: 'notif-1', userId: 'u-1' },
          { notificationId: 'notif-1', userId: 'u-2' },
        ],
        skipDuplicates: true,
      });
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'announcement_published' }),
      );
    });

    it('publishes a CLASS draft and fans out deduplicated recipients (instructor + enrolled students + verified parents)', async () => {
      const classDraft = {
        ...draftRow,
        audience: 'CLASS' as const,
        classId: 'class-1',
        createdBy: 'instructor-1',
        class: {
          id: 'class-1',
          name: 'Class 1',
          instructorId: 'instructor-1',
          clubId: 'club-1',
          club: { wardId: 'ward-1', ward: { provinceId: 'prov-1' } },
        },
      };
      prisma.announcement.findUnique.mockResolvedValue(classDraft);
      prisma.announcement.updateMany.mockResolvedValue({ count: 1 });
      prisma.announcement.findUniqueOrThrow.mockResolvedValue({
        ...classDraft,
        status: 'PUBLISHED',
        version: 2,
      });
      prisma.notification.create.mockResolvedValue({ id: 'notif-2' });
      prisma.user.findFirst.mockResolvedValue({ id: 'instructor-1' });
      prisma.enrollment.findMany.mockResolvedValue([
        {
          student: {
            userId: 'u-student-1',
            user: { id: 'u-student-1', isActive: true, deletedAt: null },
            person: { userAccount: { id: 'u-student-1', isActive: true, deletedAt: null } },
            parentLinks: [
              { parent: { id: 'u-parent-1', isActive: true, deletedAt: null } },
              { parent: { id: 'u-parent-inactive', isActive: false, deletedAt: null } },
            ],
          },
        },
      ]);
      prisma.notificationRecipient.createMany.mockResolvedValue({ count: 3 });

      const result = await service.process(instructor, 'a1', { expectedVersion: 1 });
      expect(result.recipientCount).toBe(3);
      expect(prisma.notificationRecipient.createMany).toHaveBeenCalledWith({
        data: [
          { notificationId: 'notif-2', userId: 'instructor-1' },
          { notificationId: 'notif-2', userId: 'u-student-1' },
          { notificationId: 'notif-2', userId: 'u-parent-1' },
        ],
        skipDuplicates: true,
      });
    });

    it('rejects stale expectedVersion or already-published announcements with 409', async () => {
      prisma.announcement.findUnique.mockResolvedValue({ ...draftRow, version: 3 });
      await expect(service.process(admin, 'a1', { expectedVersion: 1 })).rejects.toBeInstanceOf(
        ConflictException,
      );

      prisma.announcement.findUnique.mockResolvedValue({ ...draftRow, status: 'PUBLISHED' });
      await expect(service.process(admin, 'a1', { expectedVersion: 1 })).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('chunks fan-out createMany into batches of 500 recipients and handles concurrent DRAFT race on update/delete', async () => {
      prisma.announcement.findUnique.mockResolvedValue(draftRow);
      prisma.announcement.updateMany.mockResolvedValue({ count: 1 });
      prisma.announcement.findUniqueOrThrow.mockResolvedValue({
        ...draftRow,
        status: 'PUBLISHED',
        version: 2,
      });
      prisma.notification.create.mockResolvedValue({ id: 'notif-big' });
      const users = Array.from({ length: 1005 }, (_, i) => ({ id: `u-${i}` }));
      prisma.user.findMany.mockResolvedValue(users);
      prisma.notificationRecipient.createMany.mockResolvedValue({ count: 500 });

      const result = await service.process(admin, 'a1', { expectedVersion: 1 });
      expect(result.recipientCount).toBe(1005);
      expect(prisma.notificationRecipient.createMany).toHaveBeenCalledTimes(3);

      const p2025 = new Prisma.PrismaClientKnownRequestError('Record not found', {
        code: 'P2025',
        clientVersion: '6.12.0',
      });
      prisma.announcement.findUnique.mockResolvedValue(draftRow);
      prisma.announcement.update.mockRejectedValueOnce(p2025);
      await expect(service.update(admin, 'a1', { title: 'Race' })).rejects.toBeInstanceOf(
        ConflictException,
      );

      prisma.announcement.delete.mockRejectedValueOnce(p2025);
      await expect(service.remove(admin, 'a1')).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('list and getById scoping', () => {
    it('gives ADMIN PUBLISHED + DRAFT in their province and excludes DRAFT from STUDENT', async () => {
      prisma.announcement.findMany.mockResolvedValue([]);
      prisma.announcement.count.mockResolvedValue(0);

      await service.list(admin, { page: 1, limit: 20 });
      const adminCall = prisma.announcement.findMany.mock.calls[0]?.[0] as {
        where: Prisma.AnnouncementWhereInput;
      };
      expect(adminCall.where.OR).toHaveLength(2);

      await service.list(student, { page: 1, limit: 20, status: 'PUBLISHED' });
      const studentCall = prisma.announcement.findMany.mock.calls[1]?.[0] as {
        where: Prisma.AnnouncementWhereInput;
      };
      const studentAnd = studentCall.where.AND as Prisma.AnnouncementWhereInput[];
      // STUDENT visibility has no DRAFT branch (PUBLISHED only) AND preserves provinceId
      expect(studentAnd[0]).toEqual({
        AND: [
          { status: 'PUBLISHED' },
          { provinceId: 'prov-1' },
          { OR: [{ audience: 'ALL' }, expect.any(Object)] },
        ],
      });
    });

    it('preserves provinceId alongside audience/class OR filters for WARD and ASSIGNED callers', async () => {
      prisma.announcement.findMany.mockResolvedValue([]);
      prisma.announcement.count.mockResolvedValue(0);

      await service.list(master, { page: 1, limit: 20 });
      const masterWhere = (
        prisma.announcement.findMany.mock.calls[0]?.[0] as { where: Prisma.AnnouncementWhereInput }
      ).where;
      const masterPublished = (masterWhere.OR as Prisma.AnnouncementWhereInput[])[0]!;
      expect(masterPublished.AND).toEqual([
        { status: 'PUBLISHED' },
        { provinceId: 'prov-1' },
        { OR: [{ audience: 'ALL' }, expect.any(Object)] },
      ]);

      await service.list(instructor, { page: 1, limit: 20 });
      const instrWhere = (
        prisma.announcement.findMany.mock.calls[1]?.[0] as { where: Prisma.AnnouncementWhereInput }
      ).where;
      const instrPublished = (instrWhere.OR as Prisma.AnnouncementWhereInput[])[0]!;
      expect(instrPublished.AND).toEqual([
        { status: 'PUBLISHED' },
        { provinceId: 'prov-1' },
        { OR: [{ audience: 'ALL' }, expect.any(Object)] },
      ]);
    });

    it('gives 0-ward MASTER empty CLASS branch while keeping province ALL announcements', async () => {
      scopeMock.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: [] });
      prisma.announcement.findMany.mockResolvedValue([]);
      prisma.announcement.count.mockResolvedValue(0);
      await service.list(master, { page: 1, limit: 20 });
      const call = prisma.announcement.findMany.mock.calls[0]?.[0] as {
        where: Prisma.AnnouncementWhereInput;
      };
      expect(call.where.OR).toHaveLength(2);
    });

    it('getById throws 404 when out of scope or hidden DRAFT', async () => {
      prisma.announcement.findFirst.mockResolvedValue(null);
      await expect(service.getById(student, 'a1')).rejects.toBeInstanceOf(NotFoundException);

      prisma.announcement.findFirst.mockResolvedValue(draftRow);
      await expect(service.getById(admin, 'a1')).resolves.toMatchObject({
        id: 'a1',
        status: 'DRAFT',
        publishedAt: null,
      });
    });
  });
});
