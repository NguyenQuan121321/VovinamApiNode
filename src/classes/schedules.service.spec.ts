import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SchedulesService } from './schedules.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { vietnamDateTimeToUtc } from './vietnam-time';

const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;
const instructor = {
  id: 'inst-1',
  role: 'INSTRUCTOR',
  sessionId: 's',
  jti: 'j',
} as AuthenticatedUser;

const sampleSchedule = {
  id: 'sch-1',
  classId: 'class-1',
  instructorId: 'inst-1',
  venueId: 'venue-1',
  sessionDate: new Date('2026-12-21T00:00:00.000Z'),
  startsAt: vietnamDateTimeToUtc('2026-12-21', '18:00'),
  endsAt: vietnamDateTimeToUtc('2026-12-21', '19:30'),
  status: 'SCHEDULED',
  createdAt: new Date(),
  class: {
    id: 'class-1',
    name: 'Basic A',
    clubId: 'club-1',
    instructorId: 'inst-1',
    club: { id: 'club-1', name: 'Club 1', wardId: 'w-1', ward: { provinceId: 'prov-1' } },
  },
  instructor: { id: 'inst-1', person: { fullName: 'HLV A' } },
  venue: { id: 'venue-1', name: 'Venue 1', provinceId: 'prov-1' },
  sessions: [],
};

function makePrismaMock() {
  return {
    class: { findUnique: jest.fn() },
    club: { findUnique: jest.fn() },
    venue: { findUnique: jest.fn() },
    enrollment: { findFirst: jest.fn() },
    attendanceSession: { deleteMany: jest.fn() },
    trainingSchedule: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    $transaction: jest.fn(),
  };
}

function makeScopeMock() {
  return {
    resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' }),
    assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
    assertCanAccessClub: jest.fn().mockResolvedValue(undefined),
  };
}

function makeService(
  prisma: ReturnType<typeof makePrismaMock>,
  scope: ReturnType<typeof makeScopeMock>,
) {
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg as Promise<unknown>[])
      : (arg as (tx: unknown) => unknown)(prisma),
  );
  const audit = { record: jest.fn() };
  return {
    service: new SchedulesService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      scope as unknown as ScopeService,
    ),
    auditRecord: audit.record as jest.Mock,
  };
}

describe('SchedulesService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let scope: ReturnType<typeof makeScopeMock>;
  let service: SchedulesService;
  let auditRecord: jest.Mock;

  beforeEach(() => {
    prisma = makePrismaMock();
    scope = makeScopeMock();
    ({ service, auditRecord } = makeService(prisma, scope));
    prisma.class.findUnique.mockResolvedValue({
      id: 'class-1',
      status: 'ACTIVE',
      instructorId: 'inst-1',
      defaultVenueId: 'venue-1',
      clubId: 'club-1',
      club: { wardId: 'w-1', ward: { provinceId: 'prov-1' } },
    });
    prisma.venue.findUnique.mockResolvedValue({
      id: 'venue-1',
      provinceId: 'prov-1',
      status: 'ACTIVE',
    });
    prisma.trainingSchedule.findMany.mockResolvedValue([]);
    prisma.trainingSchedule.create.mockResolvedValue(sampleSchedule);
  });

  it('creates single and recurring (repeatWeeks) schedules in Vietnam timezone', async () => {
    const single = await service.create(admin, {
      classId: 'class-1',
      sessionDate: '2026-12-21',
      startTime: '18:00',
      endTime: '19:30',
    });
    expect(single).toMatchObject({
      sessionDate: '2026-12-21',
      startTime: '18:00',
      endTime: '19:30',
    });

    const recurring = await service.create(admin, {
      classId: 'class-1',
      sessionDate: '2026-12-21',
      startTime: '18:00',
      endTime: '19:30',
      repeatWeeks: 3,
    });
    expect(recurring).toMatchObject({ createdCount: 3 });
    expect(prisma.trainingSchedule.create).toHaveBeenCalledTimes(4);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'schedule_created', success: true }),
    );
  });

  it('rejects class, instructor, and venue overlap with 409 (app check and 23P01)', async () => {
    prisma.trainingSchedule.findMany.mockResolvedValueOnce([
      { id: 'other', classId: 'class-1', instructorId: 'inst-2', venueId: 'venue-2' },
    ]);
    await expect(
      service.create(admin, {
        classId: 'class-1',
        sessionDate: '2026-12-21',
        startTime: '18:00',
        endTime: '19:30',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.trainingSchedule.create.mockRejectedValueOnce(
      new Prisma.PrismaClientUnknownRequestError('training_schedules_venue_overlap_excl (23P01)', {
        clientVersion: '6.12.0',
      }),
    );
    await expect(
      service.create(admin, {
        classId: 'class-1',
        sessionDate: '2026-12-21',
        startTime: '18:00',
        endTime: '19:30',
      }),
    ).rejects.toThrow('Venue already has an overlapping training schedule');
  });

  it('blocks instructor writes on foreign classes with uniform 404', async () => {
    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    await expect(
      service.create(
        { ...instructor, id: 'other-inst' },
        {
          classId: 'class-1',
          sessionDate: '2026-12-21',
          startTime: '18:00',
          endTime: '19:30',
        },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects update and delete when attendance entries, closed sessions, or leave requests exist', async () => {
    prisma.trainingSchedule.findUnique.mockResolvedValue({
      ...sampleSchedule,
      _count: { entries: 1, leaveRequests: 0, changes: 0, unlockRequests: 0 },
    });
    await expect(
      service.update(admin, 'sch-1', { startTime: '19:00', endTime: '20:30' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(service.remove(admin, 'sch-1')).rejects.toBeInstanceOf(ConflictException);

    prisma.trainingSchedule.findUnique.mockResolvedValue({
      ...sampleSchedule,
      sessions: [{ status: 'CLOSED' }],
      _count: { entries: 0, leaveRequests: 0, changes: 0, unlockRequests: 0 },
    });
    await expect(service.remove(admin, 'sch-1')).rejects.toBeInstanceOf(ConflictException);

    prisma.trainingSchedule.findUnique.mockResolvedValue({
      ...sampleSchedule,
      sessions: [],
      _count: { entries: 0, leaveRequests: 1, changes: 0, unlockRequests: 0 },
    });
    await expect(service.remove(admin, 'sch-1')).rejects.toBeInstanceOf(ConflictException);

    prisma.trainingSchedule.findUnique.mockResolvedValue({
      ...sampleSchedule,
      sessions: [],
      _count: { entries: 0, leaveRequests: 0, changes: 0, unlockRequests: 0 },
    });
    await expect(service.remove(admin, 'sch-1')).resolves.toEqual({ id: 'sch-1', deleted: true });
  });

  it('rejects invalid time ranges and maps CLOSED session to COMPLETED status on read', async () => {
    await expect(
      service.create(admin, {
        classId: 'class-1',
        sessionDate: '2026-12-21',
        startTime: '20:00',
        endTime: '19:00',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.trainingSchedule.findUnique.mockResolvedValue({
      ...sampleSchedule,
      sessions: [{ status: 'CLOSED' }],
    });
    await expect(service.getById(admin, 'sch-1')).resolves.toMatchObject({
      status: 'COMPLETED',
      sessionStatus: 'CLOSED',
    });
  });

  it('syncClubSchedules uses per-class slots with club fallback and skips conflicts (R3)', async () => {
    prisma.club.findUnique.mockResolvedValue({
      id: 'club-1',
      status: 'ACTIVE',
      // Monday slot as club fallback
      scheduleSlots: [{ weekday: 1, startTime: '19:00', endTime: '20:30' }],
      ward: { provinceId: 'prov-1' },
      classes: [
        {
          id: 'c-own-slots',
          name: 'Kids 2 slots',
          instructorId: 'inst-1',
          defaultVenueId: 'venue-1',
          scheduleSlots: [
            { weekday: 1, startTime: '17:00', endTime: '18:30' },
            { weekday: 3, startTime: '17:00', endTime: '18:30' },
          ],
          schedules: [],
          defaultVenue: { id: 'venue-1', status: 'ACTIVE', provinceId: 'prov-1' },
        },
        {
          id: 'c-fallback',
          name: 'Adult fallback',
          instructorId: 'inst-2',
          defaultVenueId: 'venue-1',
          scheduleSlots: null,
          schedules: [],
          defaultVenue: { id: 'venue-1', status: 'ACTIVE', provinceId: 'prov-1' },
        },
        {
          id: 'c-no-venue',
          name: 'Skipped no venue',
          instructorId: 'inst-3',
          defaultVenueId: null,
          scheduleSlots: [{ weekday: 2, startTime: '18:00', endTime: '19:30' }],
          schedules: [],
          defaultVenue: null,
        },
      ],
    });
    // Simulate conflict on first check, clear on others
    prisma.trainingSchedule.findFirst
      .mockResolvedValueOnce({ id: 'conflict-1' })
      .mockResolvedValue(null);

    const summary = await service.syncClubSchedules(admin, 'club-1', {
      startDate: '2026-12-21', // Monday
      weeks: 1,
    });
    expect(summary).toMatchObject({
      clubId: 'club-1',
      weeks: 1,
      created: 2, // 2 class slots + 1 fallback slot - 1 conflict = 2
      skippedConflicts: 1,
      classesSynced: 2,
      classesSkipped: [{ classId: 'c-no-venue', className: 'Skipped no venue' }],
    });
  });

  it('lists schedules across all scopes and filters and handles getById SELF scoping', async () => {
    prisma.trainingSchedule.findMany.mockResolvedValue([sampleSchedule]);
    prisma.trainingSchedule.count.mockResolvedValue(1);

    for (const status of ['COMPLETED', 'SCHEDULED', 'CANCELLED'] as const) {
      await expect(
        service.list(admin, {
          page: 1,
          limit: 20,
          classId: 'class-1',
          clubId: 'club-1',
          venueId: 'venue-1',
          status,
          month: '2026-12',
          fromDate: '2026-12-01',
          toDate: '2026-12-31',
          search: 'Basic',
        }),
      ).resolves.toMatchObject({ total: 1 });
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
      classIds: [],
    });
    await service.list(instructor, { page: 1, limit: 20 });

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

    // getById SELF: 0 students -> 404, enrolled -> ok, not enrolled -> 404
    prisma.trainingSchedule.findUnique.mockResolvedValue(sampleSchedule);
    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: [],
    });
    await expect(service.getById(admin, 'sch-1')).rejects.toBeInstanceOf(NotFoundException);

    scope.resolve.mockResolvedValue({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: ['sp-1'],
    });
    prisma.enrollment.findFirst.mockResolvedValueOnce({ id: 'enr-1' });
    await expect(service.getById(admin, 'sch-1')).resolves.toMatchObject({ id: 'sch-1' });
    prisma.enrollment.findFirst.mockResolvedValueOnce(null);
    await expect(service.getById(admin, 'sch-1')).rejects.toBeInstanceOf(NotFoundException);
    prisma.trainingSchedule.findUnique.mockResolvedValueOnce(null);
    await expect(service.getById(admin, 'missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('covers create, update, remove, and syncClubSchedules validation and error branches', async () => {
    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: [],
    });
    await expect(
      service.create(admin, {
        classId: 'class-1',
        sessionDate: '2026-12-21',
        startTime: '18:00',
        endTime: '19:30',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    prisma.class.findUnique.mockResolvedValueOnce({
      id: 'class-1',
      status: 'PAUSED',
      instructorId: 'inst-1',
      defaultVenueId: 'venue-1',
      clubId: 'club-1',
      club: { wardId: 'w-1', ward: { provinceId: 'prov-1' } },
    });
    await expect(
      service.create(admin, {
        classId: 'class-1',
        sessionDate: '2026-12-21',
        startTime: '18:00',
        endTime: '19:30',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.class.findUnique.mockResolvedValueOnce({
      id: 'class-1',
      status: 'ACTIVE',
      instructorId: 'inst-1',
      defaultVenueId: null,
      clubId: 'club-1',
      club: { wardId: 'w-1', ward: { provinceId: 'prov-1' } },
    });
    await expect(
      service.create(admin, {
        classId: 'class-1',
        sessionDate: '2026-12-21',
        startTime: '18:00',
        endTime: '19:30',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.venue.findUnique.mockResolvedValueOnce({
      id: 'venue-1',
      provinceId: 'prov-1',
      status: 'PAUSED',
    });
    await expect(
      service.create(admin, {
        classId: 'class-1',
        sessionDate: '2026-12-21',
        startTime: '18:00',
        endTime: '19:30',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.trainingSchedule.findMany.mockResolvedValueOnce([
      { id: 'other', classId: 'other-class', instructorId: 'inst-1', venueId: 'venue-2' },
    ]);
    await expect(
      service.create(admin, {
        classId: 'class-1',
        sessionDate: '2026-12-21',
        startTime: '18:00',
        endTime: '19:30',
      }),
    ).rejects.toThrow('Instructor already has an overlapping training schedule');

    prisma.trainingSchedule.findMany.mockResolvedValueOnce([
      { id: 'other', classId: 'other-class', instructorId: 'other-inst', venueId: 'venue-1' },
    ]);
    await expect(
      service.create(admin, {
        classId: 'class-1',
        sessionDate: '2026-12-21',
        startTime: '18:00',
        endTime: '19:30',
      }),
    ).rejects.toThrow('Venue already has an overlapping training schedule');

    // Update: empty body -> 400, happy path -> 200
    await expect(service.update(admin, 'sch-1', {})).rejects.toBeInstanceOf(BadRequestException);
    prisma.trainingSchedule.findUnique.mockResolvedValue({
      ...sampleSchedule,
      sessions: [],
      _count: { entries: 0, leaveRequests: 0, changes: 0, unlockRequests: 0 },
    });
    prisma.trainingSchedule.update.mockResolvedValue({
      ...sampleSchedule,
      status: 'CANCELLED',
    });
    await expect(
      service.update(admin, 'sch-1', {
        venueId: 'venue-1',
        startTime: '18:30',
        endTime: '20:00',
        status: 'CANCELLED',
      }),
    ).resolves.toMatchObject({ status: 'CANCELLED' });

    // Remove with OPEN session cleans up empty session and deletes schedule
    const removableOpen = {
      ...sampleSchedule,
      sessions: [{ status: 'OPEN' }],
      _count: { entries: 0, leaveRequests: 0, changes: 0, unlockRequests: 0 },
    };
    prisma.trainingSchedule.findUnique
      .mockResolvedValueOnce(removableOpen)
      .mockResolvedValueOnce(removableOpen);
    await expect(service.remove(admin, 'sch-1')).resolves.toEqual({ id: 'sch-1', deleted: true });
    expect(prisma.attendanceSession.deleteMany).toHaveBeenCalledWith({
      where: { scheduleId: 'sch-1' },
    });

    // Remove: FK restrict error -> 409
    const removableEmpty = {
      ...sampleSchedule,
      sessions: [],
      _count: { entries: 0, leaveRequests: 0, changes: 0, unlockRequests: 0 },
    };
    prisma.trainingSchedule.findUnique
      .mockResolvedValueOnce(removableEmpty)
      .mockResolvedValueOnce(removableEmpty);
    prisma.trainingSchedule.delete.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('FK', { code: 'P2003', clientVersion: '6.12.0' }),
    );
    await expect(service.remove(admin, 'sch-1')).rejects.toBeInstanceOf(ConflictException);

    // syncClubSchedules: legacy ClassSchedule fallback + paused venue + no slots + 23P01 skip
    prisma.club.findUnique.mockResolvedValueOnce({
      id: 'club-1',
      status: 'ACTIVE',
      scheduleSlots: null,
      ward: { provinceId: 'prov-1' },
      classes: [
        {
          id: 'c-legacy',
          name: 'Legacy ClassSchedule',
          instructorId: 'inst-1',
          defaultVenueId: 'venue-1',
          scheduleSlots: null,
          schedules: [
            {
              weekday: 1,
              startTime: new Date('1970-01-01T18:00:00Z'),
              endTime: new Date('1970-01-01T19:30:00Z'),
              effectiveFrom: new Date('2026-12-01T00:00:00Z'),
              effectiveTo: null,
            },
          ],
          defaultVenue: { id: 'venue-1', status: 'ACTIVE', provinceId: 'prov-1' },
        },
        {
          id: 'c-paused-v',
          name: 'Paused Venue',
          instructorId: 'inst-2',
          defaultVenueId: 'venue-2',
          scheduleSlots: null,
          schedules: [],
          defaultVenue: { id: 'venue-2', status: 'PAUSED', provinceId: 'prov-1' },
        },
        {
          id: 'c-noslots',
          name: 'No Slots',
          instructorId: 'inst-3',
          defaultVenueId: 'venue-1',
          scheduleSlots: null,
          schedules: [],
          defaultVenue: { id: 'venue-1', status: 'ACTIVE', provinceId: 'prov-1' },
        },
      ],
    });
    prisma.trainingSchedule.findFirst.mockResolvedValue(null);
    prisma.trainingSchedule.create.mockRejectedValueOnce(
      new Prisma.PrismaClientUnknownRequestError('23P01', { clientVersion: '6.12.0' }),
    );
    const syncSummary = await service.syncClubSchedules(admin, 'club-1', {
      startDate: '2026-12-21',
      weeks: 1,
      classIds: ['c-legacy', 'c-paused-v', 'c-noslots'],
    });
    expect(syncSummary).toMatchObject({
      created: 0,
      skippedConflicts: 1,
      classesSynced: 1,
    });
    expect(syncSummary.classesSkipped).toHaveLength(2);
  });

  it('rejects schedule creation when the assigned class instructor account is inactive', async () => {
    prisma.class.findUnique.mockResolvedValueOnce({
      id: 'class-1',
      status: 'ACTIVE',
      instructorId: 'inst-paused',
      defaultVenueId: 'venue-1',
      clubId: 'club-1',
      club: { wardId: 'w-1', ward: { provinceId: 'prov-1' } },
    });
    (prisma as unknown as { user?: { findUnique: jest.Mock } }).user = {
      findUnique: jest.fn().mockResolvedValueOnce({
        isActive: false,
        deletedAt: null,
        person: { instructorProfile: { status: 'ACTIVE' } },
      }),
    };
    await expect(
      service.create(admin, {
        classId: 'class-1',
        sessionDate: '2026-12-21',
        startTime: '18:00',
        endTime: '19:30',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
