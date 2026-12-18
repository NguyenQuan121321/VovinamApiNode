import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { EnrollmentsService } from './enrollments.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { addDaysToYmd, getVietnamTodayDateString } from './vietnam-time';

const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;

const cls = {
  id: 'class-1',
  name: 'White Belt A',
  instructorId: 'inst-1',
  clubId: 'club-1',
  capacity: 2,
  status: 'ACTIVE',
  club: { name: 'Club 1', wardId: 'w-1', ward: { provinceId: 'prov-1' } },
};

const profile = {
  id: 'sp-1',
  userId: null,
  personId: 'per-1',
  studentCode: 'VS-12345678',
  provinceId: 'prov-1',
  clubId: 'club-1',
  fullName: 'Tran Thi C',
  dob: new Date('2013-01-01'),
  gender: 'FEMALE',
  phone: null,
  address: null,
  parentName: 'Tran Van Ba',
  parentPhone: '0901112223',
  emergencyContactName: null,
  emergencyContactPhone: null,
  medicalNotes: null,
  currentBeltRankId: null,
  inviteCode: 'ABCD2345',
  joinedAt: new Date(),
  status: 'ACTIVE',
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  person: { email: null },
};

const createdEnrollment = {
  id: 'e-1',
  studentId: 'sp-1',
  classId: 'class-1',
  enrolledAt: new Date('2026-12-01T00:00:00.000Z'),
  leftAt: null,
  cancelledAt: null,
  cancelledBy: null,
  cancellationReason: null,
  student: profile,
  class: cls,
};

function makePrismaMock() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    class: { findUnique: jest.fn() },
    studentProfile: { findFirst: jest.fn(), update: jest.fn() },
    attendanceSession: { findFirst: jest.fn() },
    attendanceEntry: { findFirst: jest.fn(), count: jest.fn() },
    enrollment: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  };
  const prisma = {
    class: { findUnique: jest.fn() },
    enrollment: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
    },
    attendanceEntry: { findFirst: jest.fn(), count: jest.fn() },
    $transaction: jest.fn(),
  };
  return { prisma, tx };
}

function makeScopeMock() {
  return {
    resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' }),
    assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
    assertCanAccessStudent: jest.fn().mockResolvedValue(undefined),
  };
}

function makeService(
  prisma: ReturnType<typeof makePrismaMock>['prisma'],
  tx: ReturnType<typeof makePrismaMock>['tx'],
  scope: ReturnType<typeof makeScopeMock>,
) {
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg as Promise<unknown>[])
      : (arg as (tx: unknown) => unknown)(tx),
  );
  const audit = { record: jest.fn() };
  return {
    service: new EnrollmentsService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      scope as unknown as ScopeService,
    ),
    auditRecord: audit.record as jest.Mock,
  };
}

describe('EnrollmentsService', () => {
  let prisma: ReturnType<typeof makePrismaMock>['prisma'];
  let tx: ReturnType<typeof makePrismaMock>['tx'];
  let scope: ReturnType<typeof makeScopeMock>;
  let service: EnrollmentsService;
  let auditRecord: jest.Mock;

  const dto = { studentId: 'sp-1', classId: 'class-1', joinedOn: '2026-12-20' };

  beforeEach(() => {
    ({ prisma, tx } = makePrismaMock());
    scope = makeScopeMock();
    ({ service, auditRecord } = makeService(prisma, tx, scope));
    tx.class.findUnique.mockResolvedValue(cls);
    tx.studentProfile.findFirst.mockResolvedValue(profile);
    tx.attendanceSession.findFirst.mockResolvedValue(null);
    tx.enrollment.findFirst.mockResolvedValue(null);
    tx.enrollment.findMany.mockResolvedValue([]);
    tx.enrollment.create.mockResolvedValue(createdEnrollment);
  });

  it('enrolls an active student into an active class with FOR UPDATE lock', async () => {
    const res = await service.create(admin, dto);
    expect(res).toMatchObject({ id: 'e-1', className: 'White Belt A' });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'enrollment_created', success: true }),
    );
  });

  it('rejects backdating into closed attendance sessions and maps 23P01 GiST races to 409', async () => {
    tx.attendanceSession.findFirst.mockResolvedValueOnce({ scheduleId: 'sch-1' });
    await expect(service.create(admin, dto)).rejects.toBeInstanceOf(ConflictException);

    tx.attendanceSession.findFirst.mockResolvedValue(null);
    tx.enrollment.create.mockRejectedValueOnce(
      new Prisma.PrismaClientUnknownRequestError('enrollments_period_overlap_excl (23P01)', {
        clientVersion: '6.12.0',
      }),
    );
    await expect(service.create(admin, dto)).rejects.toBeInstanceOf(ConflictException);
  });

  it('enforces interval capacity over [joinedOn, leftOn)', async () => {
    tx.enrollment.findMany.mockResolvedValue([
      { enrolledAt: new Date('2026-12-01T00:00:00Z'), leftAt: null },
      { enrolledAt: new Date('2026-12-25T00:00:00Z'), leftAt: null },
    ]);
    await expect(service.create(admin, dto)).rejects.toBeInstanceOf(ConflictException);
  });

  it('updates leftOn after joinedOn and rejects cutting off dates with attendance entries', async () => {
    prisma.enrollment.findUnique.mockResolvedValue({
      id: 'e-1',
      studentId: 'sp-1',
      classId: 'class-1',
      enrolledAt: new Date('2026-12-10T00:00:00Z'),
      cancelledAt: null,
    });
    await expect(service.update(admin, 'e-1', { leftOn: '2026-12-10' })).rejects.toBeInstanceOf(
      BadRequestException,
    );

    tx.enrollment.findUnique.mockResolvedValue({ id: 'e-1', cancelledAt: null });
    tx.attendanceEntry.findFirst.mockResolvedValueOnce({ scheduleId: 'sch-1' });
    await expect(service.update(admin, 'e-1', { leftOn: '2026-12-15' })).rejects.toBeInstanceOf(
      ConflictException,
    );

    tx.attendanceEntry.findFirst.mockResolvedValueOnce(null);
    tx.enrollment.update.mockResolvedValue({
      ...createdEnrollment,
      leftAt: new Date('2026-12-15T00:00:00Z'),
    });
    await expect(service.update(admin, 'e-1', { leftOn: '2026-12-15' })).resolves.toMatchObject({
      leftOn: '2026-12-15',
    });
  });

  it('cancels only unused future enrollments and blocks started or attended ones', async () => {
    const today = getVietnamTodayDateString();
    const future = addDaysToYmd(today, 3);

    prisma.enrollment.findUnique.mockResolvedValueOnce({
      id: 'e-1',
      studentId: 'sp-1',
      classId: 'class-1',
      enrolledAt: new Date(`${today}T00:00:00Z`),
      leftAt: null,
      cancelledAt: null,
    });
    tx.enrollment.findUnique.mockResolvedValueOnce({
      id: 'e-1',
      enrolledAt: new Date(`${today}T00:00:00Z`),
      cancelledAt: null,
    });
    await expect(service.cancel(admin, 'e-1', 'Mistake')).rejects.toBeInstanceOf(ConflictException);

    prisma.enrollment.findUnique.mockResolvedValueOnce({
      id: 'e-future',
      studentId: 'sp-1',
      classId: 'class-1',
      enrolledAt: new Date(`${future}T00:00:00Z`),
      leftAt: null,
      cancelledAt: null,
    });
    tx.enrollment.findUnique.mockResolvedValueOnce({
      id: 'e-future',
      enrolledAt: new Date(`${future}T00:00:00Z`),
      cancelledAt: null,
    });
    tx.attendanceEntry.count.mockResolvedValueOnce(1);
    await expect(service.cancel(admin, 'e-future', 'Mistake')).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.enrollment.findUnique.mockResolvedValueOnce({
      id: 'e-future',
      studentId: 'sp-1',
      classId: 'class-1',
      enrolledAt: new Date(`${future}T00:00:00Z`),
      leftAt: null,
      cancelledAt: null,
    });
    tx.enrollment.findUnique.mockResolvedValueOnce({
      id: 'e-future',
      enrolledAt: new Date(`${future}T00:00:00Z`),
      cancelledAt: null,
    });
    tx.attendanceEntry.count.mockResolvedValueOnce(0);
    tx.enrollment.update.mockResolvedValue({
      ...createdEnrollment,
      id: 'e-future',
      enrolledAt: new Date(`${future}T00:00:00Z`),
      cancelledAt: new Date(),
      cancelledBy: admin.id,
      cancellationReason: 'Mistake',
    });
    const cancelled = await service.cancel(admin, 'e-future', 'Mistake');
    expect(cancelled).toMatchObject({ id: 'e-future', status: 'CANCELLED' });
  });

  it('batchTransfer processes sorted ids atomically, skips already-transferred, and reports per-id failures', async () => {
    prisma.class.findUnique.mockResolvedValue({
      id: 'class-2',
      status: 'ACTIVE',
      capacity: 10,
      clubId: 'club-1',
      club: { ward: { provinceId: 'prov-1' } },
    });

    prisma.enrollment.findUnique
      .mockResolvedValueOnce({
        id: 'e-1',
        studentId: 'sp-1',
        classId: 'class-1',
        enrolledAt: new Date('2026-12-01T00:00:00Z'),
        leftAt: null,
        cancelledAt: null,
        student: {
          id: 'sp-1',
          status: 'ACTIVE',
          deletedAt: null,
          provinceId: 'prov-1',
          clubId: 'club-1',
        },
      })
      .mockResolvedValueOnce({
        id: 'e-2',
        studentId: 'sp-2',
        classId: 'class-2', // already in target class -> skipped
        enrolledAt: new Date('2026-12-01T00:00:00Z'),
        leftAt: null,
        cancelledAt: null,
        student: {
          id: 'sp-2',
          status: 'ACTIVE',
          deletedAt: null,
          provinceId: 'prov-1',
          clubId: 'club-1',
        },
      })
      .mockResolvedValueOnce(null); // e-3 missing -> failed

    tx.enrollment.findUnique.mockResolvedValue({ id: 'e-1', leftAt: null, cancelledAt: null });
    tx.attendanceEntry.findFirst.mockResolvedValue(null);
    tx.attendanceSession.findFirst.mockResolvedValue(null);
    tx.enrollment.findFirst.mockResolvedValue(null);
    tx.enrollment.findMany.mockResolvedValue([]);
    tx.enrollment.update.mockResolvedValue({});
    tx.enrollment.create.mockResolvedValue({ id: 'e-new' });

    const result = await service.batchTransfer(admin, {
      targetClassId: 'class-2',
      ids: ['e-3', 'e-1', 'e-2'],
      effectiveDate: '2026-12-20',
    });

    expect(result.updated).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.failedIds).toEqual(['e-3']);
    expect(result.errors['e-3']).toBe('Enrollment not found');
  });

  it('lists enrollments across scopes and status filters', async () => {
    prisma.enrollment.findUnique.mockResolvedValue(createdEnrollment);
    await expect(service.getById(admin, 'e-1')).resolves.toMatchObject({ id: 'e-1' });
    prisma.enrollment.findUnique.mockResolvedValue(null);
    await expect(service.getById(admin, 'missing')).rejects.toBeInstanceOf(NotFoundException);

    prisma.enrollment.findMany.mockResolvedValue([createdEnrollment]);
    prisma.enrollment.count.mockResolvedValue(1);
    for (const status of ['CANCELLED', 'UPCOMING', 'LEFT', 'ACTIVE'] as const) {
      const page = await service.list(admin, {
        page: 1,
        limit: 20,
        classId: 'class-1',
        studentId: 'sp-1',
        clubId: 'club-1',
        wardId: 'w-1',
        status,
      });
      expect(page).toMatchObject({ total: 1 });
    }

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: [] });
    await expect(service.list(admin, { page: 1, limit: 20 })).resolves.toMatchObject({ total: 0 });
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: ['w-1'] });
    await service.list(admin, { page: 1, limit: 20 });

    scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: 'prov-1', clubId: null });
    await expect(service.list(admin, { page: 1, limit: 20 })).resolves.toMatchObject({ total: 0 });
    scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: 'prov-1', clubId: 'club-1' });
    await service.list(admin, { page: 1, limit: 20 });

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: ['club-1'],
      classIds: ['class-1'],
    });
    await service.list(admin, { page: 1, limit: 20 });

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: [],
    });
    await expect(service.list(admin, { page: 1, limit: 20 })).resolves.toMatchObject({ total: 0 });
    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: ['sp-1'],
    });
    await service.list(admin, { page: 1, limit: 20 });
  });

  it('covers create, update, cancel, and batchTransfer edge and error branches', async () => {
    await expect(
      service.create(admin, { ...dto, joinedOn: '2026-12-20', joinedAt: '2026-12-21' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    await expect(service.create(admin, dto)).rejects.toBeInstanceOf(ForbiddenException);

    tx.class.findUnique.mockResolvedValueOnce(null);
    await expect(service.create(admin, dto)).rejects.toBeInstanceOf(NotFoundException);
    tx.class.findUnique.mockResolvedValueOnce({ ...cls, status: 'PAUSED' });
    await expect(service.create(admin, dto)).rejects.toBeInstanceOf(ConflictException);

    tx.studentProfile.findFirst.mockResolvedValueOnce(null);
    await expect(service.create(admin, dto)).rejects.toBeInstanceOf(NotFoundException);
    tx.studentProfile.findFirst.mockResolvedValueOnce({ ...profile, status: 'PAUSED' });
    await expect(service.create(admin, dto)).rejects.toBeInstanceOf(ConflictException);
    tx.studentProfile.findFirst.mockResolvedValueOnce({ ...profile, provinceId: 'prov-2' });
    await expect(service.create(admin, dto)).rejects.toBeInstanceOf(BadRequestException);

    tx.enrollment.findFirst.mockResolvedValueOnce({ id: 'overlap' });
    await expect(service.create(admin, dto)).rejects.toBeInstanceOf(ConflictException);

    // Same-day cancelled row timestamp collision increments by +1ms
    tx.enrollment.findFirst.mockResolvedValueOnce(null);
    tx.enrollment.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ enrolledAt: new Date('2026-12-20T00:00:00.000Z') }]);
    await expect(service.create(admin, dto)).resolves.toMatchObject({ id: 'e-1' });
    expect(tx.enrollment.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          enrolledAt: new Date('2026-12-20T00:00:00.001Z'),
        }),
      }),
    );

    // update & cancel guards
    prisma.enrollment.findUnique.mockResolvedValueOnce(null);
    await expect(service.update(admin, 'missing', { leftOn: '2026-12-20' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.enrollment.findUnique.mockResolvedValueOnce({
      ...createdEnrollment,
      cancelledAt: new Date(),
    });
    await expect(service.update(admin, 'e-1', { leftOn: '2026-12-20' })).rejects.toBeInstanceOf(
      ConflictException,
    );

    await expect(service.cancel(admin, 'e-1', '   ')).rejects.toBeInstanceOf(BadRequestException);
    prisma.enrollment.findUnique.mockResolvedValueOnce(null);
    await expect(service.cancel(admin, 'missing', 'Reason')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.enrollment.findUnique.mockResolvedValueOnce({
      ...createdEnrollment,
      cancelledAt: new Date(),
    });
    await expect(service.cancel(admin, 'e-1', 'Reason')).rejects.toBeInstanceOf(ConflictException);

    // batchTransfer: inactive target class, idempotent skip, closed/inactive/cutoff/capacity/23P01 failures
    prisma.class.findUnique.mockResolvedValueOnce({ ...cls, id: 'class-2', status: 'PAUSED' });
    await expect(
      service.batchTransfer(admin, {
        targetClassId: 'class-2',
        ids: ['e-1'],
        effectiveDate: '2026-12-20',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.class.findUnique.mockResolvedValue({ ...cls, id: 'class-2', status: 'ACTIVE' });
    prisma.enrollment.findUnique
      .mockResolvedValueOnce({ ...createdEnrollment, id: 'e-cancel', cancelledAt: new Date() })
      .mockResolvedValueOnce({
        ...createdEnrollment,
        id: 'e-closed-same',
        leftAt: new Date('2026-12-20T00:00:00Z'),
      })
      .mockResolvedValueOnce({
        ...createdEnrollment,
        id: 'e-inactive-stu',
        student: { ...profile, status: 'PAUSED' },
      })
      .mockResolvedValueOnce({
        ...createdEnrollment,
        id: 'e-bad-date',
        enrolledAt: new Date('2026-12-25T00:00:00Z'),
      })
      .mockResolvedValueOnce({
        ...createdEnrollment,
        id: 'e-att-cutoff',
      })
      .mockResolvedValueOnce({
        ...createdEnrollment,
        id: 'e-closed-target',
      })
      .mockResolvedValueOnce({
        ...createdEnrollment,
        id: 'e-target-overlap',
      });

    prisma.enrollment.findFirst.mockResolvedValueOnce({ id: 'already-in-target' });
    tx.enrollment.findUnique.mockResolvedValue({ id: 'e-x', leftAt: null, cancelledAt: null });
    tx.attendanceEntry.findFirst.mockResolvedValueOnce({ scheduleId: 's' }).mockResolvedValue(null);
    tx.attendanceSession.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ scheduleId: 's' })
      .mockResolvedValue(null);
    tx.enrollment.findFirst.mockResolvedValueOnce({ id: 'overlap' });

    const transferRes = await service.batchTransfer(admin, {
      targetClassId: 'class-2',
      ids: [
        'e-cancel',
        'e-closed-same',
        'e-inactive-stu',
        'e-bad-date',
        'e-att-cutoff',
        'e-closed-target',
        'e-target-overlap',
      ],
      effectiveDate: '2026-12-20',
    });
    expect(transferRes.skipped).toBe(1);
    expect(transferRes.failedIds).toHaveLength(6);
  });

  it('restricts ASSIGNED enrollments strictly to instructorId, redacts contacts, and hides deleted students', async () => {
    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: ['club-1'],
      classIds: ['class-1'],
    });
    prisma.enrollment.findMany.mockResolvedValueOnce([createdEnrollment]);
    prisma.enrollment.count.mockResolvedValueOnce(1);
    const res = await service.list(
      { id: 'inst-1', role: 'CUSTOM_COACH', sessionId: 's', jti: 'j' } as AuthenticatedUser,
      { page: 1, limit: 20 },
    );
    expect((res.items[0]?.student as Record<string, unknown>)?.phone).toBeUndefined();
    expect(prisma.enrollment.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          AND: expect.arrayContaining([
            { student: { deletedAt: null } },
            { class: { instructorId: 'inst-1' } },
          ]),
        },
      }),
    );

    prisma.enrollment.findUnique.mockResolvedValueOnce({
      ...createdEnrollment,
      student: { ...profile, deletedAt: new Date() },
    });
    await expect(service.getById(admin, 'e-deleted')).rejects.toBeInstanceOf(NotFoundException);
  });
});
