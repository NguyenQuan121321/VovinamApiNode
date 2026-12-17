import { SetMetadata } from '@nestjs/common';

export const ROLES_KEY = 'vovinam:roles';

/**
 * Static role restriction (plan 4.2) — compared against the caller's role CODE
 * (dynamic RBAC, V20-02). Data-scoped access still goes through the ownership
 * guard (plan 7.3) or the ScopeService.
 */
export function Roles(...roles: string[]): MethodDecorator & ClassDecorator {
  return SetMetadata(ROLES_KEY, roles);
}
