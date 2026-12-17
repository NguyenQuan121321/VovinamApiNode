import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedRequest, AuthenticatedUser } from './authenticated-request';
import {
  GLOBAL_ROLE_ADMIN_KEY,
  PERMISSION_KEY,
  RequireGlobalRoleAdmin,
  RequirePermission,
} from './permissions.decorator';
import { PermissionsGuard } from './permissions.guard';

function makeContext(user?: Partial<AuthenticatedUser>): ExecutionContext {
  const req: Partial<AuthenticatedRequest> = { user: user as AuthenticatedUser | undefined };
  return {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('PermissionsGuard', () => {
  const reflector = { getAllAndOverride: jest.fn() };
  const prisma = { rolePermission: { findUnique: jest.fn() } };
  const guard = new PermissionsGuard(
    reflector as unknown as Reflector,
    prisma as unknown as PrismaService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('passes routes without permission metadata', async () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);
    await expect(guard.canActivate(makeContext())).resolves.toBe(true);
    expect(prisma.rolePermission.findUnique).not.toHaveBeenCalled();
  });

  it('rejects missing user with 401 and missing roleId with 403', async () => {
    reflector.getAllAndOverride.mockImplementation((key: string) =>
      key === PERMISSION_KEY ? { module: 'users', action: 'V' } : undefined,
    );
    await expect(guard.canActivate(makeContext(undefined))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      guard.canActivate(makeContext({ id: 'u-1', role: 'ADMIN', roleId: null })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('checks role_permissions in DB and answers uniform 403 when missing', async () => {
    reflector.getAllAndOverride.mockImplementation((key: string) =>
      key === PERMISSION_KEY ? { module: 'users', action: 'E' } : undefined,
    );
    prisma.rolePermission.findUnique.mockResolvedValueOnce(null);
    await expect(
      guard.canActivate(makeContext({ id: 'u-1', role: 'STUDENT', roleId: 'r-1' })),
    ).rejects.toThrow(new ForbiddenException('Forbidden'));

    prisma.rolePermission.findUnique.mockResolvedValueOnce({ action: 'E' });
    await expect(
      guard.canActivate(makeContext({ id: 'u-1', role: 'ADMIN', roleId: 'r-admin' })),
    ).resolves.toBe(true);
    expect(prisma.rolePermission.findUnique).toHaveBeenCalledWith({
      where: {
        roleId_moduleCode_action: { roleId: 'r-admin', moduleCode: 'users', action: 'E' },
      },
      select: { action: true },
    });
  });

  it('enforces managesGlobalRoles independently or alongside permission checks', async () => {
    reflector.getAllAndOverride.mockImplementation((key: string) => {
      if (key === GLOBAL_ROLE_ADMIN_KEY) return true;
      if (key === PERMISSION_KEY) return { module: 'roles', action: 'C' };
      return undefined;
    });
    await expect(
      guard.canActivate(
        makeContext({ id: 'u-1', role: 'ADMIN', roleId: 'r-admin', managesGlobalRoles: false }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      guard.canActivate(
        makeContext({ id: 'u-2', role: 'MASTER', roleId: 'r-master', managesGlobalRoles: true }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.rolePermission.findUnique).not.toHaveBeenCalled();

    prisma.rolePermission.findUnique.mockResolvedValueOnce({ action: 'C' });
    await expect(
      guard.canActivate(
        makeContext({ id: 'u-1', role: 'ADMIN', roleId: 'r-admin', managesGlobalRoles: true }),
      ),
    ).resolves.toBe(true);
  });

  it('decorators attach metadata', () => {
    expect(typeof RequirePermission('roles', 'V')).toBe('function');
    expect(typeof RequireGlobalRoleAdmin()).toBe('function');
  });
});
