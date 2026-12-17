import { ProvincesService } from './provinces.service';

describe('ProvincesService', () => {
  const caller = { id: 'u-1', role: 'STUDENT', sessionId: 's', jti: 'j' };

  const provinceRow = {
    id: 'p-1',
    code: 'HCM',
    name: 'Thành phố Hồ Chí Minh',
    status: 'ACTIVE',
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    _count: { wards: 3, venues: 2 },
  };

  function makeHarness() {
    const prisma = {
      $transaction: jest.fn((arg: unknown) => (Array.isArray(arg) ? Promise.all(arg) : arg)),
      province: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([provinceRow]),
      },
    };
    const scope = {
      resolve: jest.fn().mockResolvedValue({
        level: 'SELF',
        provinceId: 'p-1',
        personId: 'per-1',
        studentIds: ['stu-1'],
      }),
    };
    return { service: new ProvincesService(prisma as never, scope as never), prisma, scope };
  }

  it('scopes non-PROVINCE callers to their own province and supports status filter', async () => {
    const { service, prisma, scope } = makeHarness();
    const res = await service.list(caller as never, {
      page: 1,
      limit: 20,
      search: 'HCM',
      status: 'ACTIVE',
    });
    expect(res).toMatchObject({
      total: 1,
      items: [expect.objectContaining({ code: 'HCM', wardCount: 3, venueCount: 2 })],
    });
    expect(prisma.province.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([{ id: 'p-1' }, { status: 'ACTIVE' }]),
        }),
      }),
    );

    scope.resolve.mockResolvedValueOnce({ level: 'PROVINCE', provinceId: null });
    expect(await service.list(caller as never, { page: 1, limit: 20 })).toMatchObject({ total: 1 });
  });

  it('returns empty page when scoped caller has no provinceId', async () => {
    const { service, scope, prisma } = makeHarness();
    scope.resolve.mockResolvedValue({
      level: 'SELF',
      provinceId: null,
      personId: null,
      studentIds: [],
    });
    expect(await service.list(caller as never, { page: 1, limit: 20 })).toEqual({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });
    expect(prisma.province.findMany).not.toHaveBeenCalled();
  });
});
