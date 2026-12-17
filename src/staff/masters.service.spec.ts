import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ActivityState, Prisma } from '@prisma/client';
import { MastersService } from './masters.service';

describe('MastersService', () => {
  const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' };
  const masterCaller = { id: 'master-u1', role: 'MASTER', sessionId: 's', jti: 'j' };

  const masterRow = {
    id: 'm-1',
    personId: 'per-1',
    provinceId: 'p-1',
    qualification: 'Chuẩn Hồng đai',
    status: ActivityState.ACTIVE,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    province: { id: 'p-1', name: 'TP.HCM' },
    person: {
      id: 'per-1',
      fullName: 'Nguyễn Minh An',
      email: 'master@example.com',
      phone: '0901234567',
      address: '12 Nguyễn Trãi',
      userAccount: { id: 'u-master-1', isActive: true, wardId: 'w-1' },
    },
    masterWards: [
      {
        wardId: 'w-1',
        assignedAt: new Date('2026-09-01T00:00:00.000Z'),
        ward: { id: 'w-1', code: 'W-0001', name: 'Phường 1' },
      },
    ],
  };

  function makeHarness() {
    const tx = {
      person: {
        create: jest.fn().mockResolvedValue({ id: 'per-1' }),
        update: jest.fn().mockResolvedValue({ id: 'per-1' }),
      },
      master: {
        create: jest.fn().mockResolvedValue({ id: 'm-1' }),
        update: jest.fn().mockResolvedValue({ id: 'm-1' }),
        delete: jest.fn().mockResolvedValue({ id: 'm-1' }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(masterRow),
      },
      masterWard: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      user: {
        update: jest.fn().mockResolvedValue({ id: 'u-master-1' }),
      },
      session: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      $transaction: jest.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (client: typeof tx) => unknown)(tx)
          : Promise.all(arg as Promise<unknown>[]),
      ),
      master: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([masterRow]),
        findUnique: jest.fn().mockResolvedValue(masterRow),
      },
      province: { findUnique: jest.fn().mockResolvedValue({ id: 'p-1' }) },
      ward: { findMany: jest.fn().mockResolvedValue([{ id: 'w-1', provinceId: 'p-1' }]) },
      masterWard: { count: jest.fn().mockResolvedValue(0) },
      user: { count: jest.fn().mockResolvedValue(0) },
    };
    const audit = { record: jest.fn() };
    const scope = {
      resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'p-1' }),
    };
    const env = { authMaxAccountsPerPhone: 10 };
    const service = new MastersService(
      prisma as never,
      audit as never,
      scope as never,
      env as never,
    );
    return { service, prisma, tx, audit, scope };
  }

  it('lists masters across PROVINCE, WARD, and SELF scopes with filters', async () => {
    const { service, scope, prisma } = makeHarness();

    await service.list(admin as never, {
      page: 1,
      limit: 20,
      status: ActivityState.ACTIVE,
      wardId: 'w-1',
      classId: 'cls-1',
      search: 'An',
    });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    expect(await service.list(masterCaller as never, { page: 1, limit: 20 })).toMatchObject({
      total: 1,
    });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: [] });
    expect(await service.list(masterCaller as never, { page: 1, limit: 20 })).toEqual({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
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

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: [] });
    await expect(service.getById(masterCaller as never, 'm-1')).rejects.toThrow(NotFoundException);
    expect(prisma.master.findMany).toHaveBeenCalledTimes(2);
  });

  it('creates a master with 0 or more wards and validates province/ward conflicts', async () => {
    const { service, prisma, scope } = makeHarness();
    const created = await service.create(admin as never, {
      fullName: 'Nguyễn Minh An',
      wardIds: ['w-1'],
    });
    expect(created).toMatchObject({ id: 'm-1', wardIds: ['w-1'] });

    prisma.masterWard.count.mockResolvedValueOnce(1);
    await expect(
      service.create(admin as never, { fullName: 'Test', wardIds: ['w-1'] }),
    ).rejects.toThrow(ConflictException);

    prisma.ward.findMany.mockResolvedValueOnce([]);
    await expect(
      service.create(admin as never, { fullName: 'Test', wardIds: ['w-missing'] }),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.create(admin as never, { fullName: 'Test', provinceId: 'p-foreign' }),
    ).rejects.toThrow(NotFoundException);

    scope.resolve.mockResolvedValueOnce({ level: 'PROVINCE', provinceId: null });
    await expect(service.create(admin as never, { fullName: 'No Prov' })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('assigns multi-wards, updates contact/email, enforces phone cap, and revokes sessions on PAUSED', async () => {
    const { service, prisma, tx } = makeHarness();
    prisma.ward.findMany.mockResolvedValueOnce([
      { id: 'w-1', provinceId: 'p-1' },
      { id: 'w-2', provinceId: 'p-1' },
    ]);
    await service.setWards(admin as never, 'm-1', { wardIds: ['w-1', 'w-2'] });
    expect(tx.masterWard.createMany).toHaveBeenCalledWith({
      data: [
        { masterId: 'm-1', wardId: 'w-1', assignedBy: 'admin-1' },
        { masterId: 'm-1', wardId: 'w-2', assignedBy: 'admin-1' },
      ],
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u-master-1' },
      data: { wardId: 'w-1' },
    });

    await service.update(admin as never, 'm-1', {
      fullName: 'An Updated',
      email: 'new-master@example.com',
      phone: '+84909998888',
      address: 'New Addr',
      qualification: 'Hồng đai',
      wardIds: [],
      status: ActivityState.PAUSED,
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u-master-1' },
      data: { isActive: false, pwdVersion: { increment: 1 } },
    });
    expect(tx.session.updateMany).toHaveBeenCalled();
    expect(tx.refreshToken.updateMany).toHaveBeenCalled();

    prisma.user.count.mockResolvedValueOnce(10);
    await expect(service.update(admin as never, 'm-1', { phone: '0901112223' })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('rejects empty update, non-PROVINCE writes, and foreign province/ward access', async () => {
    const { service, scope, prisma } = makeHarness();
    await expect(service.update(admin as never, 'm-1', {})).rejects.toThrow(BadRequestException);

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    await expect(service.create(masterCaller as never, { fullName: 'X' })).rejects.toThrow(
      ForbiddenException,
    );

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-other'] });
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: [] });
    await expect(service.getById(masterCaller as never, 'm-1')).rejects.toThrow(NotFoundException);

    prisma.master.findUnique.mockResolvedValueOnce({ ...masterRow, provinceId: 'p-2' });
    await expect(service.getById(admin as never, 'm-foreign')).rejects.toThrow(NotFoundException);
  });

  it('suspends linked user and revokes sessions when deleting master, and maps restrict 409', async () => {
    const { service, tx } = makeHarness();
    const res = await service.remove(admin as never, 'm-1');
    expect(res).toEqual({ id: 'm-1', deleted: true });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u-master-1' },
      data: { isActive: false, pwdVersion: { increment: 1 }, wardId: null },
    });

    tx.master.delete.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: '6.12.0' }),
    );
    await expect(service.remove(admin as never, 'm-1')).rejects.toThrow(ConflictException);
  });

  it('prevents clearing email on a master linked to a login account and maps P2002 variants', async () => {
    const { service, tx } = makeHarness();
    await expect(service.update(admin as never, 'm-1', { email: null })).rejects.toThrow(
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
      service.create(admin as never, { fullName: 'Test', email: 'dup@example.com' }),
    ).rejects.toThrow(ConflictException);

    tx.masterWard.createMany.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: '6.12.0',
        meta: { target: ['ward_id'] },
      }),
    );
    await expect(service.setWards(admin as never, 'm-1', { wardIds: ['w-1'] })).rejects.toThrow(
      ConflictException,
    );
  });
});
