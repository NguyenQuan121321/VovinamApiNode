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
import { AttendanceWorkflowService } from './attendance-workflow.service';

function makePrismaMock() {
  const tx = {
    attendanceSession: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    enrollment: {
      findMany: jest.fn(),
    },
    attendanceEntry: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
    },
    attendanceChange: {
      create: jest.fn(),
    },
    attendanceUnlockRequest: {
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      updateMany: jest.fn(),
    },
    leaveRequest: {
      findMany: jest.fn(),
    },
    trainingSchedule: {
      update: jest.fn(),
    },
    auditLog: {
      create: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
    },
  };

  const prisma = {
    trainingSchedule: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
    },
    enrollment: {
      findMany: jest.fn(),
    },
    attendanceEntry: {
      findMany: jest.fn(),
    },
    leaveRequest: {
      findMany: jest.fn(),
    },
    attendanceChange: {
      findMany: jest.fn(),
    },
    attendanceUnlockRequest: {
      findFirst: jest.fn(),
      create: jest.fn(),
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

describe('AttendanceWorkflowService', () => {
  let prisma: ReturnType<typeof makePrismaMock>['prisma'];
  let tx: ReturnType<typeof makePrismaMock>['tx'];
  let audit: { record: jest.Mock };
  let scope: { resolve: jest.Mock };
  let service: AttendanceWorkflowService;

  const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;
  const master = { id: 'master-1', role: 'MASTER', sessionId: 's', jti: 'j' } as AuthenticatedUser;
  const instructor = {
    id: 'inst-1',
    role: 'INSTRUCTOR',
    sessionId: 's',
    jti: 'j',
  } as AuthenticatedUser;
  const student = { id: 'stu-1', role: 'STUDENT', sessionId: 's', jti: 'j' } as AuthenticatedUser;

  const pastStart = new Date(Date.now() - 2 * 3_600_000);
  const pastEnd = new Date(Date.now() - 3_600_000);
  const futureStart = new Date(Date.now() + 3_600_000);
  const futureEnd = new Date(Date.now() + 2 * 3_600_000);

  const baseSchedule = {
    id: 'sch-1',
    classId: 'class-1',
    instructorId: 'inst-1',
    venueId: 'venue-1',
    sessionDate: new Date('2026-09-22T00:00:00Z'),
    startsAt: pastStart,
    endsAt: pastEnd,
    status: 'SCHEDULED',
    createdAt: new Date(),
    class: {
      id: 'class-1',
      name: 'Class A',
      instructorId: 'inst-1',
      clubId: 'club-1',
      club: { id: 'club-1', name: 'Club 1', wardId: 'ward-1', ward: { provinceId: 'prov-1' } },
    },
    instructor: { id: 'inst-1', email: 'inst@example.com', person: { fullName: 'Coach A' } },
    venue: { id: 'venue-1', name: 'Hall 1' },
    sessions: [],
    unlockRequests: [],
  };

  beforeEach(() => {
    ({ prisma, tx } = makePrismaMock());
    audit = { record: jest.fn() };
    scope = { resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' }) };
    service = new AttendanceWorkflowService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      scope as unknown as ScopeService,
    );
    tx.user.findUnique.mockResolvedValue({
      email: 'admin@example.com',
      person: { fullName: 'Admin One' },
    });
  });

  it('lists dates and sessions within caller scope and forbids SELF', async () => {
    prisma.trainingSchedule.findMany.mockResolvedValueOnce([
      { sessionDate: new Date('2026-09-22T00:00:00Z'), sessions: [{ status: 'OPEN' }] },
      { sessionDate: new Date('2026-09-22T00:00:00Z'), sessions: [{ status: 'CLOSED' }] },
    ]);
    const dates = await service.listDates(admin, { month: '2026-09' });
    expect(dates.dates).toEqual(['2026-09-22']);
    expect(dates.items[0]).toEqual({
      date: '2026-09-22',
      totalSessions: 2,
      openSessions: 1,
      closedSessions: 1,
    });

    prisma.trainingSchedule.findMany.mockResolvedValueOnce([
      { ...baseSchedule, _count: { entries: 3 } },
    ]);
    const sessions = await service.listSessions(admin, { date: '2026-09-22' });
    expect(sessions.total).toBe(1);
    expect(sessions.items[0]).toMatchObject({ scheduleId: 'sch-1', entryCount: 3 });

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: [],
    });
    await expect(service.listDates(student, {})).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('builds session roster with approved leave indicators and hides foreign wards (404)', async () => {
    prisma.trainingSchedule.findUnique.mockResolvedValue(baseSchedule);
    prisma.enrollment.findMany.mockResolvedValue([
      {
        id: 'enr-1',
        studentId: 'sp-1',
        enrolledAt: new Date('2026-09-01T00:00:00Z'),
        leftAt: null,
        cancelledAt: null,
        student: { id: 'sp-1', studentCode: 'VS-1', fullName: 'Student 1' },
      },
      {
        id: 'enr-2',
        studentId: 'sp-2',
        enrolledAt: new Date('2026-09-23T00:00:00Z'),
        leftAt: null,
        cancelledAt: null,
        student: { id: 'sp-2', studentCode: 'VS-2', fullName: 'Future Student' },
      },
    ]);
    prisma.attendanceEntry.findMany.mockResolvedValue([]);
    prisma.leaveRequest.findMany.mockResolvedValue([
      { id: 'lr-1', studentId: 'sp-1', status: 'APPROVED', reason: 'Sick' },
    ]);
    prisma.attendanceChange.findMany.mockResolvedValue([]);

    const roster = await service.getSessionRoster(admin, 'sch-1');
    expect(roster.summary).toMatchObject({ totalEligible: 1, UNMARKED: 1 });
    expect((roster.roster as Array<Record<string, unknown>>)[0]).toMatchObject({
      studentId: 'sp-1',
      hasApprovedLeave: true,
      leaveStatus: 'APPROVED',
      status: 'UNMARKED',
    });

    scope.resolve.mockResolvedValueOnce({
      level: 'WARD',
      provinceId: 'prov-1',
      wardIds: ['other-ward'],
    });
    await expect(service.getSessionRoster(master, 'sch-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('marks present/late, enforces R6 post-unlock CORRECTION trail, and blocks future/closed sessions', async () => {
    await expect(
      service.markPresent(instructor, 'sch-1', { studentIds: ['sp-1', 'sp-1'] }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.trainingSchedule.findUnique.mockResolvedValueOnce({
      ...baseSchedule,
      startsAt: futureStart,
    });
    await expect(
      service.markPresent(instructor, 'sch-1', { studentIds: ['sp-1'] }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Normal OPEN session mark
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce(baseSchedule);
    tx.attendanceSession.findUnique.mockResolvedValueOnce(null);
    tx.attendanceSession.create.mockResolvedValueOnce({
      scheduleId: 'sch-1',
      status: 'OPEN',
      unlockedAt: null,
      unlockRequestId: null,
    });
    tx.enrollment.findMany.mockResolvedValueOnce([
      {
        id: 'enr-1',
        studentId: 'sp-1',
        enrolledAt: new Date('2026-09-01T00:00:00Z'),
        leftAt: null,
        cancelledAt: null,
      },
    ]);
    tx.attendanceEntry.findMany.mockResolvedValueOnce([]);
    tx.attendanceEntry.upsert.mockResolvedValueOnce({
      id: 'entry-1',
      scheduleId: 'sch-1',
      studentId: 'sp-1',
      enrollmentId: 'enr-1',
      status: 'PRESENT',
      confirmedAt: new Date(),
      confirmedBy: 'inst-1',
      note: null,
    });

    const openRes = await service.markPresent(instructor, 'sch-1', { studentIds: ['sp-1'] });
    expect(openRes.postUnlockTracked).toBe(false);
    expect(tx.attendanceChange.create).not.toHaveBeenCalled();

    // Post-unlock session mark -> must log CORRECTION to attendance_changes referencing unlockRequestId
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce(baseSchedule);
    tx.attendanceSession.findUnique.mockResolvedValueOnce({
      scheduleId: 'sch-1',
      status: 'OPEN',
      unlockedAt: new Date(),
      unlockRequestId: 'ur-1',
    });
    tx.enrollment.findMany.mockResolvedValueOnce([
      {
        id: 'enr-1',
        studentId: 'sp-1',
        enrolledAt: new Date('2026-09-01T00:00:00Z'),
        leftAt: null,
        cancelledAt: null,
      },
    ]);
    tx.attendanceEntry.findMany.mockResolvedValueOnce([
      { id: 'entry-1', studentId: 'sp-1', status: 'ABSENT', note: null },
    ]);
    tx.attendanceEntry.upsert.mockResolvedValueOnce({
      id: 'entry-1',
      scheduleId: 'sch-1',
      studentId: 'sp-1',
      enrollmentId: 'enr-1',
      status: 'LATE',
      confirmedAt: new Date(),
      confirmedBy: 'inst-1',
      note: 'Arrived late',
    });

    const postUnlockRes = await service.markPresent(instructor, 'sch-1', {
      studentIds: ['sp-1'],
      status: 'LATE',
      note: 'Arrived late',
    });
    expect(postUnlockRes.postUnlockTracked).toBe(true);
    expect(tx.attendanceChange.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        scheduleId: 'sch-1',
        studentId: 'sp-1',
        action: 'CORRECTION',
        beforeStatus: 'ABSENT',
        afterStatus: 'LATE',
        unlockRequestId: 'ur-1',
      }),
    });
  });

  it('undoes PRESENT/LATE marks with UNDO audit trail and closes session filling EXCUSED/ABSENT', async () => {
    prisma.trainingSchedule.findUnique.mockResolvedValue(baseSchedule);
    tx.attendanceSession.findUnique.mockResolvedValueOnce({
      scheduleId: 'sch-1',
      status: 'OPEN',
      unlockRequestId: null,
    });
    tx.attendanceEntry.findUnique.mockResolvedValueOnce({
      id: 'entry-1',
      scheduleId: 'sch-1',
      studentId: 'sp-1',
      status: 'PRESENT',
    });
    tx.attendanceEntry.update.mockResolvedValueOnce({
      id: 'entry-1',
      scheduleId: 'sch-1',
      studentId: 'sp-1',
      status: 'UNMARKED',
    });
    tx.attendanceChange.create.mockResolvedValueOnce({
      id: 'chg-1',
      scheduleId: 'sch-1',
      studentId: 'sp-1',
      action: 'UNDO',
      beforeStatus: 'PRESENT',
      afterStatus: 'UNMARKED',
      reason: 'Typo',
      actorId: 'inst-1',
      actorName: 'Admin One',
      unlockRequestId: null,
      createdAt: new Date(),
    });

    const undoRes = await service.undoMark(instructor, 'sch-1', {
      studentId: 'sp-1',
      reason: 'Typo',
    });
    expect(undoRes.entry).toMatchObject({ status: 'UNMARKED' });
    expect(undoRes.change).toMatchObject({ action: 'UNDO', afterStatus: 'UNMARKED' });

    // Close before endsAt -> 409
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce({
      ...baseSchedule,
      endsAt: futureEnd,
    });
    await expect(service.closeSession(instructor, 'sch-1', {})).rejects.toBeInstanceOf(
      ConflictException,
    );

    // Close after endsAt -> fills EXCUSED for approved leave, ABSENT otherwise
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce(baseSchedule);
    tx.attendanceSession.findUnique.mockResolvedValueOnce({
      scheduleId: 'sch-1',
      status: 'OPEN',
      unlockedAt: null,
      unlockRequestId: null,
    });
    tx.enrollment.findMany.mockResolvedValueOnce([
      {
        id: 'enr-1',
        studentId: 'sp-1',
        enrolledAt: new Date('2026-09-01T00:00:00Z'),
        leftAt: null,
        cancelledAt: null,
      },
      {
        id: 'enr-2',
        studentId: 'sp-2',
        enrolledAt: new Date('2026-09-01T00:00:00Z'),
        leftAt: null,
        cancelledAt: null,
      },
    ]);
    tx.attendanceEntry.findMany.mockResolvedValueOnce([]);
    tx.leaveRequest.findMany.mockResolvedValueOnce([{ studentId: 'sp-1' }]);
    tx.attendanceSession.update.mockResolvedValueOnce({
      scheduleId: 'sch-1',
      status: 'CLOSED',
      closedAt: new Date(),
      closedBy: 'inst-1',
    });
    tx.trainingSchedule.update.mockResolvedValueOnce({});

    const closed = await service.closeSession(instructor, 'sch-1', { confirm: true });
    expect(closed).toMatchObject({
      status: 'CLOSED',
      scheduleStatus: 'COMPLETED',
      excusedCount: 1,
      absentCount: 1,
      totalStudents: 2,
    });
  });

  it('corrects CLOSED entries, blocks duplicate pending unlock requests, and writes UNLOCK audit trail on approval', async () => {
    prisma.trainingSchedule.findUnique.mockResolvedValue(baseSchedule);
    tx.attendanceSession.findUnique.mockResolvedValueOnce({
      scheduleId: 'sch-1',
      status: 'CLOSED',
    });
    tx.attendanceEntry.findUnique.mockResolvedValueOnce({
      id: 'entry-1',
      scheduleId: 'sch-1',
      studentId: 'sp-1',
      status: 'ABSENT',
      note: null,
    });
    tx.attendanceEntry.update.mockResolvedValueOnce({
      id: 'entry-1',
      scheduleId: 'sch-1',
      studentId: 'sp-1',
      status: 'EXCUSED',
      note: null,
      confirmedAt: new Date(),
      confirmedBy: 'master-1',
    });
    tx.attendanceChange.create.mockResolvedValueOnce({
      id: 'chg-2',
      scheduleId: 'sch-1',
      studentId: 'sp-1',
      action: 'CORRECTION',
      beforeStatus: 'ABSENT',
      afterStatus: 'EXCUSED',
      reason: 'Doctor note',
      actorId: 'master-1',
      actorName: 'Admin One',
      unlockRequestId: null,
      createdAt: new Date(),
    });

    const corrected = await service.correctEntry(master, 'sch-1', {
      studentId: 'sp-1',
      status: 'EXCUSED',
      reason: 'Doctor note',
    });
    expect(corrected.change).toMatchObject({ action: 'CORRECTION', afterStatus: 'EXCUSED' });

    // Unlock request: duplicate GiST 23P01 -> 409
    prisma.trainingSchedule.findUnique.mockResolvedValue({
      ...baseSchedule,
      sessions: [
        {
          scheduleId: 'sch-1',
          status: 'CLOSED',
          closedAt: new Date(),
          closedBy: 'inst-1',
          unlockedAt: null,
          unlockedBy: null,
          unlockRequestId: null,
        },
      ],
    });
    prisma.attendanceUnlockRequest.findFirst.mockResolvedValueOnce(null);
    prisma.attendanceUnlockRequest.create.mockRejectedValueOnce(
      new Prisma.PrismaClientUnknownRequestError(
        'attendance_unlock_requests_one_pending_excl (23P01)',
        {
          clientVersion: '6.12.0',
        },
      ),
    );
    await expect(
      service.requestUnlock(instructor, 'sch-1', { reason: 'Need reopen' }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Reject without reason -> 400
    await expect(
      service.reviewUnlock(admin, 'sch-1', { decision: 'REJECTED', reason: '   ' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Approve unlock -> reopens session + writes UNLOCK AuditLog in tx
    tx.attendanceUnlockRequest.findFirst.mockResolvedValueOnce({
      id: 'ur-1',
      scheduleId: 'sch-1',
      status: 'PENDING',
      reason: 'Power outage',
    });
    tx.attendanceUnlockRequest.updateMany.mockResolvedValueOnce({ count: 1 });
    tx.attendanceSession.update.mockResolvedValueOnce({
      scheduleId: 'sch-1',
      status: 'OPEN',
      unlockedAt: new Date(),
      unlockedBy: 'admin-1',
      unlockRequestId: 'ur-1',
    });
    tx.trainingSchedule.update.mockResolvedValueOnce({});
    tx.auditLog.create.mockResolvedValueOnce({});
    tx.attendanceUnlockRequest.findUniqueOrThrow.mockResolvedValueOnce({
      id: 'ur-1',
      scheduleId: 'sch-1',
      requestedBy: 'inst-1',
      reason: 'Power outage',
      status: 'APPROVED',
      reviewedBy: 'admin-1',
      reviewedAt: new Date(),
      reviewReason: 'Approved',
      createdAt: new Date(),
      requestedByUser: null,
      reviewedByUser: null,
    });

    const approved = await service.reviewUnlock(admin, 'sch-1', {
      decision: 'APPROVED',
      reason: 'Approved',
    });
    expect(approved.sessionStatus).toBe('OPEN');
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        event: 'attendance_session_unlocked',
        entityType: 'attendance_session',
        entityId: 'sch-1',
      }),
    });

    // Reject unlock keeps session CLOSED and writes rejection audit
    tx.attendanceUnlockRequest.findFirst.mockResolvedValueOnce({
      id: 'ur-2',
      scheduleId: 'sch-1',
      status: 'PENDING',
      reason: 'Late fix',
    });
    tx.attendanceUnlockRequest.updateMany.mockResolvedValueOnce({ count: 1 });
    tx.auditLog.create.mockResolvedValueOnce({});
    tx.attendanceUnlockRequest.findUniqueOrThrow.mockResolvedValueOnce({
      id: 'ur-2',
      scheduleId: 'sch-1',
      requestedBy: 'inst-1',
      reason: 'Late fix',
      status: 'REJECTED',
      reviewedBy: 'admin-1',
      reviewedAt: new Date(),
      reviewReason: 'Too late',
      createdAt: new Date(),
      requestedByUser: null,
      reviewedByUser: null,
    });
    const rejected = await service.reviewUnlock(admin, 'sch-1', {
      decision: 'REJECTED',
      unlockRequestId: 'ur-2',
      reason: 'Too late',
    });
    expect(rejected.sessionStatus).toBe('CLOSED');
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        event: 'attendance_unlock_rejected',
        entityType: 'attendance_unlock_request',
      }),
    });
  });

  it('covers edge rejections: cancelled/already-closed/duplicate-unlock/same-status-correct', async () => {
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce({
      ...baseSchedule,
      status: 'CANCELLED',
    });
    await expect(
      service.markPresent(instructor, 'sch-1', { studentIds: ['sp-1'] }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.trainingSchedule.findUnique.mockResolvedValueOnce({
      ...baseSchedule,
      status: 'CANCELLED',
    });
    await expect(
      service.undoMark(instructor, 'sch-1', { studentId: 'sp-1', reason: 'X' }),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      service.closeSession(instructor, 'sch-1', { confirm: false }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.trainingSchedule.findUnique.mockResolvedValueOnce(baseSchedule);
    tx.attendanceSession.findUnique.mockResolvedValueOnce({
      scheduleId: 'sch-1',
      status: 'CLOSED',
    });
    await expect(service.closeSession(instructor, 'sch-1', {})).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.trainingSchedule.findUnique.mockResolvedValueOnce(baseSchedule);
    tx.attendanceSession.findUnique.mockResolvedValueOnce({
      scheduleId: 'sch-1',
      status: 'CLOSED',
    });
    tx.attendanceEntry.findUnique.mockResolvedValueOnce({
      id: 'entry-1',
      scheduleId: 'sch-1',
      studentId: 'sp-1',
      status: 'EXCUSED',
    });
    await expect(
      service.correctEntry(master, 'sch-1', {
        studentId: 'sp-1',
        status: 'EXCUSED',
        reason: 'Same',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.trainingSchedule.findUnique.mockResolvedValueOnce({
      ...baseSchedule,
      sessions: [{ scheduleId: 'sch-1', status: 'OPEN' }],
    });
    await expect(
      service.requestUnlock(instructor, 'sch-1', { reason: 'Open already' }),
    ).rejects.toBeInstanceOf(ConflictException);

    // reviewUnlock blocks CANCELLED schedules
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce({
      ...baseSchedule,
      status: 'CANCELLED',
      sessions: [{ scheduleId: 'sch-1', status: 'CLOSED' }],
    });
    await expect(
      service.reviewUnlock(admin, 'sch-1', { decision: 'APPROVED', reason: 'Late' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
