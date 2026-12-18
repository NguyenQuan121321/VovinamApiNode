import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ClubsService } from './clubs.service';

describe('ClubsService', () => {
  const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' };
  const master = { id: 'master-1', role: 'MASTER', sessionId: 's', jti: 'j' };

  const clubRow = {
    id: 'c-1',
    wardId: 'w-1',
    code: 'C-EF56GH78',
    name: 'CLB Tao Đàn',
    address: '12 Đường Võ Đạo',
    monthlyTuition: 300000,
    scheduleSlots: [{ weekday: 1, startTime: '18:00', endTime: '19:30' }],
    status: 'ACTIVE',
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    ward: { id: 'w-1', name: 'Phường 1', provinceId: 'p-1' },
    _count: { classes: 1, clubInstructors: 1 },
    clubInstructors: [
      {
        id: 'ci-1',
        assignedAt: new Date('2026-09-02T00:00:00.000Z'),
        instructor: { id: 'i-1', status: 'ACTIVE', person: { fullName: 'HLV Bảo' } },
      },
    ],
  };

  function makeHarness() {
    const prisma = {
      $transaction: jest.fn((arg: unknown) => (Array.isArray(arg) ? Promise.all(arg) : arg)),
      club: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([clubRow]),
        findUnique: jest.fn().mockResolvedValue(clubRow),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'c-1',
          wardId: 'w-1',
          status: 'ACTIVE',
          scheduleSlots: [{ weekday: 1, startTime: '18:00', endTime: '19:30' }],
          ward: { provinceId: 'p-1' },
          classes: [],
        }),
        create: jest.fn().mockResolvedValue(clubRow),
        update: jest.fn().mockResolvedValue(clubRow),
        delete: jest.fn().mockResolvedValue(clubRow),
      },
      ward: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ provinceId: 'p-1' }),
      },
      class: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
      },
      user: { count: jest.fn().mockResolvedValue(0) },
      instructor: {
        count: jest.fn().mockResolvedValue(0),
        findUnique: jest.fn().mockResolvedValue({
          id: 'i-2',
          status: 'ACTIVE',
          clubId: 'c-other',
          club: {
            id: 'c-other',
            wardId: 'w-1',
            scheduleSlots: [{ weekday: 2, startTime: '18:00', endTime: '19:30' }],
            ward: { provinceId: 'p-1' },
          },
          person: { fullName: 'HLV Nam', userAccount: { id: 'u-inst-2' } },
          clubInstructors: [],
        }),
      },
      beltExam: { count: jest.fn().mockResolvedValue(0) },
      examCandidate: { count: jest.fn().mockResolvedValue(0) },
      trainingSchedule: { count: jest.fn().mockResolvedValue(0) },
      clubInstructor: {
        create: jest.fn().mockResolvedValue({
          id: 'ci-new',
          clubId: 'c-1',
          instructorId: 'i-2',
          assignedBy: 'admin-1',
          assignedAt: new Date('2026-09-05T00:00:00.000Z'),
        }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'ci-new',
          instructor: { person: { userAccount: { id: 'u-inst-2' } } },
        }),
        delete: jest.fn().mockResolvedValue({ id: 'ci-new' }),
      },
    };
    const audit = { record: jest.fn() };
    const scope = {
      resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'p-1' }),
      assertCanAccessWard: jest.fn().mockResolvedValue(undefined),
      assertCanAccessClub: jest.fn().mockResolvedValue(undefined),
    };
    const service = new ClubsService(prisma as never, audit as never, scope as never);
    return { service, prisma, audit, scope };
  }

  it('lists clubs across WARD, CLUB, ASSIGNED, SELF scopes and filters', async () => {
    const { service, scope } = makeHarness();

    await service.list(admin as never, {
      page: 1,
      limit: 20,
      status: 'ACTIVE',
      wardId: 'w-1',
      classId: 'cls-1',
      search: 'Tao',
    });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: [] });
    expect(await service.list(master as never, { page: 1, limit: 20 })).toEqual({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    expect(await service.list(master as never, { page: 1, limit: 20 })).toMatchObject({ total: 1 });

    scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: 'p-1', clubId: null });
    expect(await service.list(master as never, { page: 1, limit: 20 })).toMatchObject({ total: 0 });
    scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: 'p-1', clubId: 'c-1' });
    expect(await service.list(master as never, { page: 1, limit: 20 })).toMatchObject({ total: 1 });

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'p-1',
      clubIds: [],
      classIds: [],
    });
    expect(await service.list(master as never, { page: 1, limit: 20 })).toMatchObject({ total: 0 });
    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'p-1',
      clubIds: ['c-1'],
      classIds: [],
    });
    expect(await service.list(master as never, { page: 1, limit: 20 })).toMatchObject({ total: 1 });

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'p-1',
      personId: null,
      studentIds: [],
    });
    expect(await service.list(master as never, { page: 1, limit: 20 })).toMatchObject({ total: 0 });
  });

  it('gets club by id and handles missing club', async () => {
    const { service, prisma } = makeHarness();
    expect(await service.getById(admin as never, 'c-1')).toMatchObject({ id: 'c-1' });
    prisma.club.findUnique.mockResolvedValueOnce(null);
    await expect(service.getById(admin as never, 'c-missing')).rejects.toThrow(NotFoundException);
  });

  it('creates and updates clubs including ward moves and P2002 retry', async () => {
    const { service, prisma, scope } = makeHarness();
    const dup = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: '6.12.0',
    });
    prisma.club.create.mockRejectedValueOnce(dup).mockResolvedValueOnce(clubRow);

    const created = await service.create(admin as never, {
      wardId: 'w-1',
      name: 'CLB Tao Đàn',
      address: '12 Đường Võ Đạo',
      monthlyTuition: 300000,
      scheduleSlots: [{ weekday: 1, startTime: '18:00', endTime: '19:30' }],
    });
    expect(created).toMatchObject({ code: 'C-EF56GH78', classCount: 1 });

    await expect(service.update(admin as never, 'c-1', {})).rejects.toThrow(BadRequestException);

    // Move to same-province ward succeeds
    await service.update(admin as never, 'c-1', {
      wardId: 'w-2',
      monthlyTuition: null,
      scheduleSlots: null,
      status: 'PAUSED',
    });

    // Move to cross-province ward -> 400
    prisma.ward.findUniqueOrThrow.mockResolvedValueOnce({ provinceId: 'p-2' });
    await expect(service.update(admin as never, 'c-1', { wardId: 'w-foreign' })).rejects.toThrow(
      BadRequestException,
    );

    // Full replacement via PUT /clubs/:id (with scheduleSlots: null on create/replace)
    await expect(
      service.create(admin as never, {
        wardId: 'w-1',
        name: 'CLB Null Slots',
        address: '15 Võ Đạo',
        scheduleSlots: null as never,
      }),
    ).resolves.toMatchObject({ id: 'c-1' });

    await expect(
      service.replace(admin as never, 'c-1', {
        wardId: 'w-1',
        name: 'CLB Replaced',
        address: '99 Võ Đạo',
        monthlyTuition: 350000,
        scheduleSlots: [{ weekday: 2, startTime: '18:00', endTime: '19:30' }],
        status: 'ACTIVE',
      }),
    ).resolves.toMatchObject({ id: 'c-1' });

    prisma.ward.findUniqueOrThrow.mockResolvedValueOnce({ provinceId: 'p-2' });
    await expect(
      service.replace(admin as never, 'c-1', {
        wardId: 'w-foreign',
        name: 'CLB X',
        address: '99 Võ Đạo',
      }),
    ).rejects.toThrow(BadRequestException);

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'p-1',
      personId: null,
      studentIds: [],
    });
    await expect(
      service.create(admin as never, { wardId: 'w-1', name: 'X', address: 'Y' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('prevents deleting a club with classes or FK restrict and deletes unused clubs', async () => {
    const { service, prisma } = makeHarness();
    prisma.class.count.mockResolvedValueOnce(1);
    await expect(service.remove(admin as never, 'c-1')).rejects.toThrow(ConflictException);

    prisma.club.delete.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: '6.12.0' }),
    );
    await expect(service.remove(admin as never, 'c-1')).rejects.toThrow(ConflictException);

    expect(await service.remove(admin as never, 'c-1')).toEqual({ id: 'c-1', deleted: true });
  });

  it('handles assignInstructor edge cases (overlap, paused, dup, cross-ward 404, P2002)', async () => {
    const { service, prisma, scope } = makeHarness();

    // Target club uses class schedules instead of club.scheduleSlots
    prisma.club.findUniqueOrThrow.mockResolvedValueOnce({
      id: 'c-1',
      wardId: 'w-1',
      status: 'ACTIVE',
      scheduleSlots: null,
      ward: { provinceId: 'p-1' },
      classes: [
        {
          scheduleSlots: null,
          schedules: [
            {
              weekday: 1,
              startTime: new Date('1970-01-01T18:00:00.000Z'),
              endTime: new Date('1970-01-01T19:30:00.000Z'),
            },
          ],
        },
      ],
    });
    const assigned = await service.assignInstructor(admin as never, 'c-1', {
      instructorId: 'i-2',
    });
    expect(assigned).toMatchObject({ clubId: 'c-1', instructorId: 'i-2', fullName: 'HLV Nam' });

    // Overlapping class schedule -> 409
    prisma.class.findMany.mockResolvedValueOnce([
      {
        scheduleSlots: [{ weekday: 1, startTime: '18:30', endTime: '20:00' }],
        schedules: [],
      },
    ]);
    await expect(
      service.assignInstructor(admin as never, 'c-1', { instructorId: 'i-2' }),
    ).rejects.toThrow(ConflictException);

    // Paused target club -> 409
    prisma.club.findUniqueOrThrow.mockResolvedValueOnce({
      id: 'c-1',
      wardId: 'w-1',
      status: 'PAUSED',
      scheduleSlots: null,
      ward: { provinceId: 'p-1' },
      classes: [],
    });
    await expect(
      service.assignInstructor(admin as never, 'c-1', { instructorId: 'i-2' }),
    ).rejects.toThrow(ConflictException);

    // Paused instructor -> 409
    prisma.instructor.findUnique.mockResolvedValueOnce({
      id: 'i-2',
      status: 'PAUSED',
      clubId: 'c-other',
      club: { id: 'c-other', wardId: 'w-1', scheduleSlots: null, ward: { provinceId: 'p-1' } },
      person: { fullName: 'HLV', userAccount: null },
      clubInstructors: [],
    });
    await expect(
      service.assignInstructor(admin as never, 'c-1', { instructorId: 'i-2' }),
    ).rejects.toThrow(ConflictException);

    // Same primary club -> 409
    prisma.instructor.findUnique.mockResolvedValueOnce({
      id: 'i-2',
      status: 'ACTIVE',
      clubId: 'c-1',
      club: { id: 'c-1', wardId: 'w-1', scheduleSlots: null, ward: { provinceId: 'p-1' } },
      person: { fullName: 'HLV', userAccount: null },
      clubInstructors: [],
    });
    await expect(
      service.assignInstructor(admin as never, 'c-1', { instructorId: 'i-2' }),
    ).rejects.toThrow(ConflictException);

    // WARD caller assigning instructor from outside caller wards -> 404
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    prisma.instructor.findUnique.mockResolvedValueOnce({
      id: 'i-foreign-ward',
      status: 'ACTIVE',
      clubId: 'c-other',
      club: { id: 'c-other', wardId: 'w-other', scheduleSlots: null, ward: { provinceId: 'p-1' } },
      person: { fullName: 'HLV', userAccount: null },
      clubInstructors: [],
    });
    await expect(
      service.assignInstructor(master as never, 'c-1', { instructorId: 'i-foreign-ward' }),
    ).rejects.toThrow(NotFoundException);

    // P2002 on create -> 409
    prisma.clubInstructor.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6.12.0' }),
    );
    await expect(
      service.assignInstructor(admin as never, 'c-1', { instructorId: 'i-2' }),
    ).rejects.toThrow(ConflictException);
  });

  it('blocks unassigning an instructor with active classes and handles missing assignment', async () => {
    const { service, prisma } = makeHarness();
    prisma.class.count.mockResolvedValueOnce(1);
    await expect(service.unassignInstructor(admin as never, 'c-1', 'i-2')).rejects.toThrow(
      ConflictException,
    );

    prisma.clubInstructor.findUnique.mockResolvedValueOnce(null);
    await expect(service.unassignInstructor(admin as never, 'c-1', 'i-missing')).rejects.toThrow(
      NotFoundException,
    );

    prisma.clubInstructor.findUnique.mockResolvedValueOnce({
      id: 'ci-new',
      instructor: { person: { userAccount: null } },
    });
    expect(await service.unassignInstructor(admin as never, 'c-1', 'i-2')).toEqual({
      clubId: 'c-1',
      instructorId: 'i-2',
      unassigned: true,
    });
  });

  it('maps P2002 on club update to 409', async () => {
    const { service, prisma } = makeHarness();
    prisma.club.update.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6.12.0' }),
    );
    await expect(service.update(admin as never, 'c-1', { name: 'Dup' })).rejects.toThrow(
      ConflictException,
    );
  });
});
