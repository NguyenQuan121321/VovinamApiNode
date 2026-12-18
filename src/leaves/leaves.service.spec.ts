import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ScopeService } from '../auth/scope/scope.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StudentOwnershipService } from '../students/student-ownership.service';
import { LeavesService } from './leaves.service';

function makePrismaMock() {
  const tx = {
    user: { findUnique: jest.fn() },
    leaveRequest: {
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
  };
  const prisma = {
    trainingSchedule: { findUnique: jest.fn() },
    enrollment: { findMany: jest.fn() },
    leaveRequest: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg as Promise<unknown>[])
      : (arg as (t: typeof tx) => unknown)(tx),
  );
  return { prisma, tx };
}

describe('LeavesService', () => {
  let prisma: ReturnType<typeof makePrismaMock>['prisma'];
  let tx: ReturnType<typeof makePrismaMock>['tx'];
  let audit: { record: jest.Mock };
  let ownership: { assertCanAccess: jest.Mock };
  let scope: { resolve: jest.Mock; assertCanAccessClass: jest.Mock };
  let service: LeavesService;

  const studentCaller = {
    id: 'stu-u1',
    role: 'STUDENT',
    sessionId: 's',
    jti: 'j',
  } as AuthenticatedUser;
  const instructorCaller = {
    id: 'inst-1',
    role: 'INSTRUCTOR',
    sessionId: 's',
    jti: 'j',
  } as AuthenticatedUser;
  const adminCaller = {
    id: 'admin-1',
    role: 'ADMIN',
    sessionId: 's',
    jti: 'j',
  } as AuthenticatedUser;

  const sampleSchedule = {
    id: 'sch-1',
    classId: 'class-1',
    instructorId: 'inst-1',
    sessionDate: new Date('2026-09-29T00:00:00Z'),
    startsAt: new Date('2026-09-29T11:00:00Z'),
    endsAt: new Date('2026-09-29T12:30:00Z'),
    status: 'SCHEDULED',
    class: {
      id: 'class-1',
      name: 'Class A',
      status: 'ACTIVE',
      instructorId: 'inst-1',
      clubId: 'club-1',
      club: { id: 'club-1', name: 'Club 1', wardId: 'ward-1', ward: { provinceId: 'prov-1' } },
    },
    sessions: [],
  };

  const sampleRequest = {
    id: 'lr-1',
    studentId: 'sp-1',
    classId: 'class-1',
    scheduleId: 'sch-1',
    requestedByUserId: 'stu-u1',
    sessionDate: new Date('2026-09-29T00:00:00Z'),
    reason: 'School exam',
    status: 'PENDING',
    version: 1,
    reviewedByUserId: null,
    reviewedName: null,
    reviewedRole: null,
    reviewedAt: null,
    reviewNote: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    student: { id: 'sp-1', studentCode: 'VS-1', fullName: 'Nguyen Van A', userId: 'stu-u1' },
    class: sampleSchedule.class,
    schedule: sampleSchedule,
  };

  beforeEach(() => {
    ({ prisma, tx } = makePrismaMock());
    audit = { record: jest.fn() };
    ownership = { assertCanAccess: jest.fn().mockResolvedValue(undefined) };
    scope = {
      resolve: jest.fn().mockResolvedValue({
        level: 'SELF',
        provinceId: 'prov-1',
        personId: null,
        studentIds: ['sp-1'],
      }),
      assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
    };
    service = new LeavesService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      ownership as unknown as StudentOwnershipService,
      scope as unknown as ScopeService,
    );
    tx.user.findUnique.mockResolvedValue({
      email: 'inst@example.com',
      person: { fullName: 'Coach A' },
    });
  });

  it('validates schedule/class match, open session, enrollment, and uniqueness on create', async () => {
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce({
      ...sampleSchedule,
      classId: 'other-class',
    });
    await expect(
      service.create(studentCaller, {
        studentId: 'sp-1',
        classId: 'class-1',
        scheduleId: 'sch-1',
        reason: 'Exam',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Closed attendance session -> 409
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce({
      ...sampleSchedule,
      sessions: [{ status: 'CLOSED' }],
    });
    await expect(
      service.create(studentCaller, {
        studentId: 'sp-1',
        classId: 'class-1',
        scheduleId: 'sch-1',
        reason: 'Exam',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Not enrolled on sessionDate -> 409
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce(sampleSchedule);
    prisma.enrollment.findMany.mockResolvedValueOnce([]);
    await expect(
      service.create(studentCaller, {
        studentId: 'sp-1',
        classId: 'class-1',
        scheduleId: 'sch-1',
        reason: 'Exam',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Exclusion constraint 23P01 -> 409
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce(sampleSchedule);
    prisma.enrollment.findMany.mockResolvedValueOnce([
      { enrolledAt: new Date('2026-09-01T00:00:00Z'), leftAt: null, cancelledAt: null },
    ]);
    prisma.leaveRequest.findFirst.mockResolvedValueOnce(null);
    prisma.leaveRequest.create.mockRejectedValueOnce(
      new Prisma.PrismaClientUnknownRequestError('leave_requests_one_valid_schedule_excl (23P01)', {
        clientVersion: '6.12.0',
      }),
    );
    await expect(
      service.create(studentCaller, {
        studentId: 'sp-1',
        classId: 'class-1',
        scheduleId: 'sch-1',
        reason: 'Exam',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Happy path
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce(sampleSchedule);
    prisma.enrollment.findMany.mockResolvedValueOnce([
      { enrolledAt: new Date('2026-09-01T00:00:00Z'), leftAt: null, cancelledAt: null },
    ]);
    prisma.leaveRequest.findFirst.mockResolvedValueOnce(null);
    prisma.leaveRequest.create.mockResolvedValueOnce(sampleRequest);

    const created = await service.create(studentCaller, {
      studentId: 'sp-1',
      classId: 'class-1',
      scheduleId: 'sch-1',
      reason: 'School exam',
    });
    expect(created).toMatchObject({ id: 'lr-1', scheduleId: 'sch-1', version: 1 });
  });

  it('enforces expectedVersion optimistic locking on approve and mandatory reason on reject', async () => {
    scope.resolve.mockResolvedValue({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: ['class-1'],
    });

    await expect(
      service.reject(instructorCaller, 'lr-1', { expectedVersion: 1, reason: '   ' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.leaveRequest.findUnique.mockResolvedValue(sampleRequest);
    await expect(
      service.approve(instructorCaller, 'lr-1', { expectedVersion: 99 }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Concurrent race where updateMany returns count = 0 -> 409
    prisma.enrollment.findMany.mockResolvedValue([
      { enrolledAt: new Date('2026-09-01T00:00:00Z'), leftAt: null, cancelledAt: null },
    ]);
    tx.leaveRequest.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.approve(instructorCaller, 'lr-1', { expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Successful approve bumps version and stamps reviewer snapshot
    tx.leaveRequest.updateMany.mockResolvedValueOnce({ count: 1 });
    tx.leaveRequest.findUniqueOrThrow.mockResolvedValueOnce({
      ...sampleRequest,
      status: 'APPROVED',
      version: 2,
      reviewedByUserId: 'inst-1',
      reviewedName: 'Coach A',
      reviewedRole: 'INSTRUCTOR',
      reviewedAt: new Date(),
    });
    const approved = await service.approve(instructorCaller, 'lr-1', {
      expectedVersion: 1,
      note: 'OK',
    });
    expect(approved).toMatchObject({
      status: 'APPROVED',
      version: 2,
      reviewedName: 'Coach A',
      reviewedRole: 'INSTRUCTOR',
    });

    // SELF cannot approve/reject -> 403
    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: ['sp-1'],
    });
    await expect(
      service.approve(studentCaller, 'lr-1', { expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lists, gets, updates, cancels, and deletes leaves with 404 isolation', async () => {
    scope.resolve.mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' });
    prisma.leaveRequest.count.mockResolvedValue(1);
    prisma.leaveRequest.findMany.mockResolvedValue([sampleRequest]);

    const list = await service.list(adminCaller, { page: 1, limit: 20, month: '2026-09' });
    expect(list.total).toBe(1);

    prisma.leaveRequest.findUnique.mockResolvedValue(sampleRequest);
    const detail = await service.getById(adminCaller, 'lr-1');
    expect(detail.id).toBe('lr-1');

    prisma.trainingSchedule.findUnique.mockResolvedValue(sampleSchedule);
    prisma.enrollment.findMany.mockResolvedValue([
      { enrolledAt: new Date('2026-09-01T00:00:00Z'), leftAt: null, cancelledAt: null },
    ]);
    tx.leaveRequest.updateMany.mockResolvedValueOnce({ count: 1 });
    tx.leaveRequest.findUniqueOrThrow.mockResolvedValueOnce({
      ...sampleRequest,
      reason: 'Updated reason',
      version: 2,
    });
    const updated = await service.update(adminCaller, 'lr-1', { reason: 'Updated reason' });
    expect(updated).toMatchObject({ reason: 'Updated reason', version: 2 });

    tx.leaveRequest.updateMany.mockResolvedValueOnce({ count: 1 });
    tx.leaveRequest.findUniqueOrThrow.mockResolvedValueOnce({
      ...sampleRequest,
      status: 'CANCELLED',
      version: 2,
    });
    const cancelled = await service.cancel(adminCaller, 'lr-1');
    expect(cancelled).toMatchObject({ status: 'CANCELLED' });

    // Closed session blocks delete (409)
    prisma.leaveRequest.findUnique.mockResolvedValueOnce({
      ...sampleRequest,
      schedule: { ...sampleSchedule, sessions: [{ status: 'CLOSED' }] },
    });
    await expect(service.delete(adminCaller, 'lr-1')).rejects.toBeInstanceOf(ConflictException);

    prisma.leaveRequest.findUnique.mockResolvedValueOnce(null);
    await expect(service.getById(adminCaller, 'missing')).rejects.toBeInstanceOf(NotFoundException);

    // Reject path stamps REJECTED + reason + reviewer
    prisma.leaveRequest.findUnique.mockResolvedValue(sampleRequest);
    prisma.enrollment.findMany.mockResolvedValue([
      { enrolledAt: new Date('2026-09-01T00:00:00Z'), leftAt: null, cancelledAt: null },
    ]);
    tx.leaveRequest.updateMany.mockResolvedValueOnce({ count: 1 });
    tx.leaveRequest.findUniqueOrThrow.mockResolvedValueOnce({
      ...sampleRequest,
      status: 'REJECTED',
      version: 2,
      reviewNote: 'Missing proof',
      reviewedByUserId: 'admin-1',
      reviewedName: 'Coach A',
      reviewedRole: 'ADMIN',
      reviewedAt: new Date(),
    });
    const rejected = await service.reject(adminCaller, 'lr-1', {
      expectedVersion: 1,
      reason: 'Missing proof',
    });
    expect(rejected).toMatchObject({ status: 'REJECTED', reviewNote: 'Missing proof' });

    // Empty update -> 400; non-PENDING update -> 409
    await expect(service.update(adminCaller, 'lr-1', {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    prisma.leaveRequest.findUnique.mockResolvedValueOnce({ ...sampleRequest, status: 'APPROVED' });
    await expect(
      service.update(adminCaller, 'lr-1', { reason: 'Late edit' }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Delete allowed when session is OPEN and request is PENDING
    prisma.leaveRequest.findUnique.mockResolvedValueOnce(sampleRequest);
    tx.leaveRequest.deleteMany.mockResolvedValueOnce({ count: 1 });
    await expect(service.delete(adminCaller, 'lr-1')).resolves.toEqual({
      id: 'lr-1',
      deleted: true,
    });

    // Race-guard: concurrent non-PENDING update/cancel/delete rejects with 409
    prisma.leaveRequest.findUnique.mockResolvedValueOnce(sampleRequest);
    tx.leaveRequest.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.cancel(adminCaller, 'lr-1')).rejects.toBeInstanceOf(ConflictException);

    // List filters across WARD/CLUB/ASSIGNED/SELF
    for (const resolved of [
      { level: 'WARD', provinceId: 'prov-1', wardIds: [] },
      { level: 'WARD', provinceId: 'prov-1', wardIds: ['ward-1'] },
      { level: 'CLUB', provinceId: 'prov-1', clubId: null },
      { level: 'CLUB', provinceId: 'prov-1', clubId: 'club-1' },
      { level: 'ASSIGNED', provinceId: 'prov-1', clubIds: [], classIds: ['class-1'] },
      { level: 'SELF', provinceId: 'prov-1', personId: null, studentIds: [] },
      { level: 'SELF', provinceId: 'prov-1', personId: null, studentIds: ['sp-1'] },
    ]) {
      scope.resolve.mockResolvedValueOnce(resolved);
      prisma.leaveRequest.count.mockResolvedValueOnce(0);
      prisma.leaveRequest.findMany.mockResolvedValueOnce([]);
      await service.list(adminCaller, {
        page: 1,
        limit: 20,
        status: 'PENDING',
        classId: 'class-1',
        scheduleId: 'sch-1',
        search: 'exam',
      });
    }

    // Concurrent race guards on update/delete + fresh schedule CLOSED inside decide
    prisma.leaveRequest.findUnique.mockResolvedValue(sampleRequest);
    tx.leaveRequest.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.update(adminCaller, 'lr-1', { reason: 'Updated race' }),
    ).rejects.toBeInstanceOf(ConflictException);

    tx.leaveRequest.deleteMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.delete(adminCaller, 'lr-1')).rejects.toBeInstanceOf(ConflictException);
  });
});
