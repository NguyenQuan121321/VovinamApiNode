import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ActivityState, Prisma } from '@prisma/client';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import { TuitionService } from './tuition.service';

const admin: AuthenticatedUser = {
  id: 'admin-1',
  role: 'ADMIN',
  roleId: 'role-admin',
  sessionId: 's-1',
  jti: 'j-1',
};

const student: AuthenticatedUser = {
  id: 'user-student-1',
  role: 'STUDENT',
  roleId: 'role-student',
  sessionId: 's-2',
  jti: 'j-2',
};

const sampleRate = {
  id: 'tr-1',
  classId: 'class-1',
  name: 'Học phí tháng 10/2026',
  period: new Date('2026-10-01T00:00:00.000Z'),
  amount: 400_000,
  status: ActivityState.ACTIVE,
  createdAt: new Date('2026-09-25T00:00:00.000Z'),
  class: {
    id: 'class-1',
    name: 'Lớp Cơ Bản A1',
    instructorId: 'inst-1',
    clubId: 'club-1',
    club: { id: 'club-1', name: 'CLB Q1', wardId: 'ward-1', ward: { provinceId: 'prov-1' } },
  },
};

function makePrismaMock() {
  return {
    tuitionRate: {
      count: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    enrollment: { count: jest.fn() },
    invoice: { count: jest.fn() },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
}

describe('TuitionService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let audit: { record: jest.Mock };
  let scope: {
    resolve: jest.Mock;
    assertCanAccessClass: jest.Mock;
  };
  let service: TuitionService;

  beforeEach(() => {
    prisma = makePrismaMock();
    audit = { record: jest.fn() };
    scope = {
      resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' }),
      assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
    };
    service = new TuitionService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      scope as unknown as ScopeService,
    );
  });

  describe('list', () => {
    it('returns paginated serialized rates with period and search filters', async () => {
      prisma.tuitionRate.count.mockResolvedValue(1);
      prisma.tuitionRate.findMany.mockResolvedValue([sampleRate]);

      const res = await service.list(admin, {
        page: 1,
        limit: 20,
        classId: 'class-1',
        status: 'ACTIVE',
        period: '2026-10-15',
        search: 'Cơ Bản',
      });

      expect(res.total).toBe(1);
      expect(res.items[0]).toMatchObject({
        id: 'tr-1',
        classId: 'class-1',
        period: '2026-10-01',
        amount: 400_000,
      });
      expect(scope.assertCanAccessClass).toHaveBeenCalledWith(admin, 'class-1');
    });

    it('returns empty list for WARD master with 0 wards and scopes SELF to enrolled classes', async () => {
      scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: [] });
      await expect(service.list(admin, { page: 1, limit: 20 })).resolves.toEqual({
        items: [],
        total: 0,
        page: 1,
        limit: 20,
      });

      scope.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: 'prov-1',
        personId: 'p-1',
        studentIds: ['sp-1'],
      });
      prisma.enrollment.count.mockResolvedValue(0);
      await expect(
        service.list(student, { page: 1, limit: 20, classId: 'foreign-class' }),
      ).rejects.toBeInstanceOf(NotFoundException);

      scope.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: 'prov-1',
        personId: 'p-1',
        studentIds: [],
      });
      await expect(service.list(student, { page: 1, limit: 20 })).resolves.toEqual({
        items: [],
        total: 0,
        page: 1,
        limit: 20,
      });
    });
  });

  describe('getById', () => {
    it('returns rate detail in scope and 404s unknown or foreign rates', async () => {
      prisma.tuitionRate.findUnique.mockResolvedValue(sampleRate);
      await expect(service.getById(admin, 'tr-1')).resolves.toMatchObject({ id: 'tr-1' });

      prisma.tuitionRate.findUnique.mockResolvedValue(null);
      await expect(service.getById(admin, 'missing')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('create', () => {
    it('normalizes period to YYYY-MM-01 and creates ACTIVE rate', async () => {
      prisma.tuitionRate.findFirst.mockResolvedValue(null);
      prisma.tuitionRate.create.mockResolvedValue(sampleRate);

      const created = await service.create(admin, {
        classId: 'class-1',
        period: '2026-10-19',
        amount: 400_000,
      });

      expect(created).toMatchObject({ id: 'tr-1', period: '2026-10-01', amount: 400_000 });
      expect(prisma.tuitionRate.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            period: new Date('2026-10-01T00:00:00.000Z'),
            status: ActivityState.ACTIVE,
          }),
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'tuition_rate_created', success: true }),
      );
    });

    it('rejects duplicate ACTIVE rate per (classId, period) with 409', async () => {
      prisma.tuitionRate.findFirst.mockResolvedValue({ id: 'tr-existing' });
      await expect(
        service.create(admin, { classId: 'class-1', period: '2026-10', amount: 400_000 }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.tuitionRate.findFirst.mockResolvedValue(null);
      prisma.tuitionRate.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('uq', { code: 'P2002', clientVersion: '6.12.0' }),
      );
      await expect(
        service.create(admin, { classId: 'class-1', period: '2026-10', amount: 400_000 }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('allows PAUSED rate even without active check and rejects blank names', async () => {
      await expect(
        service.create(admin, {
          classId: 'class-1',
          name: '   ',
          period: '2026-10',
          amount: 400_000,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.tuitionRate.create.mockResolvedValue({ ...sampleRate, status: ActivityState.PAUSED });
      await expect(
        service.create(admin, {
          classId: 'class-1',
          name: 'Paused draft',
          period: '2026-10',
          amount: 0,
          status: 'PAUSED',
        }),
      ).resolves.toMatchObject({ status: 'PAUSED' });
    });
  });

  describe('update', () => {
    it('validates non-empty payload, blocks period/class move when referenced, and checks ACTIVE conflict', async () => {
      await expect(service.update(admin, 'tr-1', {})).rejects.toBeInstanceOf(BadRequestException);

      prisma.tuitionRate.findUnique.mockResolvedValue(sampleRate);
      prisma.invoice.count.mockResolvedValue(1);
      await expect(service.update(admin, 'tr-1', { period: '2026-11' })).rejects.toBeInstanceOf(
        ConflictException,
      );

      prisma.invoice.count.mockResolvedValue(0);
      prisma.tuitionRate.findFirst.mockResolvedValue({ id: 'tr-other' });
      await expect(service.update(admin, 'tr-1', { status: 'ACTIVE' })).rejects.toBeInstanceOf(
        ConflictException,
      );

      prisma.tuitionRate.findFirst.mockResolvedValue(null);
      await expect(service.update(admin, 'tr-1', { name: '  ' })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      prisma.tuitionRate.update.mockResolvedValue({ ...sampleRate, amount: 450_000 });
      await expect(
        service.update(admin, 'tr-1', { amount: 450_000, name: 'Updated' }),
      ).resolves.toMatchObject({ amount: 450_000 });
    });
  });

  describe('remove', () => {
    it('deletes unreferenced rate and 409s when referenced by invoices or FK restrict', async () => {
      prisma.tuitionRate.findUnique.mockResolvedValue(sampleRate);
      prisma.invoice.count.mockResolvedValue(2);
      await expect(service.remove(admin, 'tr-1')).rejects.toBeInstanceOf(ConflictException);

      prisma.invoice.count.mockResolvedValue(0);
      prisma.tuitionRate.delete.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: '6.12.0' }),
      );
      await expect(service.remove(admin, 'tr-1')).rejects.toBeInstanceOf(ConflictException);

      prisma.tuitionRate.delete.mockResolvedValue(sampleRate);
      await expect(service.remove(admin, 'tr-1')).resolves.toEqual({ id: 'tr-1', deleted: true });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'tuition_rate_deleted', success: true }),
      );
    });
  });

  describe('scope isolation and edge branches', () => {
    it('covers WARD/CLUB/ASSIGNED list filters and month alias', async () => {
      prisma.tuitionRate.count.mockResolvedValue(0);
      prisma.tuitionRate.findMany.mockResolvedValue([]);

      scope.resolve.mockResolvedValueOnce({
        level: 'WARD',
        provinceId: 'prov-1',
        wardIds: ['ward-1'],
      });
      await service.list(admin, { page: 1, limit: 20, month: '2026-10' });

      scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: 'prov-1', clubId: 'c-1' });
      await service.list(admin, { page: 1, limit: 20 });

      scope.resolve.mockResolvedValueOnce({
        level: 'ASSIGNED',
        provinceId: 'prov-1',
        clubIds: ['c-1'],
        classIds: ['class-1'],
      });
      await service.list(admin, { page: 1, limit: 20 });

      scope.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: 'prov-1',
        personId: 'p-1',
        studentIds: ['sp-1'],
      });
      prisma.enrollment.count.mockResolvedValue(1);
      await service.list(student, { page: 1, limit: 20, classId: 'class-1' });
      expect(prisma.tuitionRate.findMany).toHaveBeenCalledTimes(4);
    });

    it('handles update classId change, P2002 conflict on update, and non-FK error rethrow on remove', async () => {
      prisma.tuitionRate.findUnique.mockResolvedValue(sampleRate);
      prisma.invoice.count.mockResolvedValue(0);
      prisma.tuitionRate.findFirst.mockResolvedValue(null);
      prisma.tuitionRate.update.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('uq', { code: 'P2002', clientVersion: '6.12.0' }),
      );
      await expect(
        service.update(admin, 'tr-1', { classId: 'class-2', period: '2026-11', status: 'PAUSED' }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.tuitionRate.delete.mockRejectedValueOnce(new Error('db down'));
      await expect(service.remove(admin, 'tr-1')).rejects.toThrow('db down');
    });
  });
});
