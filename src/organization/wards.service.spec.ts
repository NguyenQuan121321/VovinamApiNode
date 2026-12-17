import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { WardsService } from './wards.service';

describe('WardsService', () => {
  const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' };
  const master = { id: 'master-1', role: 'MASTER', sessionId: 's', jti: 'j' };

  const wardRow = {
    id: 'w-1',
    provinceId: 'p-1',
    code: 'W-AB12CD34',
    name: 'Phường Bến Nghé',
    address: '45 Lê Lợi',
    status: 'ACTIVE',
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    province: { id: 'p-1', name: 'TP.HCM' },
    _count: { clubs: 2 },
    masterWards: [{ master: { id: 'm-1', person: { fullName: 'Nguyễn Minh An' } } }],
  };

  function makeHarness() {
    const prisma = {
      $transaction: jest.fn((arg: unknown) => (Array.isArray(arg) ? Promise.all(arg) : arg)),
      ward: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([wardRow]),
        findUnique: jest.fn().mockResolvedValue(wardRow),
        create: jest.fn().mockResolvedValue(wardRow),
        update: jest.fn().mockResolvedValue(wardRow),
        delete: jest.fn().mockResolvedValue(wardRow),
      },
      province: {
        findUnique: jest.fn().mockResolvedValue({ id: 'p-1' }),
      },
      club: { count: jest.fn().mockResolvedValue(0) },
      beltExam: { count: jest.fn().mockResolvedValue(0) },
      user: { count: jest.fn().mockResolvedValue(0) },
      masterWard: { count: jest.fn().mockResolvedValue(0) },
      examCandidate: { count: jest.fn().mockResolvedValue(0) },
    };
    const audit = { record: jest.fn() };
    const scope = {
      resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'p-1' }),
      assertCanAccessWard: jest.fn().mockResolvedValue(undefined),
    };
    const service = new WardsService(prisma as never, audit as never, scope as never);
    return { service, prisma, audit, scope };
  }

  it('lists wards across PROVINCE, WARD, and SELF scopes', async () => {
    const { service, scope, prisma } = makeHarness();
    const res = await service.list(admin as never, {
      page: 1,
      limit: 20,
      search: 'Nghé',
      status: 'ACTIVE',
      classId: 'cls-1',
    });
    expect(res).toMatchObject({ total: 1, page: 1, limit: 20 });
    expect((res['items'] as Array<Record<string, unknown>>)[0]).toMatchObject({
      code: 'W-AB12CD34',
      masterName: 'Nguyễn Minh An',
      clubCount: 2,
    });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    await service.list(master as never, { page: 1, limit: 20 });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    expect(
      await service.list(master as never, { page: 1, limit: 20, provinceId: 'p-other' }),
    ).toEqual({ items: [], total: 0, page: 1, limit: 20 });

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'p-1',
      personId: null,
      studentIds: [],
    });
    expect(await service.list(admin as never, { page: 1, limit: 20 })).toEqual({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });
    expect(prisma.ward.findMany).toHaveBeenCalledTimes(2);
  });

  it('returns empty dataset when WARD-scoped master has 0 assigned wards or foreign province query', async () => {
    const { service, scope, prisma } = makeHarness();
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: [] });
    expect(await service.list(master as never, { page: 1, limit: 20 })).toEqual({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    expect(
      await service.list(admin as never, { page: 1, limit: 20, provinceId: 'p-foreign' }),
    ).toEqual({ items: [], total: 0, page: 1, limit: 20 });
    expect(prisma.ward.findMany).not.toHaveBeenCalled();
  });

  it('gets ward by id and answers 404 when missing', async () => {
    const { service, prisma } = makeHarness();
    expect(await service.getById(admin as never, 'w-1')).toMatchObject({ id: 'w-1' });
    prisma.ward.findUnique.mockResolvedValueOnce(null);
    await expect(service.getById(admin as never, 'w-missing')).rejects.toThrow(NotFoundException);
  });

  it('generates server-side code on create, retries P2002 collisions, and handles errors', async () => {
    const { service, prisma, scope, audit } = makeHarness();
    const dup = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: '6.12.0',
    });
    prisma.ward.create.mockRejectedValueOnce(dup).mockResolvedValueOnce(wardRow);

    const created = await service.create(admin as never, {
      name: 'Phường Bến Nghé',
      address: '45 Lê Lợi',
    });
    expect(created).toMatchObject({ id: 'w-1', code: 'W-AB12CD34' });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'ward_created', success: true }),
    );

    // Exhaust 5 retries -> 409
    prisma.ward.create.mockRejectedValue(dup);
    await expect(service.create(admin as never, { name: 'Dup' })).rejects.toThrow(
      ConflictException,
    );

    // Missing province -> 404; null province -> 400; non-PROVINCE scope -> 404
    prisma.province.findUnique.mockResolvedValueOnce(null);
    await expect(service.create(admin as never, { name: 'Missing Prov' })).rejects.toThrow(
      NotFoundException,
    );

    scope.resolve.mockResolvedValueOnce({ level: 'PROVINCE', provinceId: null });
    await expect(service.create(admin as never, { name: 'No Prov' })).rejects.toThrow(
      BadRequestException,
    );

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    await expect(service.create(master as never, { name: 'Not Admin' })).rejects.toThrow(
      NotFoundException,
    );
  });

  it('rejects empty update and updates valid fields', async () => {
    const { service } = makeHarness();
    await expect(service.update(admin as never, 'w-1', {})).rejects.toThrow(BadRequestException);
    const updated = await service.update(admin as never, 'w-1', {
      name: 'Phường Đa Kao',
      address: null,
      status: 'PAUSED',
    });
    expect(updated).toMatchObject({ id: 'w-1' });
  });

  it('returns 409 when deleting a ward with dependencies or FK restrict error, otherwise deletes', async () => {
    const { service, prisma, audit } = makeHarness();
    prisma.club.count.mockResolvedValueOnce(1);
    await expect(service.remove(admin as never, 'w-1')).rejects.toThrow(ConflictException);

    prisma.ward.delete.mockRejectedValueOnce(
      new Prisma.PrismaClientUnknownRequestError('23001 restrict', { clientVersion: '6.12.0' }),
    );
    await expect(service.remove(admin as never, 'w-1')).rejects.toThrow(ConflictException);

    const res = await service.remove(admin as never, 'w-1');
    expect(res).toEqual({ id: 'w-1', deleted: true });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'ward_deleted', success: true }),
    );
  });
});
