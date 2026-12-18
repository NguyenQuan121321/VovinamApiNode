import { OrganizationService } from './organization.service';

describe('OrganizationService', () => {
  function makeHarness() {
    const prisma = {
      province: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'p-1', code: 'HCM', name: 'TP.HCM', status: 'ACTIVE', wards: [] },
          ]),
      },
      beltRank: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 1, code: 'LAM_1', name: 'Lam 1', rankGroup: 'LAM', orderIndex: 1 },
          ]),
      },
      venue: { findMany: jest.fn().mockResolvedValue([]) },
      ward: { findMany: jest.fn().mockResolvedValue([]) },
      club: { findMany: jest.fn().mockResolvedValue([]) },
      class: { findMany: jest.fn().mockResolvedValue([]) },
      instructor: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'i-1',
            personId: 'per-1',
            clubId: 'c-1',
            status: 'ACTIVE',
            person: { fullName: 'HLV A', userAccount: { id: 'u-inst-1' } },
          },
        ]),
      },
      rolePermission: { count: jest.fn().mockResolvedValue(1) },
      role: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'r-1', code: 'ADMIN', name: 'Admin', isSystem: true }]),
      },
    };
    const scope = {
      resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'p-1' }),
    };
    return { service: new OrganizationService(prisma as never, scope as never), prisma, scope };
  }

  it('builds navigation tree across PROVINCE, WARD, CLUB, ASSIGNED, and SELF scopes', async () => {
    const { service, scope, prisma } = makeHarness();

    expect(
      (await service.getNavigation({ id: 'a', role: 'ADMIN', sessionId: 's', jti: 'j' } as never))[
        'provinces'
      ],
    ).toHaveLength(1);

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: [] });
    expect(
      await service.getNavigation({ id: 'm', role: 'MASTER', sessionId: 's', jti: 'j' } as never),
    ).toEqual({ provinces: [] });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    expect(
      (await service.getNavigation({ id: 'm', role: 'MASTER', sessionId: 's', jti: 'j' } as never))[
        'provinces'
      ],
    ).toHaveLength(1);

    scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: 'p-1', clubId: null });
    expect(
      await service.getNavigation({ id: 'c', role: 'CUSTOM', sessionId: 's', jti: 'j' } as never),
    ).toEqual({ provinces: [] });

    scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: 'p-1', clubId: 'c-1' });
    expect(
      (await service.getNavigation({ id: 'c', role: 'CUSTOM', sessionId: 's', jti: 'j' } as never))[
        'provinces'
      ],
    ).toHaveLength(1);

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'p-1',
      clubIds: [],
      classIds: [],
    });
    expect(
      await service.getNavigation({
        id: 'i',
        role: 'INSTRUCTOR',
        sessionId: 's',
        jti: 'j',
      } as never),
    ).toEqual({ provinces: [] });

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'p-1',
      clubIds: ['c-1'],
      classIds: ['cls-1'],
    });
    expect(
      (
        await service.getNavigation({
          id: 'i',
          role: 'INSTRUCTOR',
          sessionId: 's',
          jti: 'j',
        } as never)
      )['provinces'],
    ).toHaveLength(1);

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'p-1',
      personId: null,
      studentIds: [],
    });
    expect(
      await service.getNavigation({ id: 'st', role: 'STUDENT', sessionId: 's', jti: 'j' } as never),
    ).toEqual({ provinces: [] });

    expect(prisma.province.findMany).toHaveBeenCalledTimes(4);
  });

  it('returns scoped lookups across all scope levels and checks role visibility', async () => {
    const { service, scope, prisma } = makeHarness();

    const adminLookups = await service.getLookups({
      id: 'a',
      role: 'ADMIN',
      roleId: null,
      sessionId: 's',
      jti: 'j',
    } as never);
    expect(adminLookups['roles']).toHaveLength(1);

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: [] });
    const zeroWard = await service.getLookups({
      id: 'm0',
      role: 'MASTER',
      roleId: 'r-m',
      sessionId: 's',
      jti: 'j',
    } as never);
    expect(zeroWard['wards']).toEqual([]);
    expect(zeroWard['clubs']).toEqual([]);
    expect(zeroWard['classes']).toEqual([]);
    expect(zeroWard['instructors']).toEqual([]);

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] });
    await service.getLookups({ id: 'm1', role: 'MASTER', sessionId: 's', jti: 'j' } as never);

    scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: null, clubId: null });
    await service.getLookups({ id: 'c0', role: 'CUSTOM', sessionId: 's', jti: 'j' } as never);
    scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: 'p-1', clubId: 'c-1' });
    await service.getLookups({ id: 'c1', role: 'CUSTOM', sessionId: 's', jti: 'j' } as never);

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'p-1',
      clubIds: [],
      classIds: [],
    });
    await service.getLookups({ id: 'i0', role: 'INSTRUCTOR', sessionId: 's', jti: 'j' } as never);
    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'p-1',
      clubIds: ['c-1'],
      classIds: ['cls-1'],
    });
    await service.getLookups({ id: 'i1', role: 'INSTRUCTOR', sessionId: 's', jti: 'j' } as never);

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'p-1',
      personId: 'per-s',
      studentIds: [],
    });
    prisma.rolePermission.count.mockResolvedValueOnce(0);
    const stuEmpty = await service.getLookups({
      id: 'st0',
      role: 'STUDENT',
      roleId: 'r-stu',
      sessionId: 's',
      jti: 'j',
    } as never);
    expect(stuEmpty['instructors']).toEqual([]);
    expect(stuEmpty['roles']).toEqual([]);

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'p-1',
      personId: 'per-s',
      studentIds: ['stu-1'],
    });
    prisma.rolePermission.count.mockResolvedValueOnce(0);
    await service.getLookups({
      id: 'st1',
      role: 'STUDENT',
      roleId: 'r-stu',
      sessionId: 's',
      jti: 'j',
    } as never);

    (prisma.rolePermission as { findMany?: jest.Mock }).findMany = jest
      .fn()
      .mockResolvedValue([{ moduleCode: 'attendance' }]);
    const restricted = await service.getLookups({
      id: 'st2',
      role: 'STUDENT',
      roleId: 'r-stu',
      sessionId: 's',
      jti: 'j',
    } as never);
    expect(restricted['instructors']).toEqual([]);
    expect(restricted['wards']).toEqual([]);
    expect(restricted['venues']).toEqual([]);
    expect(restricted['clubs']).toEqual([]);
  });
});
