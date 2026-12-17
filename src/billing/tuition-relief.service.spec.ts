import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ReviewState } from '@prisma/client';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ScopeService } from '../auth/scope/scope.service';
import type { StudentOwnershipService } from '../students/student-ownership.service';
import { PrismaService } from '../prisma/prisma.service';
import { TuitionReliefService } from './tuition-relief.service';

const admin1: AuthenticatedUser = {
  id: 'admin-1',
  role: 'ADMIN',
  roleId: 'r-admin',
  sessionId: 's-1',
  jti: 'j-1',
};
const admin2: AuthenticatedUser = {
  id: 'admin-2',
  role: 'ADMIN',
  roleId: 'r-admin',
  sessionId: 's-2',
  jti: 'j-2',
};
const master: AuthenticatedUser = {
  id: 'master-1',
  role: 'MASTER',
  roleId: 'r-master',
  sessionId: 's-3',
  jti: 'j-3',
};
const instructor: AuthenticatedUser = {
  id: 'inst-1',
  role: 'INSTRUCTOR',
  roleId: 'r-inst',
  sessionId: 's-4',
  jti: 'j-4',
};
const studentUser: AuthenticatedUser = {
  id: 'student-u-1',
  role: 'STUDENT',
  roleId: 'r-student',
  sessionId: 's-5',
  jti: 'j-5',
};

const sampleRelief = {
  id: 'rel-1',
  studentId: 'sp-1',
  classId: 'class-1',
  period: new Date('2026-10-01T00:00:00.000Z'),
  reliefType: 'REDUCTION' as const,
  percent: new Prisma.Decimal(25),
  reason: 'Gia đình chính sách',
  submittedBy: 'inst-1',
  status: ReviewState.PENDING,
  reviewedBy: null,
  reviewedName: null,
  reviewedRole: null,
  reviewedAt: null,
  reviewReason: null,
  version: 1,
  createdAt: new Date('2026-09-25T00:00:00.000Z'),
  student: { id: 'sp-1', studentCode: 'VS-0001', fullName: 'Nguyễn Văn A' },
  class: {
    id: 'class-1',
    name: 'Lớp A1',
    instructorId: 'inst-1',
    clubId: 'club-1',
    club: { id: 'club-1', name: 'CLB Q1', wardId: 'ward-1', ward: { provinceId: 'prov-1' } },
  },
  submittedByUser: {
    id: 'inst-1',
    email: 'inst@example.com',
    role: 'INSTRUCTOR',
    scopeLevel: 'ASSIGNED',
    provinceId: 'prov-1',
    roleRef: { code: 'INSTRUCTOR' },
    person: { fullName: 'HLV A' },
  },
};

function makePrismaMock() {
  const mock = {
    tuitionRelief: {
      count: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    class: { findUnique: jest.fn() },
    studentProfile: { findFirst: jest.fn() },
    enrollment: { findMany: jest.fn() },
    user: { findUnique: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(),
  };
  mock.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg) ? Promise.all(arg) : (arg as (tx: unknown) => unknown)(mock),
  );
  return mock;
}

describe('TuitionReliefService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let audit: { record: jest.Mock };
  let scope: {
    resolve: jest.Mock;
    assertCanAccessClass: jest.Mock;
  };
  let ownership: { assertCanAccess: jest.Mock };
  let service: TuitionReliefService;

  beforeEach(() => {
    prisma = makePrismaMock();
    audit = { record: jest.fn() };
    scope = {
      resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' }),
      assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
    };
    ownership = { assertCanAccess: jest.fn().mockResolvedValue(undefined) };
    service = new TuitionReliefService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      scope as unknown as ScopeService,
      ownership as unknown as StudentOwnershipService,
    );
  });

  describe('list & getById', () => {
    it('lists reliefs with filters and serializes Decimal percent as number', async () => {
      prisma.tuitionRelief.count.mockResolvedValue(1);
      prisma.tuitionRelief.findMany.mockResolvedValue([sampleRelief]);

      const res = await service.list(admin1, {
        page: 1,
        limit: 20,
        classId: 'class-1',
        studentId: 'sp-1',
        status: 'PENDING',
        period: '2026-10',
        search: 'chính sách',
      });
      expect(res.total).toBe(1);
      expect(res.items[0]).toMatchObject({ id: 'rel-1', percent: 25, period: '2026-10-01' });
    });

    it('returns empty for empty WARD/SELF and 404s foreign detail', async () => {
      scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: [] });
      await expect(service.list(master, { page: 1, limit: 20 })).resolves.toMatchObject({
        items: [],
        total: 0,
      });

      prisma.tuitionRelief.findUnique.mockResolvedValue(null);
      await expect(service.getById(admin1, 'missing')).rejects.toBeInstanceOf(NotFoundException);

      prisma.tuitionRelief.findUnique.mockResolvedValue(sampleRelief);
      scope.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: 'prov-1',
        personId: 'p-1',
        studentIds: ['other-sp'],
      });
      await expect(service.getById(studentUser, 'rel-1')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('create', () => {
    const validDto = {
      studentId: 'sp-1',
      classId: 'class-1',
      period: '2026-10-15',
      reliefType: 'REDUCTION' as const,
      percent: 25,
      reason: 'Policy relief',
    };

    it('validates SELF rejection, blank reason, and EXEMPTION/REDUCTION percent bounds', async () => {
      scope.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: 'prov-1',
        personId: 'p-1',
        studentIds: ['sp-1'],
      });
      await expect(service.create(studentUser, validDto)).rejects.toBeInstanceOf(
        ForbiddenException,
      );

      await expect(service.create(admin1, { ...validDto, reason: '   ' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(
        service.create(admin1, { ...validDto, reliefType: 'EXEMPTION', percent: 50 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.create(admin1, { ...validDto, percent: 0 })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.create(admin1, { ...validDto, percent: 100 })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('requires active enrollment in the month and at most 1 PENDING/APPROVED relief', async () => {
      scope.resolve.mockResolvedValue({
        level: 'ASSIGNED',
        provinceId: 'prov-1',
        clubIds: ['club-1'],
        classIds: ['class-1'],
      });
      prisma.class.findUnique.mockResolvedValue({ instructorId: 'inst-1' });
      prisma.studentProfile.findFirst.mockResolvedValue({ id: 'sp-1' });
      prisma.enrollment.findMany.mockResolvedValue([]);

      await expect(service.create(instructor, validDto)).rejects.toBeInstanceOf(ConflictException);

      prisma.enrollment.findMany.mockResolvedValue([
        { enrolledAt: new Date('2026-10-01T00:00:00Z'), leftAt: null, cancelledAt: null },
      ]);
      prisma.tuitionRelief.findFirst.mockResolvedValue({ id: 'rel-existing' });
      await expect(service.create(instructor, validDto)).rejects.toBeInstanceOf(ConflictException);

      prisma.tuitionRelief.findFirst.mockResolvedValue(null);
      prisma.tuitionRelief.create.mockResolvedValue(sampleRelief);
      await expect(service.create(instructor, validDto)).resolves.toMatchObject({
        id: 'rel-1',
        status: 'PENDING',
        version: 1,
      });
    });
  });

  describe('approve & reject', () => {
    it('blocks self-approval and insufficient authority with 403', async () => {
      prisma.tuitionRelief.findUnique.mockResolvedValue(sampleRelief);

      // Submitter tries to approve own proposal
      scope.resolve.mockResolvedValueOnce({
        level: 'ASSIGNED',
        provinceId: 'prov-1',
        clubIds: ['club-1'],
        classIds: ['class-1'],
      });
      await expect(
        service.approve(instructor, 'rel-1', { expectedVersion: 1 }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // Peer MASTER tries to approve MASTER's proposal (3 is not > 3)
      prisma.tuitionRelief.findUnique.mockResolvedValue({
        ...sampleRelief,
        submittedBy: 'master-other',
        submittedByUser: {
          ...sampleRelief.submittedByUser,
          id: 'master-other',
          role: 'MASTER',
          scopeLevel: 'WARD',
          roleRef: { code: 'MASTER' },
        },
      });
      scope.resolve.mockResolvedValueOnce({
        level: 'WARD',
        provinceId: 'prov-1',
        wardIds: ['ward-1'],
      });
      await expect(service.approve(master, 'rel-1', { expectedVersion: 1 })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('allows peer ADMIN in same province and enforces expectedVersion 409 & reject reason 400', async () => {
      const adminSubmitted = {
        ...sampleRelief,
        submittedBy: 'admin-1',
        submittedByUser: {
          ...sampleRelief.submittedByUser,
          id: 'admin-1',
          role: 'ADMIN',
          scopeLevel: 'PROVINCE',
          provinceId: 'prov-1',
          roleRef: { code: 'ADMIN' },
        },
      };
      prisma.tuitionRelief.findUnique.mockResolvedValue(adminSubmitted);

      await expect(
        service.reject(admin2, 'rel-1', { expectedVersion: 1, reason: '   ' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Stale version -> 409
      prisma.tuitionRelief.findUnique.mockResolvedValueOnce(adminSubmitted).mockResolvedValueOnce({
        id: 'rel-1',
        status: ReviewState.PENDING,
        version: 2,
        studentId: 'sp-1',
        classId: 'class-1',
      });
      await expect(service.approve(admin2, 'rel-1', { expectedVersion: 1 })).rejects.toBeInstanceOf(
        ConflictException,
      );

      // Happy path approve
      prisma.tuitionRelief.findUnique.mockResolvedValueOnce(adminSubmitted).mockResolvedValueOnce({
        id: 'rel-1',
        status: ReviewState.PENDING,
        version: 1,
        studentId: 'sp-1',
        classId: 'class-1',
      });
      prisma.enrollment.findMany.mockResolvedValue([
        { enrolledAt: new Date('2026-10-01T00:00:00Z'), leftAt: null, cancelledAt: null },
      ]);
      prisma.user.findUnique.mockResolvedValue({
        email: 'admin2@example.com',
        person: { fullName: 'Admin Two' },
      });
      prisma.tuitionRelief.update.mockResolvedValue({
        ...adminSubmitted,
        status: ReviewState.APPROVED,
        reviewedBy: 'admin-2',
        reviewedName: 'Admin Two',
        reviewedRole: 'ADMIN',
        version: 2,
      });

      const approved = await service.approve(admin2, 'rel-1', { expectedVersion: 1 });
      expect(approved).toMatchObject({
        status: 'APPROVED',
        reviewedBy: 'admin-2',
        version: 2,
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'tuition_relief_approved', success: true }),
      );
    });

    it('covers reject happy path, already-reviewed 409, and cross-unit 404 isolation', async () => {
      prisma.tuitionRelief.findUnique.mockResolvedValueOnce(sampleRelief).mockResolvedValueOnce({
        id: 'rel-1',
        status: ReviewState.APPROVED,
        version: 1,
        studentId: 'sp-1',
        classId: 'class-1',
      });
      await expect(
        service.reject(master, 'rel-1', { expectedVersion: 1, reason: 'Already handled' }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.tuitionRelief.findUnique.mockResolvedValueOnce(sampleRelief).mockResolvedValueOnce({
        id: 'rel-1',
        status: ReviewState.PENDING,
        version: 1,
        studentId: 'sp-1',
        classId: 'class-1',
      });
      prisma.user.findUnique.mockResolvedValue({
        email: 'master@example.com',
        person: { fullName: 'Master One' },
      });
      prisma.tuitionRelief.update.mockResolvedValue({
        ...sampleRelief,
        status: ReviewState.REJECTED,
        reviewedBy: 'master-1',
        reviewedName: 'Master One',
        reviewedRole: 'MASTER',
        reviewReason: 'Insufficient evidence',
        version: 2,
      });
      const rejected = await service.reject(master, 'rel-1', {
        expectedVersion: 1,
        reason: 'Insufficient evidence',
      });
      expect(rejected).toMatchObject({ status: 'REJECTED', version: 2 });

      // Cross-province, cross-ward, cross-club, cross-instructor -> 404
      prisma.tuitionRelief.findUnique.mockResolvedValue(sampleRelief);
      scope.resolve.mockResolvedValueOnce({ level: 'PROVINCE', provinceId: 'prov-other' });
      await expect(service.getById(admin1, 'rel-1')).rejects.toBeInstanceOf(NotFoundException);

      scope.resolve.mockResolvedValueOnce({
        level: 'WARD',
        provinceId: 'prov-1',
        wardIds: ['ward-other'],
      });
      await expect(service.getById(master, 'rel-1')).rejects.toBeInstanceOf(NotFoundException);

      scope.resolve.mockResolvedValueOnce({
        level: 'CLUB',
        provinceId: 'prov-1',
        clubId: 'club-other',
      });
      await expect(service.getById(master, 'rel-1')).rejects.toBeInstanceOf(NotFoundException);

      scope.resolve.mockResolvedValueOnce({
        level: 'ASSIGNED',
        provinceId: 'prov-1',
        clubIds: [],
        classIds: [],
      });
      await expect(
        service.getById({ ...instructor, id: 'other-inst' }, 'rel-1'),
      ).rejects.toBeInstanceOf(NotFoundException);

      // List scopes: CLUB, ASSIGNED, SELF
      prisma.tuitionRelief.count.mockResolvedValue(0);
      prisma.tuitionRelief.findMany.mockResolvedValue([]);
      scope.resolve.mockResolvedValueOnce({
        level: 'CLUB',
        provinceId: 'prov-1',
        clubId: 'club-1',
      });
      await service.list(master, { page: 1, limit: 20, month: '2026-10' });
      scope.resolve.mockResolvedValueOnce({
        level: 'ASSIGNED',
        provinceId: 'prov-1',
        clubIds: ['club-1'],
        classIds: ['class-1'],
      });
      await service.list(instructor, { page: 1, limit: 20 });
      scope.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: 'prov-1',
        personId: 'p-1',
        studentIds: [],
      });
      await expect(service.list(studentUser, { page: 1, limit: 20 })).resolves.toMatchObject({
        items: [],
        total: 0,
      });
    });
  });
});
