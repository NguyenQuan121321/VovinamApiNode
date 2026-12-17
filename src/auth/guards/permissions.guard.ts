import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from './authenticated-request';
import {
  GLOBAL_ROLE_ADMIN_KEY,
  PERMISSION_KEY,
  type RequiredPermission,
} from './permissions.decorator';

/**
 * DB permission-matrix enforcement (V20-02): a route carrying @RequirePermission
 * is allowed only when the caller's role holds that (module, action) cell in
 * role_permissions — the matrix edited live through PATCH /permissions. Routes
 * carrying @RequireGlobalRoleAdmin() additionally require `managesGlobalRoles`.
 * Routes without either metadata pass through untouched; their static @Roles()
 * checks remain authoritative until their owning v20 task converts them.
 *
 * Runs after JwtAuthGuard + RolesGuard. Answers the uniform 403.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<RequiredPermission>(PERMISSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const requiresGlobalAdmin =
      this.reflector.getAllAndOverride<boolean>(GLOBAL_ROLE_ADMIN_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) === true;

    if (required === undefined && !requiresGlobalAdmin) {
      return true;
    }
    const user: AuthenticatedUser | undefined = context.switchToHttp().getRequest().user;
    if (user === undefined) {
      throw new UnauthorizedException('Unauthorized');
    }
    if (requiresGlobalAdmin && (user.role !== 'ADMIN' || user.managesGlobalRoles !== true)) {
      throw new ForbiddenException('Forbidden');
    }
    if (required !== undefined) {
      if (user.roleId === null || user.roleId === undefined) {
        // No role to check against: fail closed.
        throw new ForbiddenException('Forbidden');
      }
      const cell = await this.prisma.rolePermission.findUnique({
        where: {
          roleId_moduleCode_action: {
            roleId: user.roleId,
            moduleCode: required.module,
            action: required.action,
          },
        },
        select: { action: true },
      });
      if (cell === null) {
        throw new ForbiddenException('Forbidden');
      }
    }
    return true;
  }
}
