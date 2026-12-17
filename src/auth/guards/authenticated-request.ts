import type { Request } from 'express';

/**
 * The authenticated caller. `role` is the role CODE (dynamic RBAC, V20-02): the
 * code of the linked roles row, falling back to the legacy enum value while
 * `roleId` is not yet linked. Legacy modules compare it against string literals
 * ('ADMIN', ...) and stay fail-closed for roles they do not know.
 */
export interface AuthenticatedUser {
  id: string;
  role: string;
  /** Authoritative dynamic role id, when the account has one. */
  roleId?: string | null;
  /** Only role admins with this flag may manage the global role matrix. */
  managesGlobalRoles?: boolean;
  sessionId: string;
  jti: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}
