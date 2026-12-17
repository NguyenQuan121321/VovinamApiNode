import { SetMetadata } from '@nestjs/common';
import type { PermissionAction } from '@prisma/client';

export const PERMISSION_KEY = 'vovinam:permission';
export const GLOBAL_ROLE_ADMIN_KEY = 'vovinam:global-role-admin';

export interface RequiredPermission {
  module: string;
  action: PermissionAction;
}

/**
 * Declares the DB permission-matrix cell (role × module × action, V20-02) a
 * route requires. The PermissionsGuard enforces it against role_permissions;
 * routes without this metadata keep their static @Roles() behavior so the
 * migration to dynamic RBAC stays incremental (DECISIONS_LOG V20-02).
 */
export function RequirePermission(module: string, action: PermissionAction): MethodDecorator {
  return SetMetadata(PERMISSION_KEY, { module, action } satisfies RequiredPermission);
}

/**
 * Restricts a route to role administrators explicitly granted `managesGlobalRoles`
 * (UC-10.05..10.10). Enforced by PermissionsGuard alongside @RequirePermission.
 */
export function RequireGlobalRoleAdmin(): MethodDecorator {
  return SetMetadata(GLOBAL_ROLE_ADMIN_KEY, true);
}
