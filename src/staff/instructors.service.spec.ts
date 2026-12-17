import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ActivityState, Prisma } from '@prisma/client';
import { InstructorsService } from './instructors.service';

describe('InstructorsService', () => {
  const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' };
  const masterCaller = { id: 'master-u1', role: 'MASTER', sessionId: 's', jti: 'j' };

  const instructorRow = {
    id: 'i-1',
    personId: 'per-1',
    clubId: 'c-1',
    qualification: 'HLV cấp II',
    status: ActivityState.ACTIVE,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    person: {
      id: 'per-1',
      fullName: 'Trần Quốc Bảo',
      email: null,
      phone: '0901234567',
      address: '12 Đường Võ Đạo',
      userAccount: { id: 'u-inst-1', isActive: true },
    },
    club: {
      id: 'c-1',
      code: 'C-0001',
      name: 'CLB Tao Đàn',
      wardId: 'w-1',
      ward: { id: 'w-1', name: 'Phường 1', provinceId: 'p-1' },
    },
    clubInstructors: [
      {
        id: 'ci-2',
        clubId: 'c-2',
        assignedAt: new Date('2026-09-02T00:00:00.000Z'),
        club: { id: 'c-2', code: 'C-0002', name: 'CLB Q3', wardId: 'w-visiting' },
      },
    ],
  };

  function makeHarness() {
    const tx = {
      person: {
        create: jest.fn().mockResolvedValue({ id: 'per-1' }),
        update: jest.fn().mockResolvedValue({ id: 'per-1' }),
      },
      instructor: {
        create: jest.fn().mockResolvedValue({ id: 'i-1' }),
        update: jest.fn().mockResolvedValue({ id: 'i-1' }),
        delete: jest.fn().mockResolvedValue({ id: 'i-1' }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(instructorRow),
      },
      user: { update: jest.fn().mockResolvedValue({ id: 'u-inst-1' }) },
      session: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      $transaction: jest.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (client: typeof tx) => unknown)(tx)
          : Promise.all(arg as Promise<unknown>[]),
      ),
      instructor: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([instructorRow]),
        findUnique: jest.fn().mockResolvedValue(instructorRow),
      },
      class: { count: jest.fn().mockResolvedValue(0) },
      trainingSchedule: { count: jest.fn().mockResolvedValue(0) },
      user: { count: jest.fn().mockResolvedValue(0) },
    };
    const audit = { record: jest.fn() };
    const scope = {
      resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'p-1' }),
      assertCanAccessClub: jest.fn().mockResolvedValue(undefined),
    };
    const env = { authMaxAccountsPerPhone: 10 };
    const service = new InstructorsService(
      prisma as never,
      audit as never,
      scope as never,
      env as never,
    );
    return { service, prisma, tx, audit, scope };
  }

  it('lists instructors across PROVINCE, WARD (empty/populated), and SELF scopes with filters', async () => {
    const { service, scope, prisma } = makeHarness();

    await service.list(admin as never, {
      page: 1,
      limit: 20,
      status: ActivityState.ACTIVE,
      clubId: 'c-1',
      wardId: 'w-1',
      classId: 'cls-1',
      search: 'Bảo',
    });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: [] });
    expect(await service.list(masterCaller as never, { page: 1, limit: 20 })).toEqual({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    expect(await service.list(masterCaller as never, { page: 1, limit: 20 })).toMatchObject({
      total: 1,
    });

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'p-1',
      personId: null,
      studentIds: [],
    });
    expect(await service.list(masterCaller as never, { page: 1, limit: 20 })).toMatchObject({
      total: 0,
    });
    expect(prisma.instructor.findMany).toHaveBeenCalledTimes(2);
  });

  it('creates an instructor without email and normalizes phone', async () => {
    const { service, tx, scope } = makeHarness();
    const created = await service.create(admin as never, {
      clubId: 'c-1',
      fullName: 'Trần Quốc Bảo',
      phone: '+84901234567',
    });
    expect(created).toMatchObject({ id: 'i-1', clubId: 'c-1', assignedClubIds: ['c-2'] });
    expect(tx.person.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ email: null, phone: '0901234567' }),
      }),
    );

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'p-1',
      personId: null,
      studentIds: [],
    });
    await expect(service.create(admin as never, { clubId: 'c-1', fullName: 'X' })).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('updates contact fields, syncs linked email, checks phone cap, and revokes sessions when paused', async () => {
    const { service, prisma, tx } = makeHarness();
    await service.update(admin as never, 'i-1', {
      fullName: 'Bảo Updated',
      email: 'bao@example.com',
      phone: '0908887777',
      address: 'New Addr',
      qualification: 'HLV III',
      status: ActivityState.PAUSED,
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u-inst-1' },
      data: { email: 'bao@example.com' },
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u-inst-1' },
      data: { isActive: false, pwdVersion: { increment: 1 } },
    });
    expect(tx.session.updateMany).toHaveBeenCalled();
    expect(tx.refreshToken.updateMany).toHaveBeenCalled();

    prisma.user.count.mockResolvedValueOnce(10);
    await expect(service.update(admin as never, 'i-1', { phone: '0909998887' })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('allows visiting-ward read for assigned clubInstructors, but blocks visiting-ward update with 404', async () => {
    const { service, scope, prisma } = makeHarness();

    // Visiting ward master can read because c-2 is in w-visiting
    scope.resolve.mockResolvedValueOnce({
      level: 'WARD',
      provinceId: 'p-1',
      wardIds: ['w-visiting'],
    });
    expect(await service.getById(masterCaller as never, 'i-1')).toMatchObject({ id: 'i-1' });

    // Visiting ward master CANNOT update because primary club is in w-1 -> uniform 404
    scope.resolve.mockResolvedValueOnce({
      level: 'WARD',
      provinceId: 'p-1',
      wardIds: ['w-visiting'],
    });
    await expect(
      service.update(masterCaller as never, 'i-1', { qualification: 'Hijack' }),
    ).rejects.toThrow(NotFoundException);

    // Completely unrelated ward -> 404 on read
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-other'] });
    await expect(service.getById(masterCaller as never, 'i-1')).rejects.toThrow(NotFoundException);

    // Foreign province -> 404
    prisma.instructor.findUnique.mockResolvedValueOnce({
      ...instructorRow,
      club: { ...instructorRow.club, ward: { id: 'w-1', name: 'P1', provinceId: 'p-other' } },
    });
    await expect(service.getById(admin as never, 'i-foreign')).rejects.toThrow(NotFoundException);
  });

  it('blocks deletion when owning active classes or upcoming schedules, and maps restrict 409', async () => {
    const { service, scope, prisma, tx } = makeHarness();
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    await expect(service.remove(masterCaller as never, 'i-1')).rejects.toThrow(ForbiddenException);

    prisma.class.count.mockResolvedValueOnce(1);
    await expect(service.remove(admin as never, 'i-1')).rejects.toThrow(ConflictException);

    prisma.class.count.mockResolvedValueOnce(0);
    prisma.trainingSchedule.count.mockResolvedValueOnce(1);
    await expect(service.remove(admin as never, 'i-1')).rejects.toThrow(ConflictException);

    tx.instructor.delete.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: '6.12.0' }),
    );
    await expect(service.remove(admin as never, 'i-1')).rejects.toThrow(ConflictException);

    expect(await service.remove(admin as never, 'i-1')).toEqual({ id: 'i-1', deleted: true });
    expect(tx.user.update).toHaveBeenCalled();
    expect(tx.instructor.delete).toHaveBeenCalledWith({ where: { id: 'i-1' } });
  });

  it('rejects empty update, invalid phone, clearing linked email, and maps P2002', async () => {
    const { service, tx } = makeHarness();
    await expect(service.update(admin as never, 'i-1', {})).rejects.toThrow(BadRequestException);
    await expect(
      service.create(admin as never, { clubId: 'c-1', fullName: 'X', phone: 'bad' }),
    ).rejects.toThrow(BadRequestException);
    await expect(service.update(admin as never, 'i-1', { email: null })).rejects.toThrow(
      BadRequestException,
    );

    tx.person.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: '6.12.0',
        meta: { target: ['email'] },
      }),
    );
    await expect(
      service.create(admin as never, { clubId: 'c-1', fullName: 'X', email: 'dup@example.com' }),
    ).rejects.toThrow(ConflictException);
  });
});
