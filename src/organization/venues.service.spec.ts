import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { VenuesService } from './venues.service';

describe('VenuesService', () => {
  const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' };
  const master = { id: 'master-1', role: 'MASTER', sessionId: 's', jti: 'j' };

  const venueRow = {
    id: 'v-1',
    provinceId: 'p-1',
    name: 'Nhà thi đấu Q1',
    locationKey: 'NHA-THI-DAU-Q1',
    address: '123 Nguyễn Du',
    status: 'ACTIVE',
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    province: { id: 'p-1', name: 'TP.HCM' },
    _count: { classes: 0, trainingSchedules: 0 },
  };

  function makeHarness() {
    const prisma = {
      $transaction: jest.fn((arg: unknown) => (Array.isArray(arg) ? Promise.all(arg) : arg)),
      venue: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([venueRow]),
        findUnique: jest.fn().mockResolvedValue(venueRow),
        create: jest.fn().mockResolvedValue(venueRow),
        update: jest.fn().mockResolvedValue(venueRow),
        delete: jest.fn().mockResolvedValue(venueRow),
      },
      province: { findUnique: jest.fn().mockResolvedValue({ id: 'p-1' }) },
      class: { count: jest.fn().mockResolvedValue(0) },
      trainingSchedule: { count: jest.fn().mockResolvedValue(0) },
    };
    const audit = { record: jest.fn() };
    const scope = {
      resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'p-1' }),
    };
    const service = new VenuesService(prisma as never, audit as never, scope as never);
    return { service, prisma, audit, scope };
  }

  it('lists and retrieves venues scoped by provinceId across caller scopes', async () => {
    const { service, prisma, scope } = makeHarness();
    const res = await service.list(admin as never, {
      page: 1,
      limit: 20,
      search: 'Q1',
      status: 'ACTIVE',
    });
    expect(res).toMatchObject({ total: 1 });
    expect(
      await service.list(admin as never, { page: 1, limit: 20, provinceId: 'p-other' }),
    ).toEqual({ items: [], total: 0, page: 1, limit: 20 });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: null, wardIds: [] });
    expect(await service.list(master as never, { page: 1, limit: 20 })).toEqual({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    expect(await service.list(master as never, { page: 1, limit: 20 })).toMatchObject({ total: 1 });

    expect(await service.getById(admin as never, 'v-1')).toMatchObject({
      locationKey: 'NHA-THI-DAU-Q1',
    });

    prisma.venue.findUnique.mockResolvedValueOnce({ ...venueRow, provinceId: 'p-2' });
    await expect(service.getById(admin as never, 'v-foreign')).rejects.toThrow(NotFoundException);

    prisma.venue.findUnique.mockResolvedValueOnce(null);
    await expect(service.getById(admin as never, 'v-missing')).rejects.toThrow(NotFoundException);
  });

  it('creates a venue with normalized locationKey and handles validation/conflict/scope errors', async () => {
    const { service, prisma, scope } = makeHarness();
    const created = await service.create(admin as never, {
      name: 'Nhà thi đấu Q1',
      address: '123 Nguyễn Du',
    });
    expect(created).toMatchObject({ locationKey: 'NHA-THI-DAU-Q1' });

    await expect(service.create(admin as never, { name: '   ---   ' })).rejects.toThrow(
      BadRequestException,
    );

    prisma.venue.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6.12.0' }),
    );
    await expect(service.create(admin as never, { name: 'Nhà thi đấu Q1' })).rejects.toThrow(
      ConflictException,
    );

    await expect(
      service.create(admin as never, { name: 'Foreign', provinceId: 'p-2' }),
    ).rejects.toThrow(NotFoundException);

    scope.resolve.mockResolvedValueOnce({ level: 'PROVINCE', provinceId: null });
    await expect(service.create(admin as never, { name: 'No Prov' })).rejects.toThrow(
      BadRequestException,
    );

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'p-1',
      personId: null,
      studentIds: [],
    });
    await expect(service.create(admin as never, { name: 'Forbidden' })).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('enforces PROVINCE-only deletion and blocks in-use venues with 409', async () => {
    const { service, scope, prisma } = makeHarness();
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    await expect(service.remove(master as never, 'v-1')).rejects.toThrow(ForbiddenException);

    prisma.class.count.mockResolvedValueOnce(1);
    await expect(service.remove(admin as never, 'v-1')).rejects.toThrow(ConflictException);

    prisma.class.count.mockResolvedValue(0);
    prisma.venue.delete.mockRejectedValueOnce(
      new Prisma.PrismaClientUnknownRequestError('23001 restrict', { clientVersion: '6.12.0' }),
    );
    await expect(service.remove(admin as never, 'v-1')).rejects.toThrow(ConflictException);

    expect(await service.remove(admin as never, 'v-1')).toEqual({ id: 'v-1', deleted: true });
  });

  it('validates update inputs and maps P2002', async () => {
    const { service, prisma } = makeHarness();
    await expect(service.update(admin as never, 'v-1', {})).rejects.toThrow(BadRequestException);
    await expect(service.update(admin as never, 'v-1', { locationKey: '---' })).rejects.toThrow(
      BadRequestException,
    );

    const updated = await service.update(admin as never, 'v-1', {
      locationKey: 'Sân mới',
      address: null,
      status: 'PAUSED',
    });
    expect(updated).toMatchObject({ id: 'v-1' });

    prisma.venue.update.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6.12.0' }),
    );
    await expect(service.update(admin as never, 'v-1', { name: 'Dup' })).rejects.toThrow(
      ConflictException,
    );
  });

  it('fails closed when a WARD caller has zero assigned wards', async () => {
    const { service, scope } = makeHarness();
    scope.resolve.mockResolvedValue({ level: 'WARD', provinceId: 'p-1', wardIds: [] });
    await expect(service.list(admin as never, { page: 1, limit: 20 })).resolves.toMatchObject({
      items: [],
      total: 0,
    });
    await expect(service.create(admin as never, { name: 'Sân Q1' })).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.getById(admin as never, 'v-1')).rejects.toThrow(NotFoundException);
  });
});
