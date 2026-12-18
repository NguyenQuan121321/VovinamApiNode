import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../guards/authenticated-request';
import { ScopeService, validateRoleScopeInvariant } from './scope.service';

const adminCaller: AuthenticatedUser = {
  id: 'u-admin',
  role: 'ADMIN',
  roleId: 'r-admin',
  managesGlobalRoles: true,
  sessionId: 's-1',
  jti: 'j-1',
};

function makePrismaMock() {
  return {
    user: { findUnique: jest.fn(), count: jest.fn() },
    class: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn() },
    studentProfile: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
    parentStudentLink: { findMany: jest.fn().mockResolvedValue([]) },
    ward: { findUnique: jest.fn() },
    club: { findUnique: jest.fn() },
  };
}

describe('validateRoleScopeInvariant', () => {
  it('enforces system role-to-scope invariants', () => {
    expect(validateRoleScopeInvariant({ roleCode: 'ADMIN', isSystem: true }, undefined, {})).toBe(
      'PROVINCE',
    );
    expect(validateRoleScopeInvariant({ roleCode: 'MASTER', isSystem: true }, undefined, {})).toBe(
      'WARD',
    );
    expect(
      validateRoleScopeInvariant({ roleCode: 'INSTRUCTOR', isSystem: true }, undefined, {}),
    ).toBe('ASSIGNED');
    expect(validateRoleScopeInvariant({ roleCode: 'STUDENT', isSystem: true }, undefined, {})).toBe(
      'SELF',
    );
    expect(validateRoleScopeInvariant({ roleCode: 'PARENT', isSystem: true }, undefined, {})).toBe(
      'SELF',
    );
  });

  it('rejects mismatched scope or incompatible unit assignments', () => {
    expect(() =>
      validateRoleScopeInvariant({ roleCode: 'ADMIN', isSystem: true }, 'WARD' as never, {}),
    ).toThrow(BadRequestException);
    expect(() =>
      validateRoleScopeInvariant({ roleCode: 'MASTER', isSystem: true }, 'PROVINCE' as never, {}),
    ).toThrow(BadRequestException);
    expect(() =>
      validateRoleScopeInvariant({ roleCode: 'INSTRUCTOR', isSystem: true }, 'SELF' as never, {}),
    ).toThrow(BadRequestException);
    expect(() =>
      validateRoleScopeInvariant({ roleCode: 'STUDENT', isSystem: true }, 'PROVINCE' as never, {}),
    ).toThrow(BadRequestException);
    expect(() =>
      validateRoleScopeInvariant({ roleCode: 'ADMIN', isSystem: true }, 'PROVINCE' as never, {
        clubId: 'c-1',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      validateRoleScopeInvariant({ roleCode: 'MASTER', isSystem: true }, 'WARD' as never, {
        clubId: 'c-1',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      validateRoleScopeInvariant({ roleCode: 'INSTRUCTOR', isSystem: true }, 'ASSIGNED' as never, {
        wardId: 'w-1',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      validateRoleScopeInvariant({ roleCode: 'R-CLUB', isSystem: false }, 'CLUB' as never, {
        wardId: 'w-1',
      }),
    ).toThrow(BadRequestException);
  });

  it('defaults custom roles to SELF while allowing any valid scope', () => {
    expect(
      validateRoleScopeInvariant({ roleCode: 'R-CUSTOM', isSystem: false }, undefined, {}),
    ).toBe('SELF');
    expect(
      validateRoleScopeInvariant({ roleCode: 'R-CUSTOM', isSystem: false }, 'WARD' as never, {
        wardIds: ['w-1', 'w-2'],
      }),
    ).toBe('WARD');
  });
});

describe('ScopeService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let service: ScopeService;

  beforeEach(() => {
    prisma = makePrismaMock();
    service = new ScopeService(prisma as unknown as PrismaService);
  });

  it('resolves WARD scope from master_wards + users.wardId and isolates 0-ward masters', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-master',
      role: 'DYNAMIC',
      personId: 'p-1',
      provinceId: 'prov-1',
      wardId: null,
      clubId: null,
      scopeLevel: 'WARD',
      roleRef: { code: 'MASTER' },
      person: { masterProfile: { masterWards: [{ wardId: 'w-1' }, { wardId: 'w-2' }] } },
    });
    const scope = await service.resolve({ ...adminCaller, id: 'u-master', role: 'MASTER' });
    expect(scope).toEqual({ level: 'WARD', provinceId: 'prov-1', wardIds: ['w-1', 'w-2'] });

    // 0-ward master gets an impossible filter (empty dataset, UC-09.12).
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-master-empty',
      role: 'DYNAMIC',
      personId: 'p-2',
      provinceId: 'prov-1',
      wardId: null,
      clubId: null,
      scopeLevel: 'WARD',
      roleRef: { code: 'MASTER' },
      person: { masterProfile: { masterWards: [] } },
    });
    const emptyScope = await service.resolve({
      ...adminCaller,
      id: 'u-master-empty',
      role: 'MASTER',
    });
    expect(emptyScope).toEqual({ level: 'WARD', provinceId: 'prov-1', wardIds: [] });
    expect(service.buildUserWhere('u-master-empty', emptyScope)).toEqual({ id: { in: [] } });
  });

  it('resolves CLUB and ASSIGNED scopes from club_instructors and taught classes', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-inst',
      role: 'INSTRUCTOR',
      personId: 'p-i',
      provinceId: 'prov-1',
      wardId: null,
      clubId: null,
      scopeLevel: 'ASSIGNED',
      roleRef: { code: 'INSTRUCTOR' },
      person: {
        instructorProfile: {
          clubId: 'c-1',
          clubInstructors: [{ clubId: 'c-2' }],
        },
      },
    });
    prisma.class.findMany.mockResolvedValue([{ id: 'cls-1' }]);
    const scope = await service.resolve({ ...adminCaller, id: 'u-inst', role: 'INSTRUCTOR' });
    expect(scope).toEqual({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: ['c-1', 'c-2'],
      classIds: ['cls-1'],
    });
  });

  it('resolves SELF scope from own student profile and verified parent links', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-parent',
      role: 'PARENT',
      personId: 'p-par',
      provinceId: 'prov-1',
      wardId: null,
      clubId: null,
      scopeLevel: 'SELF',
      roleRef: { code: 'PARENT' },
      person: {},
    });
    prisma.studentProfile.findMany.mockResolvedValue([{ id: 'st-own' }]);
    prisma.parentStudentLink.findMany.mockResolvedValue([{ studentId: 'st-child' }]);
    const scope = await service.resolve({ ...adminCaller, id: 'u-parent', role: 'PARENT' });
    expect(scope).toEqual({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: 'p-par',
      studentIds: ['st-own', 'st-child'],
    });
  });

  it('answers uniform 404 on cross-scope user, ward, club, class and student IDs', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-master',
      role: 'DYNAMIC',
      personId: 'p-1',
      provinceId: 'prov-1',
      wardId: 'w-1',
      clubId: null,
      scopeLevel: 'WARD',
      roleRef: { code: 'MASTER' },
      person: { masterProfile: { masterWards: [{ wardId: 'w-1' }] } },
    });
    const master = { ...adminCaller, id: 'u-master', role: 'MASTER' };

    prisma.user.count.mockResolvedValue(0);
    await expect(service.assertCanAccessUser(master, 'foreign-user')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.ward.findUnique.mockResolvedValue({ id: 'w-2', provinceId: 'prov-1' });
    await expect(service.assertCanAccessWard(master, 'w-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.ward.findUnique.mockResolvedValue({ id: 'w-1', provinceId: 'prov-1' });
    await expect(service.assertCanAccessWard(master, 'w-1')).resolves.toBeUndefined();

    prisma.club.findUnique.mockResolvedValue({
      id: 'c-2',
      wardId: 'w-2',
      ward: { provinceId: 'prov-1' },
    });
    await expect(service.assertCanAccessClub(master, 'c-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.class.findUnique.mockResolvedValue({
      id: 'cls-2',
      instructorId: 'u-other',
      clubId: 'c-2',
      club: { wardId: 'w-2', ward: { provinceId: 'prov-1' } },
    });
    await expect(service.assertCanAccessClass(master, 'cls-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.studentProfile.findFirst.mockResolvedValue({
      id: 'st-2',
      userId: null,
      personId: 'p-other',
      provinceId: 'prov-1',
      clubId: 'c-2',
      club: { wardId: 'w-2', ward: { provinceId: 'prov-1' } },
      enrollments: [
        {
          class: {
            id: 'cls-2',
            instructorId: 'u-other',
            clubId: 'c-2',
            club: { wardId: 'w-2', ward: { provinceId: 'prov-1' } },
          },
        },
      ],
    });
    await expect(service.assertCanAccessStudent(master, 'st-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('covers PROVINCE, CLUB, ASSIGNED, SELF, missing-user fallback, and allow/deny branches', async () => {
    // Missing user row falls back to empty SELF scope.
    prisma.user.findUnique.mockResolvedValueOnce(null);
    await expect(service.resolve(adminCaller)).resolves.toEqual({
      level: 'SELF',
      provinceId: null,
      personId: null,
      studentIds: [],
    });

    // PROVINCE scope: allows same province, rejects foreign province across ward/club/class/student.
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-admin',
      role: 'ADMIN',
      personId: 'p-a',
      provinceId: 'prov-1',
      wardId: null,
      clubId: null,
      scopeLevel: 'PROVINCE',
      roleRef: { code: 'ADMIN' },
      person: null,
    });
    expect(service.buildUserWhere('u-admin', { level: 'PROVINCE', provinceId: 'prov-1' })).toEqual({
      provinceId: 'prov-1',
    });

    prisma.ward.findUnique.mockResolvedValueOnce(null);
    await expect(service.assertCanAccessWard(adminCaller, 'w-missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.ward.findUnique.mockResolvedValueOnce({ id: 'w-x', provinceId: 'prov-2' });
    await expect(service.assertCanAccessWard(adminCaller, 'w-x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.ward.findUnique.mockResolvedValueOnce({ id: 'w-1', provinceId: 'prov-1' });
    await expect(service.assertCanAccessWard(adminCaller, 'w-1')).resolves.toBeUndefined();

    prisma.club.findUnique.mockResolvedValueOnce(null);
    await expect(service.assertCanAccessClub(adminCaller, 'c-missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.club.findUnique.mockResolvedValueOnce({
      id: 'c-x',
      wardId: 'w-x',
      ward: { provinceId: 'prov-2' },
    });
    await expect(service.assertCanAccessClub(adminCaller, 'c-x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.club.findUnique.mockResolvedValueOnce({
      id: 'c-1',
      wardId: 'w-1',
      ward: { provinceId: 'prov-1' },
    });
    await expect(service.assertCanAccessClub(adminCaller, 'c-1')).resolves.toBeUndefined();

    prisma.class.findUnique.mockResolvedValueOnce(null);
    await expect(service.assertCanAccessClass(adminCaller, 'cls-missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.class.findUnique.mockResolvedValueOnce({
      id: 'cls-x',
      instructorId: 'u-1',
      clubId: 'c-x',
      club: { wardId: 'w-x', ward: { provinceId: 'prov-2' } },
    });
    await expect(service.assertCanAccessClass(adminCaller, 'cls-x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.class.findUnique.mockResolvedValueOnce({
      id: 'cls-1',
      instructorId: 'u-1',
      clubId: 'c-1',
      club: { wardId: 'w-1', ward: { provinceId: 'prov-1' } },
    });
    await expect(service.assertCanAccessClass(adminCaller, 'cls-1')).resolves.toBeUndefined();

    prisma.studentProfile.findFirst.mockResolvedValueOnce(null);
    await expect(service.assertCanAccessStudent(adminCaller, 'st-missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.studentProfile.findFirst.mockResolvedValueOnce({
      id: 'st-foreign',
      userId: null,
      personId: null,
      provinceId: 'prov-2',
      clubId: 'c-x',
      club: { wardId: 'w-x', ward: { provinceId: 'prov-2' } },
      enrollments: [
        {
          class: {
            id: 'cls-x',
            instructorId: 'u-1',
            clubId: 'c-x',
            club: { wardId: 'w-x', ward: { provinceId: 'prov-2' } },
          },
        },
      ],
    });
    await expect(service.assertCanAccessStudent(adminCaller, 'st-foreign')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    // CLUB scope branches.
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-club',
      role: 'DYNAMIC',
      personId: 'p-c',
      provinceId: 'prov-1',
      wardId: null,
      clubId: 'c-1',
      scopeLevel: 'CLUB',
      roleRef: { code: 'R-CLUB' },
      person: null,
    });
    const clubCaller = { ...adminCaller, id: 'u-club', role: 'R-CLUB' };
    expect(
      service.buildUserWhere('u-club', { level: 'CLUB', provinceId: 'prov-1', clubId: null }),
    ).toEqual({
      id: { in: [] },
    });
    expect(
      service.buildUserWhere('u-club', { level: 'CLUB', provinceId: 'prov-1', clubId: 'c-1' }),
    ).toMatchObject({
      provinceId: 'prov-1',
    });
    prisma.club.findUnique.mockResolvedValueOnce({
      id: 'c-1',
      wardId: 'w-1',
      ward: { provinceId: 'prov-1' },
    });
    await expect(service.assertCanAccessClub(clubCaller, 'c-1')).resolves.toBeUndefined();
    prisma.club.findUnique.mockResolvedValueOnce({
      id: 'c-2',
      wardId: 'w-1',
      ward: { provinceId: 'prov-1' },
    });
    await expect(service.assertCanAccessClub(clubCaller, 'c-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.class.findUnique.mockResolvedValueOnce({
      id: 'cls-1',
      instructorId: 'u-1',
      clubId: 'c-1',
      club: null,
    });
    await expect(service.assertCanAccessClass(clubCaller, 'cls-1')).resolves.toBeUndefined();
    prisma.class.findUnique.mockResolvedValueOnce({
      id: 'cls-2',
      instructorId: 'u-1',
      clubId: 'c-2',
      club: null,
    });
    await expect(service.assertCanAccessClass(clubCaller, 'cls-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.studentProfile.findFirst.mockResolvedValueOnce({
      id: 'st-1',
      userId: null,
      personId: null,
      provinceId: 'prov-1',
      clubId: 'c-1',
      club: null,
      enrollments: [{ class: { id: 'cls-1', instructorId: 'u-1', clubId: 'c-1', club: null } }],
    });
    await expect(service.assertCanAccessStudent(clubCaller, 'st-1')).resolves.toBeUndefined();

    // ASSIGNED scope branches.
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-inst',
      role: 'INSTRUCTOR',
      personId: 'p-i',
      provinceId: 'prov-1',
      wardId: null,
      clubId: null,
      scopeLevel: 'ASSIGNED',
      roleRef: { code: 'INSTRUCTOR' },
      person: { instructorProfile: { clubId: 'c-1', clubInstructors: [] } },
    });
    prisma.class.findMany.mockResolvedValue([{ id: 'cls-1' }]);
    const instCaller = { ...adminCaller, id: 'u-inst', role: 'INSTRUCTOR' };
    prisma.club.findUnique.mockResolvedValueOnce({
      id: 'c-1',
      wardId: 'w-1',
      ward: { provinceId: 'prov-1' },
    });
    await expect(service.assertCanAccessClub(instCaller, 'c-1')).resolves.toBeUndefined();
    prisma.club.findUnique.mockResolvedValueOnce({
      id: 'c-2',
      wardId: 'w-1',
      ward: { provinceId: 'prov-1' },
    });
    await expect(service.assertCanAccessClub(instCaller, 'c-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.class.findUnique.mockResolvedValueOnce({
      id: 'cls-1',
      instructorId: 'u-inst',
      clubId: 'c-1',
      club: null,
    });
    await expect(service.assertCanAccessClass(instCaller, 'cls-1')).resolves.toBeUndefined();
    prisma.class.findUnique.mockResolvedValueOnce({
      id: 'cls-2',
      instructorId: 'u-other',
      clubId: 'c-2',
      club: null,
    });
    await expect(service.assertCanAccessClass(instCaller, 'cls-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    // ASSIGNED instructor must NOT access another instructor's class even in the same club c-1.
    prisma.class.findUnique.mockResolvedValueOnce({
      id: 'cls-club-peer',
      instructorId: 'u-other',
      clubId: 'c-1',
      club: null,
    });
    await expect(service.assertCanAccessClass(instCaller, 'cls-club-peer')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.studentProfile.findFirst.mockResolvedValueOnce({
      id: 'st-2',
      userId: null,
      personId: null,
      provinceId: 'prov-1',
      clubId: 'c-2',
      club: null,
      enrollments: [{ class: { id: 'cls-2', instructorId: 'u-other', clubId: 'c-2', club: null } }],
    });
    await expect(service.assertCanAccessStudent(instCaller, 'st-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    // SELF scope branches.
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-self',
      role: 'STUDENT',
      personId: 'p-self',
      provinceId: 'prov-1',
      wardId: null,
      clubId: null,
      scopeLevel: 'SELF',
      roleRef: { code: 'STUDENT' },
      person: null,
    });
    prisma.studentProfile.findMany.mockResolvedValue([{ id: 'st-self' }]);
    prisma.parentStudentLink.findMany.mockResolvedValue([]);
    const selfCaller = { ...adminCaller, id: 'u-self', role: 'STUDENT' };
    prisma.ward.findUnique.mockResolvedValueOnce({ id: 'w-1', provinceId: 'prov-1' });
    await expect(service.assertCanAccessWard(selfCaller, 'w-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.club.findUnique.mockResolvedValueOnce({
      id: 'c-1',
      wardId: 'w-1',
      ward: { provinceId: 'prov-1' },
    });
    await expect(service.assertCanAccessClub(selfCaller, 'c-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.class.findUnique.mockResolvedValueOnce({
      id: 'cls-1',
      instructorId: 'u-1',
      clubId: 'c-1',
      club: null,
    });
    await expect(service.assertCanAccessClass(selfCaller, 'cls-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.studentProfile.findFirst.mockResolvedValueOnce({
      id: 'st-self',
      userId: 'u-self',
      personId: 'p-self',
      provinceId: 'prov-1',
      clubId: null,
      club: null,
      enrollments: [],
    });
    await expect(service.assertCanAccessStudent(selfCaller, 'st-self')).resolves.toBeUndefined();
    prisma.studentProfile.findFirst.mockResolvedValueOnce({
      id: 'st-other',
      userId: 'u-other',
      personId: 'p-other',
      provinceId: 'prov-1',
      clubId: null,
      club: null,
      enrollments: [],
    });
    await expect(service.assertCanAccessStudent(selfCaller, 'st-other')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('builds studentScopeWhere across PROVINCE, WARD, CLUB, ASSIGNED, and SELF scopes', async () => {
    expect(service.buildStudentWhere('u-a', { level: 'PROVINCE', provinceId: null })).toEqual({});
    expect(
      service.buildStudentWhere('u-a', { level: 'PROVINCE', provinceId: 'prov-1' }),
    ).toHaveProperty('OR');
    expect(
      service.buildStudentWhere('u-m', { level: 'WARD', provinceId: 'prov-1', wardIds: [] }),
    ).toEqual({ id: { in: [] } });
    expect(
      service.buildStudentWhere('u-m', { level: 'WARD', provinceId: 'prov-1', wardIds: ['w-1'] }),
    ).toHaveProperty('AND');
    expect(
      service.buildStudentWhere('u-c', { level: 'CLUB', provinceId: 'prov-1', clubId: null }),
    ).toEqual({ id: { in: [] } });
    expect(
      service.buildStudentWhere('u-c', { level: 'CLUB', provinceId: 'prov-1', clubId: 'c-1' }),
    ).toHaveProperty('OR');
    expect(
      service.buildStudentWhere('u-i', {
        level: 'ASSIGNED',
        provinceId: 'prov-1',
        clubIds: ['c-1'],
        classIds: ['cls-1'],
      }),
    ).toEqual({
      enrollments: {
        some: { leftAt: null, cancelledAt: null, class: { instructorId: 'u-i' } },
      },
    });
    expect(
      service.buildStudentWhere('u-s', {
        level: 'SELF',
        provinceId: 'prov-1',
        personId: 'p-1',
        studentIds: ['st-1'],
      }),
    ).toEqual({ id: { in: ['st-1'] } });
  });
});
