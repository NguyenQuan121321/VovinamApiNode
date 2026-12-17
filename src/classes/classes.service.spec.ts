import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ClassesService } from './classes.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';

const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;
const instructor = {
  id: 'inst-1',
  role: 'INSTRUCTOR',
  sessionId: 's',
  jti: 'j',
} as AuthenticatedUser;

const cls = {
  id: 'class-1',
  name: 'White Belt A',
  clubId: 'club-1',
  instructorId: 'inst-1',
  defaultVenueId: 'venue-1',
  location: 'Main hall',
  capacity: 30,
  defaultTuition: 300000,
  scheduleSlots: null,
  status: 'ACTIVE',
  createdAt: new Date(),
  updatedAt: new Date(),
  schedules: [],
  club: { id: 'club-1', name: 'Club 1', wardId: 'w-1', ward: { provinceId: 'prov-1' } },
  defaultVenue: { id: 'venue-1', name: 'Venue 1' },
  instructor: { id: 'inst-1', person: { fullName: 'HLV A', instructorProfile: { id: 'ip-1' } } },
};

function makePrismaMock() {
  return {
    $queryRaw: jest.fn().mockResolvedValue([]),
    class: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    club: { findUnique: jest.fn() },
    venue: { findUnique: jest.fn() },
    classSchedule: { create: jest.fn(), findFirst: jest.fn(), delete: jest.fn(), count: jest.fn() },
    trainingSchedule: { count: jest.fn() },
    legacyAttendanceSession: { count: jest.fn() },
    attendanceSession: { count: jest.fn() },
    leaveRequest: { count: jest.fn() },
    invoice: { count: jest.fn() },
    examResult: { count: jest.fn() },
    tuitionRate: { count: jest.fn() },
    tuitionRelief: { count: jest.fn() },
    promotionProposal: { count: jest.fn() },
    user: { findFirst: jest.fn() },
    enrollment: { findMany: jest.fn(), count: jest.fn() },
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

type PrismaMock = ReturnType<typeof makePrismaMock>;
type ScopeMock = ReturnType<typeof makeScopeMock>;

function makeService(prisma: PrismaMock, scope: ScopeMock) {
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg as Promise<unknown>[])
      : (arg as (tx: unknown) => unknown)(prisma),
  );
  const audit = { record: jest.fn() };
  return {
    service: new ClassesService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      scope as unknown as ScopeService,
    ),
    auditRecord: audit.record as jest.Mock,
  };
}

const createDto = {
  clubId: 'club-1',
  name: 'White Belt A',
  instructorId: 'inst-1',
  defaultVenueId: 'venue-1',
  capacity: 30,
  defaultTuition: 300000,
};

describe('ClassesService', () => {
  let prisma: PrismaMock;
  let scope: ScopeMock;
  let service: ClassesService;
  let auditRecord: jest.Mock;

  beforeEach(() => {
    prisma = makePrismaMock();
    scope = makeScopeMock();
    ({ service, auditRecord } = makeService(prisma, scope));
    prisma.club.findUnique.mockResolvedValue({
      id: 'club-1',
      status: 'ACTIVE',
      ward: { provinceId: 'prov-1' },
    });
    prisma.venue.findUnique.mockResolvedValue({
      id: 'venue-1',
      provinceId: 'prov-1',
      status: 'ACTIVE',
    });
    prisma.user.findFirst.mockResolvedValue({
      id: 'inst-1',
      role: 'INSTRUCTOR',
      isActive: true,
      roleRef: { code: 'INSTRUCTOR' },
      person: {
        instructorProfile: { id: 'ip-1', clubId: 'club-1', status: 'ACTIVE', clubInstructors: [] },
      },
    });
    prisma.class.findFirst.mockResolvedValue(null);
  });

  it('creates a class with active club, same-province venue, and club-assigned instructor', async () => {
    prisma.class.create.mockResolvedValue(cls);
    const created = await service.create(admin, createDto);
    expect(created).toMatchObject({
      name: 'White Belt A',
      clubId: 'club-1',
      defaultTuition: 300000,
    });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'class_created', success: true }),
    );
  });

  it('rejects non-instructor, paused instructor, or unassigned instructor on create', async () => {
    prisma.user.findFirst.mockResolvedValueOnce({
      id: 'u-st',
      role: 'STUDENT',
      isActive: true,
      roleRef: { code: 'STUDENT' },
      person: null,
    });
    await expect(service.create(admin, createDto)).rejects.toBeInstanceOf(BadRequestException);

    prisma.user.findFirst.mockResolvedValueOnce({
      id: 'inst-1',
      role: 'INSTRUCTOR',
      isActive: true,
      roleRef: { code: 'INSTRUCTOR' },
      person: {
        instructorProfile: {
          id: 'ip-1',
          clubId: 'other-club',
          status: 'ACTIVE',
          clubInstructors: [],
        },
      },
    });
    await expect(service.create(admin, createDto)).rejects.toBeInstanceOf(BadRequestException);

    prisma.user.findFirst.mockResolvedValueOnce({
      id: 'inst-1',
      role: 'INSTRUCTOR',
      isActive: true,
      roleRef: { code: 'INSTRUCTOR' },
      person: {
        instructorProfile: { id: 'ip-1', clubId: 'club-1', status: 'PAUSED', clubInstructors: [] },
      },
    });
    await expect(service.create(admin, createDto)).rejects.toBeInstanceOf(ConflictException);
  });

  it('validates venue existence, province match, and active state', async () => {
    prisma.venue.findUnique.mockResolvedValueOnce({
      id: 'v-foreign',
      provinceId: 'prov-2',
      status: 'ACTIVE',
    });
    await expect(service.create(admin, createDto)).rejects.toBeInstanceOf(NotFoundException);

    prisma.venue.findUnique.mockResolvedValueOnce({
      id: 'v-paused',
      provinceId: 'prov-1',
      status: 'PAUSED',
    });
    await expect(service.create(admin, createDto)).rejects.toBeInstanceOf(ConflictException);

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    await expect(service.create(instructor, createDto)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects shrinking capacity below current or future scheduled enrollments', async () => {
    prisma.class.findUnique.mockResolvedValue(cls);
    prisma.enrollment.findMany.mockResolvedValue([
      { enrolledAt: new Date('2026-12-01T00:00:00Z'), leftAt: null },
      { enrolledAt: new Date('2026-12-25T00:00:00Z'), leftAt: null },
    ]);
    await expect(service.update(admin, 'class-1', { capacity: 1 })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.class.update).not.toHaveBeenCalled();

    prisma.class.update.mockResolvedValue({ ...cls, capacity: 2 });
    await expect(service.update(admin, 'class-1', { capacity: 2 })).resolves.toMatchObject({
      capacity: 2,
    });
  });

  it('deletes unused class and blocks delete with 409 when enrollments or schedules exist', async () => {
    prisma.enrollment.count.mockResolvedValue(1);
    prisma.trainingSchedule.count.mockResolvedValue(0);
    prisma.classSchedule.count.mockResolvedValue(0);
    prisma.legacyAttendanceSession.count.mockResolvedValue(0);
    prisma.attendanceSession.count.mockResolvedValue(0);
    prisma.leaveRequest.count.mockResolvedValue(0);
    prisma.invoice.count.mockResolvedValue(0);
    prisma.examResult.count.mockResolvedValue(0);
    prisma.tuitionRate.count.mockResolvedValue(0);
    prisma.tuitionRelief.count.mockResolvedValue(0);
    prisma.promotionProposal.count.mockResolvedValue(0);

    await expect(service.remove(admin, 'class-1')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.class.delete).not.toHaveBeenCalled();

    prisma.enrollment.count.mockResolvedValue(0);
    prisma.class.delete.mockResolvedValue({ id: 'class-1' });
    await expect(service.remove(admin, 'class-1')).resolves.toEqual({
      id: 'class-1',
      deleted: true,
    });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'class_deleted', success: true }),
    );
  });

  it('adds and removes legacy weekly schedules cleanly', async () => {
    prisma.classSchedule.create.mockResolvedValue({ id: 'sched-1', classId: 'class-1' });
    await expect(
      service.addSchedule(admin, 'class-1', {
        weekday: 1,
        startTime: '18:00',
        endTime: '20:00',
        effectiveFrom: '2026-09-01',
      }),
    ).resolves.toMatchObject({ id: 'sched-1', classId: 'class-1' });

    await expect(
      service.addSchedule(admin, 'class-1', {
        weekday: 1,
        startTime: '20:00',
        endTime: '18:00',
        effectiveFrom: '2026-09-01',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.classSchedule.findFirst.mockResolvedValue({ id: 'sched-1' });
    await expect(service.removeSchedule(admin, 'class-1', 'sched-1')).resolves.toEqual({
      removed: true,
    });

    prisma.classSchedule.findFirst.mockResolvedValue(null);
    await expect(service.removeSchedule(admin, 'class-1', 'other')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('gates management: admins/masters via ScopeService, instructors only own classes', async () => {
    prisma.class.findUnique.mockResolvedValue(cls);
    await expect(service.assertManageable(admin, 'class-1')).resolves.toMatchObject({
      id: 'class-1',
    });
    await expect(service.assertManageable(instructor, 'class-1')).resolves.toMatchObject({
      id: 'class-1',
    });
    await expect(
      service.assertManageable({ ...instructor, id: 'inst-2' }, 'class-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.assertManageable(
        { id: 'p-1', role: 'PARENT', sessionId: 's', jti: 'j' } as AuthenticatedUser,
        'class-1',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists classes across scopes and filters and reports activeEnrollmentCount on detail', async () => {
    const legacySchedule = {
      id: 'sched-1',
      weekday: 1,
      startTime: new Date('1970-01-01T18:00:00.000Z'),
      endTime: new Date('1970-01-01T19:30:00.000Z'),
      effectiveFrom: new Date('2026-09-01'),
      effectiveTo: null,
    };
    prisma.class.findMany.mockResolvedValue([{ ...cls, schedules: [legacySchedule] }]);
    prisma.class.count.mockResolvedValue(1);

    const page = await service.list(admin, {
      page: 1,
      limit: 20,
      status: 'ACTIVE',
      clubId: 'club-1',
      wardId: 'w-1',
      instructorId: 'inst-1',
      search: 'White',
    });
    expect(page).toMatchObject({ total: 1, page: 1, limit: 20 });
    expect(page.items[0]).toMatchObject({
      schedules: [{ id: 'sched-1', startTime: '18:00', endTime: '19:30' }],
    });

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

    prisma.class.findUnique.mockResolvedValue({ ...cls, _count: { enrollments: 12 } });
    await expect(service.getById(admin, 'class-1')).resolves.toMatchObject({
      activeEnrollmentCount: 12,
    });
    prisma.class.findUnique.mockResolvedValue(null);
    await expect(service.getById(admin, 'missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('covers venueId alias, duplicate name, paused club, update fields, and delete guards', async () => {
    await expect(
      service.create(admin, {
        ...createDto,
        venueId: 'venue-2',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.create(admin, {
        clubId: 'club-1',
        name: 'No Venue',
        instructorId: 'inst-1',
        capacity: 10,
        defaultTuition: 100000,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.club.findUnique.mockResolvedValueOnce({
      id: 'club-1',
      status: 'PAUSED',
      ward: { provinceId: 'prov-1' },
    });
    await expect(service.create(admin, createDto)).rejects.toBeInstanceOf(ConflictException);

    prisma.class.findFirst.mockResolvedValueOnce({ id: 'dup' });
    await expect(service.create(admin, createDto)).rejects.toBeInstanceOf(ConflictException);

    prisma.class.findUnique.mockResolvedValue(cls);
    prisma.class.findFirst.mockResolvedValueOnce(null);
    prisma.class.update.mockResolvedValue({ ...cls, scheduleSlots: null });
    await expect(
      service.update(admin, 'class-1', {
        name: 'Updated Name',
        instructorId: 'inst-1',
        venueId: 'venue-1',
        defaultTuition: 350000,
        status: 'PAUSED',
        scheduleSlots: null,
      }),
    ).resolves.toMatchObject({ name: 'White Belt A' });

    prisma.class.findFirst.mockResolvedValueOnce({ id: 'other' });
    await expect(service.update(admin, 'class-1', { name: 'Dup' })).rejects.toBeInstanceOf(
      ConflictException,
    );

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    await expect(service.update(instructor, 'class-1', { name: 'X' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    await expect(service.remove(instructor, 'class-1')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
