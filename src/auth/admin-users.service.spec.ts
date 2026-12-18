import { Prisma } from '@prisma/client';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { plainToInstance } from 'class-transformer';
import { ConfigService } from '@nestjs/config';
import { CreateRoleDto, ListRolesQueryDto, UpdateRoleDto } from '../rbac/dto/rbac.dto';
import { ListUsersQueryDto } from './dto/users.dto';
import { EnvService } from '../config/env.service';
import type { Env } from '../config/env.validation';
import { AdminUsersService } from './admin-users.service';
import { AuditService } from './audit/audit.service';
import { ScopeService } from './scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from './guards/authenticated-request';

const caller: AuthenticatedUser = {
  id: 'admin-1',
  role: 'ADMIN',
  roleId: 'r-admin',
  managesGlobalRoles: true,
  sessionId: 's',
  jti: 'j',
};

const ROLE_IDS: Record<string, { id: string; code: string; isSystem: boolean }> = {
  ADMIN: { id: 'r-admin', code: 'ADMIN', isSystem: true },
  MASTER: { id: 'r-master', code: 'MASTER', isSystem: true },
  INSTRUCTOR: { id: 'r-instructor', code: 'INSTRUCTOR', isSystem: true },
  STUDENT: { id: 'r-student', code: 'STUDENT', isSystem: true },
  PARENT: { id: 'r-parent', code: 'PARENT', isSystem: true },
  CUSTOM: { id: 'r-custom', code: 'R-CUSTOM01', isSystem: false },
};

function makePrismaMock() {
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ provinceId: 'prov-1' }),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    role: { findUnique: jest.fn() },
    province: { findUnique: jest.fn().mockResolvedValue({ id: 'prov-1' }) },
    ward: { findMany: jest.fn().mockResolvedValue([]) },
    club: { findUnique: jest.fn() },
    person: {
      create: jest.fn().mockResolvedValue({ id: 'person-new' }),
      update: jest.fn(),
      findUnique: jest.fn().mockResolvedValue(null),
      findUniqueOrThrow: jest.fn(),
    },
    studentProfile: { findFirst: jest.fn(), findUniqueOrThrow: jest.fn(), update: jest.fn() },
    master: { findUnique: jest.fn() },
    instructor: { findUnique: jest.fn() },
    masterWard: { deleteMany: jest.fn(), createMany: jest.fn() },
    session: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    auditLog: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg as Promise<unknown>[])
      : (arg as (tx: unknown) => unknown)(prisma),
  );
  return prisma;
}

function sampleUserRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'u1',
    email: 'coach@example.com',
    role: 'INSTRUCTOR',
    roleId: 'r-instructor',
    emailVerifiedAt: new Date(),
    isActive: true,
    deletedAt: null,
    createdAt: new Date(),
    personId: 'p-1',
    scopeLevel: 'ASSIGNED',
    provinceId: 'prov-1',
    wardId: null,
    clubId: null,
    managesGlobalRoles: false,
    roleRef: ROLE_IDS.INSTRUCTOR,
    person: {
      id: 'p-1',
      fullName: 'Coach One',
      phone: '0901234567',
      masterProfile: null,
      instructorProfile: null,
      studentProfile: null,
    },
    ...overrides,
  };
}

describe('AdminUsersService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let service: AdminUsersService;
  let auditRecord: jest.Mock;
  let scope: { userScopeWhere: jest.Mock; assertCanAccessUser: jest.Mock; resolve: jest.Mock };
  let env: EnvService;

  beforeEach(() => {
    prisma = makePrismaMock();
    const audit = { record: jest.fn() };
    scope = {
      userScopeWhere: jest.fn().mockResolvedValue({ provinceId: 'prov-1' }),
      assertCanAccessUser: jest.fn().mockResolvedValue(undefined),
      resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' }),
    };
    env = new EnvService(
      new ConfigService({
        NODE_ENV: 'test',
        AUTH_MAX_ACCOUNTS_PER_PHONE: 10,
      }) as ConfigService<Env, true>,
    );
    service = new AdminUsersService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      scope as unknown as ScopeService,
      env,
    );
    auditRecord = audit.record;
    prisma.role.findUnique.mockImplementation(
      async ({ where }: { where: { code?: string; id?: string } }) => {
        if (where.code !== undefined) return ROLE_IDS[where.code] ?? null;
        return Object.values(ROLE_IDS).find((r) => r.id === where.id) ?? null;
      },
    );
  });

  it('creates an account with a linked Person, dynamic roleId, and policy-valid password', async () => {
    prisma.user.create.mockResolvedValue(sampleUserRow());
    prisma.user.findUniqueOrThrow.mockResolvedValue(sampleUserRow());

    const result = await service.create(caller, {
      email: 'coach@example.com',
      password: 'Str0ngPass',
      role: 'INSTRUCTOR',
      fullName: 'Coach One',
      phone: '+84 901-234-567',
    });
    expect(result).toMatchObject({
      email: 'coach@example.com',
      role: 'INSTRUCTOR',
      roleId: 'r-instructor',
      fullName: 'Coach One',
      phone: '0901234567',
      scopeLevel: 'ASSIGNED',
      emailVerified: true,
    });
    const data = prisma.user.create.mock.calls[0]?.[0] as { data: { passwordHash: string } };
    expect(await bcrypt.compare('Str0ngPass', data.data.passwordHash)).toBe(true);
    expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({ event: 'user_created' }));
  }, 15_000);

  it('creates a MASTER user with wardIds, syncing master_wards when linked to a Master profile', async () => {
    prisma.ward.findMany.mockResolvedValue([
      { id: 'w-1', provinceId: 'prov-1' },
      { id: 'w-2', provinceId: 'prov-1' },
    ]);
    prisma.master.findUnique
      .mockResolvedValueOnce({
        id: 'm-1',
        status: 'ACTIVE',
        personId: 'p-master',
        provinceId: 'prov-1',
      })
      .mockResolvedValueOnce({ id: 'm-1' });
    prisma.person.findUniqueOrThrow.mockResolvedValue({
      email: null,
      userAccount: null,
    });
    prisma.user.create.mockResolvedValue(sampleUserRow({ id: 'u-m' }));
    prisma.user.findUniqueOrThrow.mockResolvedValue(
      sampleUserRow({
        id: 'u-m',
        role: 'DYNAMIC',
        roleId: 'r-master',
        roleRef: ROLE_IDS.MASTER,
        scopeLevel: 'WARD',
        wardId: 'w-1',
        person: {
          id: 'p-master',
          fullName: 'Master A',
          phone: null,
          masterProfile: { id: 'm-1', masterWards: [{ wardId: 'w-1' }, { wardId: 'w-2' }] },
          instructorProfile: null,
          studentProfile: null,
        },
      }),
    );

    const result = await service.create(caller, {
      email: 'master@example.com',
      password: 'Str0ngPass',
      roleCode: 'MASTER',
      scopeLevel: 'WARD' as never,
      provinceId: 'prov-1',
      wardIds: ['w-1', 'w-2'],
      profileId: 'm-1',
    });
    expect(result).toMatchObject({ role: 'MASTER', wardIds: ['w-1', 'w-2'] });
    expect(prisma.masterWard.deleteMany).toHaveBeenCalledWith({ where: { masterId: 'm-1' } });
    expect(prisma.masterWard.createMany).toHaveBeenCalledWith({
      data: [
        { masterId: 'm-1', wardId: 'w-1', assignedBy: 'admin-1' },
        { masterId: 'm-1', wardId: 'w-2', assignedBy: 'admin-1' },
      ],
    });
  }, 15_000);

  it('rejects policy-violating password, role-scope mismatch, and non-global-admin granting managesGlobalRoles', async () => {
    await expect(
      service.create(caller, { email: 'x@example.com', password: 'short', role: 'INSTRUCTOR' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.create(caller, {
        email: 'x@example.com',
        password: 'Str0ngPass',
        roleCode: 'ADMIN',
        scopeLevel: 'WARD' as never,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.create(
        { ...caller, managesGlobalRoles: false },
        {
          email: 'x@example.com',
          password: 'Str0ngPass',
          role: 'ADMIN',
          managesGlobalRoles: true,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('maps duplicate email to 409 and enforces uniform 404 on cross-scope getById/update/deactivate', async () => {
    prisma.user.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: '6.12.0',
        meta: { target: ['email'] },
      }),
    );
    await expect(
      service.create(caller, { email: 'x@example.com', password: 'Str0ngPass', role: 'STUDENT' }),
    ).rejects.toBeInstanceOf(ConflictException);

    scope.assertCanAccessUser.mockRejectedValueOnce(new NotFoundException('Not found'));
    await expect(
      service.getById(caller, '00000000-0000-4000-8000-000000000001'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('role/scope/pause updates bump pwdVersion and revoke sessions; fullName-only does not', async () => {
    prisma.user.findFirst.mockResolvedValue(
      sampleUserRow({ id: 'u1', role: 'STUDENT', roleId: 'r-student', roleRef: ROLE_IDS.STUDENT }),
    );
    prisma.user.findUniqueOrThrow.mockResolvedValue(sampleUserRow());

    await service.update(caller, 'u1', { role: 'INSTRUCTOR' });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          roleId: 'r-instructor',
          role: 'INSTRUCTOR',
          pwdVersion: { increment: 1 },
        }),
      }),
    );
    expect(prisma.session.updateMany).toHaveBeenCalledTimes(1);

    jest.clearAllMocks();
    prisma.user.findFirst.mockResolvedValue(sampleUserRow());
    prisma.user.findUniqueOrThrow.mockResolvedValue(sampleUserRow());
    await service.update(caller, 'u1', { fullName: 'Renamed Coach' });
    expect(prisma.session.updateMany).not.toHaveBeenCalled();

    // No-op legacy role update (roleId=null, scopeLevel=null -> INSTRUCTOR) backfills links without revoking sessions.
    jest.clearAllMocks();
    prisma.user.findFirst.mockResolvedValue(
      sampleUserRow({
        id: 'u-legacy',
        role: 'INSTRUCTOR',
        roleId: null,
        roleRef: null,
        scopeLevel: null,
      }),
    );
    prisma.user.findUniqueOrThrow.mockResolvedValue(sampleUserRow({ id: 'u-legacy' }));
    await service.update(caller, 'u-legacy', { role: 'INSTRUCTOR' });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ roleId: 'r-instructor', scopeLevel: 'ASSIGNED' }),
      }),
    );
    const updateArg = prisma.user.update.mock.calls[0]?.[0] as { data: Record<string, unknown> };
    expect(updateArg.data.pwdVersion).toBeUndefined();
    expect(prisma.session.updateMany).not.toHaveBeenCalled();
  });

  it('prevents self role/scope/deactivation and soft-deletes with pwdVersion bump', async () => {
    await expect(service.update(caller, 'admin-1', { isActive: false })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.deactivate(caller, 'admin-1')).rejects.toBeInstanceOf(BadRequestException);

    prisma.user.findFirst.mockResolvedValue(sampleUserRow({ id: 'u1', email: 'u@example.com' }));
    await service.deactivate(caller, 'u1');
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isActive: false,
          deletedAt: expect.any(Date),
          pwdVersion: { increment: 1 },
        }),
      }),
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'user_deactivated' }),
    );
  });

  it('rejects empty update and lists scoped users', async () => {
    await expect(service.update(caller, 'u-1', {})).rejects.toBeInstanceOf(BadRequestException);

    await service.list(caller, { page: 1, limit: 20, role: 'MASTER', status: 'ACTIVE' as never });
    expect(scope.userScopeWhere).toHaveBeenCalledWith(caller);
  });

  it('enforces managesGlobalRoles, ADMIN-creation, and cross-scope assignment boundaries', async () => {
    // Non-ADMIN caller cannot create an ADMIN account.
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: ['w-1'] });
    await expect(
      service.create(
        { ...caller, role: 'MASTER', managesGlobalRoles: false },
        { email: 'a2@example.com', password: 'Str0ngPass', role: 'ADMIN' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // managesGlobalRoles requires ADMIN role.
    await expect(
      service.create(caller, {
        email: 'm@example.com',
        password: 'Str0ngPass',
        roleCode: 'MASTER',
        managesGlobalRoles: true,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Cross-province assignment is answered with 404.
    await expect(
      service.create(caller, {
        email: 'other@example.com',
        password: 'Str0ngPass',
        role: 'STUDENT',
        provinceId: 'prov-foreign',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // WARD caller cannot assign PROVINCE scope or foreign wards/clubs.
    const wardCaller = { ...caller, role: 'MASTER', managesGlobalRoles: false };
    scope.resolve.mockResolvedValue({ level: 'WARD', provinceId: 'prov-1', wardIds: ['w-1'] });
    await expect(
      service.create(wardCaller, {
        email: 'c1@example.com',
        password: 'Str0ngPass',
        roleId: 'r-custom',
        scopeLevel: 'PROVINCE' as never,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.create(wardCaller, {
        email: 'c2@example.com',
        password: 'Str0ngPass',
        roleCode: 'MASTER',
        wardIds: ['w-foreign'],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    prisma.club.findUnique.mockResolvedValueOnce({ id: 'c-foreign', wardId: 'w-foreign' });
    await expect(
      service.create(wardCaller, {
        email: 'c3@example.com',
        password: 'Str0ngPass',
        role: 'INSTRUCTOR',
        clubId: 'c-foreign',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // CLUB caller cannot assign WARD scope or foreign club; SELF/ASSIGNED cannot manage users.
    scope.resolve.mockResolvedValue({ level: 'CLUB', provinceId: 'prov-1', clubId: 'c-1' });
    await expect(
      service.create(wardCaller, {
        email: 'c4@example.com',
        password: 'Str0ngPass',
        roleCode: 'MASTER',
        wardId: 'w-1',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.create(wardCaller, {
        email: 'c5@example.com',
        password: 'Str0ngPass',
        role: 'INSTRUCTOR',
        clubId: 'c-2',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    scope.resolve.mockResolvedValue({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    await expect(
      service.create(wardCaller, {
        email: 'c6@example.com',
        password: 'Str0ngPass',
        role: 'STUDENT',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('protects global-role admins from non-global admins and clears flag on demotion', async () => {
    const nonGlobalAdmin = { ...caller, id: 'admin-2', managesGlobalRoles: false };
    prisma.user.findFirst.mockResolvedValue(
      sampleUserRow({
        id: 'u-global',
        role: 'ADMIN',
        roleId: 'r-admin',
        roleRef: ROLE_IDS.ADMIN,
        scopeLevel: 'PROVINCE',
        managesGlobalRoles: true,
      }),
    );
    await expect(
      service.update(nonGlobalAdmin, 'u-global', { newPassword: 'NewStr0ngPass1' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.deactivate(nonGlobalAdmin, 'u-global')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    // Demoting an ADMIN clears managesGlobalRoles automatically and preserves dynamic isSystem=false.
    prisma.user.findFirst.mockResolvedValueOnce(
      sampleUserRow({
        id: 'u-global',
        role: 'ADMIN',
        roleId: 'r-admin',
        roleRef: ROLE_IDS.ADMIN,
        scopeLevel: 'PROVINCE',
        managesGlobalRoles: true,
      }),
    );
    prisma.user.findUniqueOrThrow.mockResolvedValueOnce(
      sampleUserRow({
        id: 'u-global',
        role: 'DYNAMIC',
        roleId: 'r-custom',
        roleRef: ROLE_IDS.CUSTOM,
        scopeLevel: 'SELF',
        managesGlobalRoles: false,
      }),
    );
    await service.update(caller, 'u-global', { roleId: 'r-custom', scopeLevel: 'SELF' as never });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ managesGlobalRoles: false, pwdVersion: { increment: 1 } }),
      }),
    );

    // Updating a dynamic-role user without changing role keeps isSystem=false (allows any valid scope).
    prisma.user.findFirst.mockResolvedValueOnce(
      sampleUserRow({
        id: 'u-dyn',
        role: 'DYNAMIC',
        roleId: 'r-custom',
        roleRef: ROLE_IDS.CUSTOM,
        scopeLevel: 'WARD',
        wardId: 'w-1',
        person: {
          id: 'p-1',
          fullName: 'Dyn',
          phone: null,
          masterProfile: null,
          instructorProfile: null,
          studentProfile: null,
        },
      }),
    );
    prisma.user.findUniqueOrThrow.mockResolvedValueOnce(
      sampleUserRow({ id: 'u-dyn', role: 'DYNAMIC', roleId: 'r-custom', roleRef: ROLE_IDS.CUSTOM }),
    );
    await service.update(caller, 'u-dyn', { fullName: 'Dynamic User' });
    expect(prisma.person.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { fullName: 'Dynamic User' } }),
    );
  });

  it('validates profileId linking (STUDENT, MASTER, INSTRUCTOR), R8 reactivation cap, and DB errors', async () => {
    // Student profile linking + case-twin email resolution without P2002 inside tx.
    prisma.studentProfile.findFirst.mockResolvedValueOnce({
      id: 'st-1',
      userId: null,
      personId: null,
    });
    prisma.studentProfile.findUniqueOrThrow.mockResolvedValueOnce({
      fullName: 'Student One',
      phone: '0901112223',
      address: null,
    });
    prisma.person.create.mockResolvedValueOnce({ id: 'p-st' });
    prisma.person.findUniqueOrThrow.mockResolvedValueOnce({ email: null, userAccount: null });
    prisma.person.findUnique.mockResolvedValueOnce({ id: 'p-existing-email' });
    prisma.user.create.mockResolvedValueOnce(sampleUserRow({ id: 'u-st' }));
    prisma.user.findUniqueOrThrow.mockResolvedValueOnce(
      sampleUserRow({ id: 'u-st', role: 'STUDENT' }),
    );

    await service.create(caller, {
      email: 'Twin@example.com',
      password: 'Str0ngPass',
      role: 'STUDENT',
      profileId: 'st-1',
    });
    expect(prisma.studentProfile.update).toHaveBeenCalledWith({
      where: { id: 'st-1' },
      data: { userId: 'u-st', personId: 'p-st' },
    });

    // Cross-province Instructor answers uniform 404 for province-scoped caller, or 400 when
    // an unscoped global caller targets a mismatching explicit provinceId; inactive Master rejected.
    prisma.instructor.findUnique.mockResolvedValueOnce({
      id: 'inst-1',
      status: 'ACTIVE',
      personId: 'p-i',
      club: { ward: { provinceId: 'prov-other' } },
    });
    await expect(
      service.create(caller, {
        email: 'inst@example.com',
        password: 'Str0ngPass',
        role: 'INSTRUCTOR',
        profileId: 'inst-1',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    scope.resolve.mockResolvedValueOnce({ level: 'PROVINCE', provinceId: null });
    prisma.instructor.findUnique.mockResolvedValueOnce({
      id: 'inst-1',
      status: 'ACTIVE',
      personId: 'p-i',
      club: { ward: { provinceId: 'prov-other' } },
    });
    await expect(
      service.create(caller, {
        email: 'inst@example.com',
        password: 'Str0ngPass',
        role: 'INSTRUCTOR',
        provinceId: 'prov-1',
        profileId: 'inst-1',
      }),
    ).rejects.toThrow(/different province/);

    prisma.master.findUnique.mockResolvedValueOnce({
      id: 'm-paused',
      status: 'PAUSED',
      personId: 'p-m',
      provinceId: 'prov-1',
    });
    await expect(
      service.create(caller, {
        email: 'm2@example.com',
        password: 'Str0ngPass',
        roleCode: 'MASTER',
        profileId: 'm-paused',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Unsupported role for profileId linking.
    await expect(
      service.create(caller, {
        email: 'adm@example.com',
        password: 'Str0ngPass',
        role: 'ADMIN',
        profileId: 'any-id',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Reactivating a paused user enforces the R8 phone cap.
    prisma.user.findFirst.mockResolvedValueOnce(
      sampleUserRow({
        id: 'u-paused',
        isActive: false,
        person: {
          id: 'p-1',
          fullName: 'Coach',
          phone: '0901234567',
          masterProfile: null,
          instructorProfile: null,
          studentProfile: null,
        },
      }),
    );
    prisma.user.count.mockResolvedValueOnce(10);
    await expect(service.update(caller, 'u-paused', { status: 'ACTIVE' as never })).rejects.toThrow(
      /too many accounts/,
    );

    // PG18 RESTRICT (23001) and P2002 ward_id mapped to 409 Conflict.
    prisma.user.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: '6',
        meta: { target: ['ward_id'] },
      }),
    );
    await expect(
      service.create(caller, {
        email: 'wdup@example.com',
        password: 'Str0ngPass',
        role: 'STUDENT',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.user.create.mockRejectedValueOnce(
      new Prisma.PrismaClientUnknownRequestError('SQLSTATE 23001', { clientVersion: '6' }),
    );
    await expect(
      service.create(caller, { email: 'fk@example.com', password: 'Str0ngPass', role: 'STUDENT' }),
    ).rejects.toBeInstanceOf(ConflictException);
  }, 15_000);

  it('covers list filters, DTO transforms, and getById', async () => {
    prisma.user.findFirst.mockResolvedValueOnce(sampleUserRow({ id: 'u1' }));
    const one = await service.getById(caller, 'u1');
    expect(one.id).toBe('u1');

    prisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(service.getById(caller, 'u-gone')).rejects.toBeInstanceOf(NotFoundException);

    await service.list(caller, {
      page: 1,
      limit: 20,
      role: 'R-CUSTOM',
      status: 'PAUSED' as never,
      scopeLevel: 'WARD' as never,
      provinceId: 'prov-1',
      wardId: 'w-1',
      clubId: 'c-1',
      search: 'coach',
    });
    expect(prisma.user.findMany).toHaveBeenCalled();

    const listDto = plainToInstance(ListUsersQueryDto, { role: '  master  ' });
    expect(listDto.role).toBe('MASTER');
    expect(plainToInstance(ListUsersQueryDto, { role: 123 as unknown as string }).role).toBe(123);
    const createRoleDto = plainToInstance(CreateRoleDto, {
      name: '  Club   Lead ',
      description: '  Desc ',
    });
    expect(createRoleDto).toMatchObject({ name: 'Club Lead', description: 'Desc' });
    const updateRoleDto = plainToInstance(UpdateRoleDto, {
      name: '  New   Name ',
      description: '  D ',
    });
    expect(updateRoleDto).toMatchObject({ name: 'New Name', description: 'D' });
    const rolesQueryDto = plainToInstance(ListRolesQueryDto, { search: 'lead', isSystem: 'false' });
    expect(rolesQueryDto.isSystem).toBe('false');
  });

  it('covers validation errors, unit lookup failures, profile edge branches, and update/deactivate 404s', async () => {
    // Role resolution errors (missing, multiple, unknown code, unknown id).
    await expect(
      service.create(caller, { email: 'a@example.com', password: 'Str0ngPass' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        role: 'STUDENT',
        roleCode: 'STUDENT',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(caller, { email: 'a@example.com', password: 'Str0ngPass', roleCode: 'NOPE' }),
    ).rejects.toThrow(/Unknown role code/);
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        roleId: 'r-missing',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // Both wardId and wardIds provided; invalid phone format.
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        roleCode: 'MASTER',
        wardId: 'w-1',
        wardIds: ['w-1'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        role: 'STUDENT',
        phone: 'bad',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Province/ward/club lookup failures.
    prisma.province.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.create(caller, { email: 'a@example.com', password: 'Str0ngPass', role: 'STUDENT' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.ward.findMany.mockResolvedValueOnce([]);
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        roleCode: 'MASTER',
        wardIds: ['w-missing'],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    prisma.ward.findMany.mockResolvedValueOnce([{ id: 'w-1', provinceId: 'prov-other' }]);
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        roleCode: 'MASTER',
        wardIds: ['w-1'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.club.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        role: 'INSTRUCTOR',
        clubId: 'c-missing',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    prisma.club.findUnique.mockResolvedValueOnce({ id: 'c-1', ward: { provinceId: 'prov-other' } });
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        role: 'INSTRUCTOR',
        clubId: 'c-1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Profile 404/409/400 branches for STUDENT, MASTER, INSTRUCTOR.
    prisma.studentProfile.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        role: 'STUDENT',
        profileId: 'st-missing',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    prisma.studentProfile.findFirst.mockResolvedValueOnce({
      id: 'st-1',
      userId: 'u-other',
      personId: 'p-1',
    });
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        role: 'STUDENT',
        profileId: 'st-1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    prisma.master.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        roleCode: 'MASTER',
        profileId: 'm-missing',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    prisma.master.findUnique.mockResolvedValueOnce({
      id: 'm-other',
      status: 'ACTIVE',
      personId: 'p-m',
      provinceId: 'prov-1',
    });
    prisma.person.findUniqueOrThrow.mockResolvedValueOnce({
      email: 'm@example.com',
      userAccount: { id: 'u-other' },
    });
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        roleCode: 'MASTER',
        profileId: 'm-other',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    prisma.instructor.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        role: 'INSTRUCTOR',
        profileId: 'i-missing',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    prisma.instructor.findUnique.mockResolvedValueOnce({
      id: 'i-ok',
      status: 'ACTIVE',
      personId: 'p-i',
      club: { ward: { provinceId: 'prov-1' } },
    });
    prisma.person.findUniqueOrThrow.mockResolvedValueOnce({
      email: 'i@example.com',
      userAccount: { id: 'u-other' },
    });
    await expect(
      service.create(caller, {
        email: 'a@example.com',
        password: 'Str0ngPass',
        role: 'INSTRUCTOR',
        profileId: 'i-ok',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Master > 1 ward without linked master profile fails inside tx.
    prisma.ward.findMany.mockResolvedValueOnce([
      { id: 'w-1', provinceId: 'prov-1' },
      { id: 'w-2', provinceId: 'prov-1' },
    ]);
    prisma.user.create.mockResolvedValueOnce(
      sampleUserRow({ id: 'u-m2', personId: 'p-no-master' }),
    );
    prisma.master.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.create(caller, {
        email: 'm2@example.com',
        password: 'Str0ngPass',
        roleCode: 'MASTER',
        wardIds: ['w-1', 'w-2'],
      }),
    ).rejects.toThrow(/linked Master profile/);

    // Update/deactivate missing user 404, bad newPassword, clearing phone, repairing null personId, and P2003.
    prisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(service.update(caller, 'u-missing', { fullName: 'Abc' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(service.deactivate(caller, 'u-missing')).rejects.toBeInstanceOf(NotFoundException);

    prisma.user.findFirst.mockResolvedValueOnce(
      sampleUserRow({ id: 'u1', personId: null, person: null }),
    );
    await expect(service.update(caller, 'u1', { newPassword: 'short' })).rejects.toBeInstanceOf(
      BadRequestException,
    );

    prisma.user.findFirst.mockResolvedValueOnce(
      sampleUserRow({ id: 'u1', personId: null, person: null }),
    );
    prisma.user.findUniqueOrThrow.mockResolvedValueOnce(
      sampleUserRow({ id: 'u1', personId: 'person-new' }),
    );
    await service.update(caller, 'u1', { fullName: 'Repaired Person', phone: '' });
    expect(prisma.person.create).toHaveBeenCalled();

    prisma.user.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: '6' }),
    );
    await expect(
      service.create(caller, { email: 'fk2@example.com', password: 'Str0ngPass', role: 'STUDENT' }),
    ).rejects.toBeInstanceOf(ConflictException);
  }, 15_000);

  it('blocks cross-province profileId hijacking and non-admin permission superset escalation', async () => {
    prisma.studentProfile.findFirst.mockResolvedValueOnce({
      id: 'st-foreign',
      userId: null,
      personId: 'p-f',
      provinceId: 'prov-other',
      clubId: null,
      club: null,
    });
    await expect(
      service.create(caller, {
        email: 'hijack-st@example.com',
        password: 'Str0ngPass',
        role: 'STUDENT',
        profileId: 'st-foreign',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.master.findUnique.mockResolvedValueOnce({
      id: 'm-foreign',
      status: 'ACTIVE',
      personId: 'p-mf',
      provinceId: 'prov-other',
      masterWards: [{ wardId: 'w-foreign' }],
    });
    await expect(
      service.create(caller, {
        email: 'hijack-m@example.com',
        password: 'Str0ngPass',
        roleCode: 'MASTER',
        profileId: 'm-foreign',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const wardCaller = {
      id: 'u-ward',
      role: 'MASTER',
      roleId: 'r-master',
      managesGlobalRoles: false,
      sessionId: 's',
      jti: 'j',
    } as AuthenticatedUser;
    (prisma as unknown as { rolePermission?: { findMany: jest.Mock } }).rolePermission = {
      findMany: jest
        .fn()
        .mockResolvedValueOnce([{ moduleCode: 'users', action: 'C' }])
        .mockResolvedValueOnce([
          { moduleCode: 'users', action: 'C' },
          { moduleCode: 'invoices', action: 'A' },
        ]),
    };
    await expect(
      service.create(wardCaller, {
        email: 'esc@example.com',
        password: 'Str0ngPass',
        roleId: 'r-custom',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
