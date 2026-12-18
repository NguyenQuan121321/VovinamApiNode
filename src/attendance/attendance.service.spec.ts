import { NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ScopeService } from '../auth/scope/scope.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StudentOwnershipService } from '../students/student-ownership.service';
import { AttendanceService } from './attendance.service';

function makePrismaMock() {
  const prisma = {
    attendanceEntry: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
      groupBy: jest.fn(),
    },
    attendanceChange: {
      findMany: jest.fn(),
    },
    attendanceSession: {
      findMany: jest.fn(),
    },
    class: {
      findMany: jest.fn(),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((ops: Promise<unknown>[]) => Promise.all(ops));
  return prisma;
}

describe('AttendanceService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let ownership: { assertCanAccess: jest.Mock };
  let scope: { resolve: jest.Mock };
  let service: AttendanceService;

  const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;
  const instructor = {
    id: 'inst-1',
    role: 'INSTRUCTOR',
    sessionId: 's',
    jti: 'j',
  } as AuthenticatedUser;
  const student = { id: 'stu-u1', role: 'STUDENT', sessionId: 's', jti: 'j' } as AuthenticatedUser;

  const sampleEntry = {
    id: 'entry-1',
    scheduleId: 'sch-1',
    studentId: 'sp-1',
    enrollmentId: 'enr-1',
    status: 'PRESENT',
    note: 'On time',
    confirmedAt: new Date('2026-09-22T11:05:00Z'),
    confirmedBy: 'inst-1',
    student: { id: 'sp-1', studentCode: 'VS-0001', fullName: 'Nguyen Van A' },
    schedule: {
      id: 'sch-1',
      classId: 'class-1',
      instructorId: 'inst-1',
      sessionDate: new Date('2026-09-22T00:00:00Z'),
      startsAt: new Date('2026-09-22T11:00:00Z'),
      endsAt: new Date('2026-09-22T12:30:00Z'),
      status: 'SCHEDULED',
      class: {
        id: 'class-1',
        name: 'Class A',
        instructorId: 'inst-1',
        clubId: 'club-1',
        club: { id: 'club-1', name: 'Club 1', wardId: 'ward-1', ward: { provinceId: 'prov-1' } },
      },
      sessions: [{ status: 'OPEN', closedAt: null, unlockedAt: null, unlockRequestId: null }],
    },
    confirmedByUser: { id: 'inst-1', email: 'inst@example.com', person: { fullName: 'Coach A' } },
  };

  beforeEach(() => {
    prisma = makePrismaMock();
    ownership = { assertCanAccess: jest.fn().mockResolvedValue(undefined) };
    scope = { resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' }) };
    service = new AttendanceService(
      prisma as unknown as PrismaService,
      ownership as unknown as StudentOwnershipService,
      scope as unknown as ScopeService,
    );
  });

  it('lists attendance entries with filters and respects SELF/WARD empty scopes', async () => {
    prisma.attendanceEntry.findMany.mockResolvedValue([sampleEntry]);
    prisma.attendanceEntry.count.mockResolvedValue(1);

    const res = await service.list(admin, {
      page: 1,
      limit: 20,
      classId: 'class-1',
      studentId: 'sp-1',
      scheduleId: 'sch-1',
      status: 'PRESENT',
      month: '2026-09',
      search: 'Nguyen',
    });
    expect(ownership.assertCanAccess).toHaveBeenCalledWith(admin, 'sp-1');
    expect(res.total).toBe(1);
    expect(res.items[0]).toMatchObject({
      id: 'entry-1',
      className: 'Class A',
      sessionDate: '2026-09-22',
      startTime: '18:00',
      endTime: '19:30',
      status: 'PRESENT',
      confirmedByName: 'Coach A',
    });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: [] });
    const emptyWard = await service.list(admin, { page: 1, limit: 20 });
    expect(emptyWard).toEqual({ items: [], total: 0, page: 1, limit: 20 });

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: [],
    });
    const emptySelf = await service.list(student, { page: 1, limit: 20 });
    expect(emptySelf).toEqual({ items: [], total: 0, page: 1, limit: 20 });
  });

  it('returns entry detail with changes and answers 404 outside scope', async () => {
    prisma.attendanceEntry.findUnique.mockResolvedValue(sampleEntry);
    prisma.attendanceChange.findMany.mockResolvedValue([
      {
        id: 'chg-1',
        action: 'CORRECTION',
        beforeStatus: 'ABSENT',
        afterStatus: 'PRESENT',
        reason: 'Fixed',
        actorId: 'admin-1',
        actorName: 'Admin',
        unlockRequestId: null,
        createdAt: new Date(),
      },
    ]);

    const detail = await service.getById(instructor, 'entry-1');
    expect(detail).toMatchObject({ id: 'entry-1' });
    expect(detail.changes).toHaveLength(1);

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: ['sp-other'],
    });
    await expect(service.getById(student, 'entry-1')).rejects.toBeInstanceOf(NotFoundException);

    prisma.attendanceEntry.findUnique.mockResolvedValueOnce(null);
    await expect(service.getById(admin, 'missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('queries student attendance history and monthly summary excluding UNMARKED', async () => {
    prisma.attendanceEntry.findMany.mockResolvedValueOnce([
      {
        id: 'entry-1',
        scheduleId: 'sch-1',
        status: 'PRESENT',
        note: 'Good',
        schedule: {
          id: 'sch-1',
          sessionDate: new Date('2026-09-22T00:00:00Z'),
          classId: 'class-1',
          class: { name: 'Class A' },
        },
      },
    ]);
    prisma.attendanceEntry.count.mockResolvedValueOnce(1);

    const history = await service.history(student, 'sp-1', {
      page: 1,
      limit: 20,
      from: '2026-09-01',
      to: '2026-09-30',
    });
    expect(ownership.assertCanAccess).toHaveBeenCalledWith(student, 'sp-1');
    expect(history.items[0]).toMatchObject({
      id: 'entry-1',
      sessionId: 'sch-1',
      className: 'Class A',
      status: 'PRESENT',
    });

    prisma.attendanceEntry.findMany.mockResolvedValueOnce([
      { status: 'PRESENT' },
      { status: 'LATE' },
      { status: 'ABSENT' },
      { status: 'EXCUSED' },
    ]);
    const summary = await service.summary(student, { studentId: 'sp-1', month: '2026-09' });
    expect(summary).toEqual({
      studentId: 'sp-1',
      month: '2026-09',
      PRESENT: 1,
      LATE: 1,
      ABSENT: 1,
      EXCUSED: 1,
      total: 4,
    });
  });

  it('enforces scope across WARD/CLUB/ASSIGNED/SELF in list and getById', async () => {
    // list() WARD/CLUB/ASSIGNED/SELF non-empty scopes
    for (const resolved of [
      { level: 'WARD', provinceId: 'prov-1', wardIds: ['ward-1'] },
      { level: 'CLUB', provinceId: 'prov-1', clubId: 'club-1' },
      { level: 'CLUB', provinceId: 'prov-1', clubId: null },
      { level: 'ASSIGNED', provinceId: 'prov-1', clubIds: [], classIds: ['c-1'] },
      { level: 'SELF', provinceId: 'prov-1', personId: null, studentIds: ['sp-1'] },
    ]) {
      scope.resolve.mockResolvedValueOnce(resolved);
      prisma.attendanceEntry.findMany.mockResolvedValueOnce([]);
      prisma.attendanceEntry.count.mockResolvedValueOnce(0);
      await service.list(admin, { page: 1, limit: 20 });
    }

    // getById cross-province and foreign-instructor 404
    prisma.attendanceEntry.findUnique.mockResolvedValue(sampleEntry);
    scope.resolve.mockResolvedValueOnce({ level: 'PROVINCE', provinceId: 'other-prov' });
    await expect(service.getById(admin, 'entry-1')).rejects.toBeInstanceOf(NotFoundException);

    scope.resolve.mockResolvedValueOnce({
      level: 'CLUB',
      provinceId: 'prov-1',
      clubId: 'other-club',
    });
    await expect(service.getById(admin, 'entry-1')).rejects.toBeInstanceOf(NotFoundException);

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    await expect(
      service.getById({ ...instructor, id: 'other-inst' }, 'entry-1'),
    ).rejects.toBeInstanceOf(NotFoundException);

    // history() and summary() apply unit/class scope filters even when student ownership passes
    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    prisma.attendanceEntry.findMany.mockResolvedValueOnce([]);
    prisma.attendanceEntry.count.mockResolvedValueOnce(0);
    await service.history(instructor, 'sp-1', { page: 1, limit: 20 });
    expect(prisma.attendanceEntry.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          schedule: expect.objectContaining({
            OR: [{ instructorId: 'inst-1' }, { class: { instructorId: 'inst-1' } }],
          }),
        }),
      }),
    );
  });
});
