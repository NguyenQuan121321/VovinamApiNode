import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { PermissionsService } from './permissions.service';

const admin: AuthenticatedUser = {
  id: 'admin-1',
  role: 'ADMIN',
  roleId: 'r-admin',
  managesGlobalRoles: true,
  sessionId: 's-1',
  jti: 'j-1',
};

describe('PermissionsService', () => {
  let prisma: {
    role: { findUnique: jest.Mock; findMany: jest.Mock };
    appModule: { findMany: jest.Mock };
    rolePermission: { findMany: jest.Mock; deleteMany: jest.Mock; createMany: jest.Mock };
    user: { findMany: jest.Mock; updateMany: jest.Mock };
    session: { updateMany: jest.Mock };
    refreshToken: { updateMany: jest.Mock };
    $transaction: jest.Mock;
  };
  let audit: { record: jest.Mock };
  let service: PermissionsService;

  beforeEach(() => {
    const tx = {
      rolePermission: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      user: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
      session: { updateMany: jest.fn() },
      refreshToken: { updateMany: jest.fn() },
    };
    prisma = {
      role: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      appModule: { findMany: jest.fn().mockResolvedValue([]) },
      rolePermission: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: tx.rolePermission.deleteMany,
        createMany: tx.rolePermission.createMany,
      },
      user: { findMany: tx.user.findMany, updateMany: tx.user.updateMany },
      session: { updateMany: tx.session.updateMany },
      refreshToken: { updateMany: tx.refreshToken.updateMany },
      $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(tx)),
    };
    audit = { record: jest.fn() };
    service = new PermissionsService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
    );
  });

  it('getForCaller returns own permissions for non-admins and full matrix for roles:V callers', async () => {
    prisma.rolePermission.findMany.mockResolvedValueOnce([
      { moduleCode: 'students', action: 'V' },
      { moduleCode: 'students', action: 'E' },
    ]);
    prisma.appModule.findMany.mockResolvedValueOnce([{ code: 'students', name: 'Hồ sơ' }]);

    const studentView = await service.getForCaller({
      id: 's-1',
      role: 'STUDENT',
      roleId: 'r-student',
      managesGlobalRoles: false,
      sessionId: 's',
      jti: 'j',
    });
    expect(studentView).toEqual({
      roleId: 'r-student',
      roleCode: 'STUDENT',
      managesGlobalRoles: false,
      permissions: { students: 'VE' },
      modules: [{ code: 'students', name: 'Hồ sơ' }],
    });
    expect(studentView).not.toHaveProperty('matrix');

    prisma.rolePermission.findMany
      .mockResolvedValueOnce([{ moduleCode: 'roles', action: 'V' }])
      .mockResolvedValueOnce([{ roleId: 'r-admin', moduleCode: 'roles', action: 'E' }]);
    prisma.appModule.findMany.mockResolvedValueOnce([{ code: 'roles', name: 'Vai trò' }]);
    prisma.role.findMany.mockResolvedValueOnce([
      { id: 'r-admin', code: 'ADMIN', name: 'Admin', isSystem: true },
    ]);
    const adminView = await service.getForCaller(admin);
    expect(adminView).toMatchObject({
      matrix: { roles: { ADMIN: 'E' } },
      roles: [{ id: 'r-admin', code: 'ADMIN', name: 'Admin', isSystem: true }],
    });
  });

  it('updateMatrix replaces cells and bumps pwdVersion + revokes sessions for affected users', async () => {
    prisma.appModule.findMany.mockResolvedValue([{ code: 'evaluations' }]);
    prisma.role.findMany
      .mockResolvedValueOnce([{ id: 'r-inst', code: 'INSTRUCTOR' }])
      .mockResolvedValueOnce([{ id: 'r-admin', code: 'ADMIN' }]);
    // After update, getForCaller queries admin's own rows and all rows.
    prisma.rolePermission.findMany
      .mockResolvedValueOnce([{ moduleCode: 'roles', action: 'V' }])
      .mockResolvedValueOnce([{ roleId: 'r-admin', moduleCode: 'roles', action: 'E' }]);

    // Inside tx: existing INSTRUCTOR evaluations was ['V'], new is ['V', 'C', 'E'].
    const tx = await prisma.$transaction(async (t: unknown) => t);
    (
      tx as { rolePermission: { findMany: jest.Mock } }
    ).rolePermission.findMany.mockResolvedValueOnce([{ action: 'V' }]);
    (tx as { user: { findMany: jest.Mock } }).user.findMany.mockResolvedValueOnce([
      { id: 'u-inst-1' },
      { id: 'u-inst-2' },
    ]);

    await service.updateMatrix(admin, { evaluations: { INSTRUCTOR: 'VCE' } });

    expect(prisma.rolePermission.deleteMany).toHaveBeenCalledWith({
      where: { roleId: 'r-inst', moduleCode: 'evaluations' },
    });
    expect(prisma.rolePermission.createMany).toHaveBeenCalledWith({
      data: [
        { roleId: 'r-inst', moduleCode: 'evaluations', action: 'V' },
        { roleId: 'r-inst', moduleCode: 'evaluations', action: 'C' },
        { roleId: 'r-inst', moduleCode: 'evaluations', action: 'E' },
      ],
      skipDuplicates: true,
    });
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['u-inst-1', 'u-inst-2'] } },
      data: { pwdVersion: { increment: 1 } },
    });
    expect(prisma.session.updateMany).toHaveBeenCalledWith({
      where: { userId: { in: ['u-inst-1', 'u-inst-2'] }, revoked: false },
      data: { revoked: true },
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'permissions_updated' }),
    );
  });

  it('rejects empty matrix, unknown modules/roles, and stripping ADMIN roles:E before writing', async () => {
    await expect(service.updateMatrix(admin, {})).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateMatrix(admin, { evaluations: {} })).rejects.toBeInstanceOf(
      BadRequestException,
    );

    // Unknown module (parse succeeds, fetch runs).
    prisma.appModule.findMany.mockResolvedValueOnce([]);
    prisma.role.findMany.mockResolvedValueOnce([]);
    await expect(service.updateMatrix(admin, { ghost: { ADMIN: 'V' } })).rejects.toThrow(
      /Unknown module/,
    );

    // Unknown role.
    prisma.appModule.findMany.mockResolvedValueOnce([{ code: 'evaluations' }]);
    prisma.role.findMany.mockResolvedValueOnce([]);
    await expect(service.updateMatrix(admin, { evaluations: { GHOST: 'V' } })).rejects.toThrow(
      /Unknown role/,
    );

    // Stripping ADMIN roles management (either V or E) is refused after successful resolution.
    prisma.appModule.findMany.mockResolvedValueOnce([{ code: 'roles' }]);
    prisma.role.findMany.mockResolvedValueOnce([{ id: 'r-admin', code: 'ADMIN' }]);
    await expect(service.updateMatrix(admin, { roles: { ADMIN: 'V' } })).rejects.toThrow(
      /Cannot revoke roles management from ADMIN/,
    );
    prisma.appModule.findMany.mockResolvedValueOnce([{ code: 'roles' }]);
    prisma.role.findMany.mockResolvedValueOnce([{ id: 'r-admin', code: 'ADMIN' }]);
    await expect(service.updateMatrix(admin, { roles: { ADMIN: 'E' } })).rejects.toThrow(
      /Cannot revoke roles management from ADMIN/,
    );
  });

  it('rejects malformed matrix entries and invalid action letters before any database access', async () => {
    await expect(
      service.updateMatrix(admin, { evaluations: [] as unknown as Record<string, string> }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateMatrix(admin, { evaluations: { ADMIN: 123 as unknown as string } }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateMatrix(admin, { evaluations: { ADMIN: 'VXZ' } })).rejects.toThrow(
      /Invalid permission action/,
    );
    expect(prisma.appModule.findMany).not.toHaveBeenCalled();
  });
});
