import {
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request } from 'express';
import { SHARED_STORE, type SharedStore } from '../../common/shared-store';
import { PrismaService } from '../../prisma/prisma.service';
import { requestContext } from '../../common/request-context';
import { TokenService } from '../domain/token.service';
import type { AuthenticatedRequest, AuthenticatedUser } from './authenticated-request';

/**
 * Bearer-token guard (plan 4.1): verifies signature/type/issuer, rejects denylisted
 * jti (logout), stale pwd_version (credential changes), deactivated accounts and
 * revoked or expired sessions. Every failure is a uniform 401.
 *
 * The caller's role is the dynamic role CODE (V20-02): the linked roles row's
 * code, falling back to the legacy enum value when the account predates its
 * role link. The resolution happens here so every consumer downstream (guards,
 * services) reads one consistent value.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly tokenService: TokenService,
    private readonly prisma: PrismaService,
    @Inject(SHARED_STORE) private readonly store: SharedStore,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const header = request.headers.authorization;
    if (header === undefined || !header.startsWith('Bearer ')) {
      throw new UnauthorizedException('Unauthorized');
    }
    let claims;
    try {
      claims = this.tokenService.verify(header.slice('Bearer '.length), 'access');
    } catch {
      throw new UnauthorizedException('Unauthorized');
    }
    const { sub, jti, sid, pwdver } = claims;
    if (typeof sub !== 'string' || typeof jti !== 'string' || typeof sid !== 'string') {
      throw new UnauthorizedException('Unauthorized');
    }
    if (this.store.get(`jti:denylist:${jti}`) !== undefined) {
      throw new UnauthorizedException('Unauthorized');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: sub },
      include: { roleRef: true, person: { select: { fullName: true } } },
    });
    if (user === null || user.deletedAt !== null || !user.isActive || user.pwdVersion !== pwdver) {
      throw new UnauthorizedException('Unauthorized');
    }
    const session = await this.prisma.session.findUnique({ where: { id: sid } });
    if (session === null || session.revoked || session.expiresAt <= new Date()) {
      throw new UnauthorizedException('Unauthorized');
    }
    const roleCode = user.roleRef?.code ?? user.role;
    // Legacy accounts may lack the role link: resolve it from the code so the
    // dynamic RBAC still sees the seeded system role. The roles rows are
    // guaranteed by the migrations (both insert them idempotently).
    const roleId = user.roleRef?.id ?? (await this.resolveRoleIdByCode(user.role));
    requestContext.setActor({
      id: user.id,
      role: roleCode,
      name: user.person?.fullName ?? null,
      provinceId: user.provinceId ?? null,
      wardId: user.wardId ?? null,
      clubId: user.clubId ?? null,
      scopeLevel: user.scopeLevel ?? null,
    });
    (request as AuthenticatedRequest).user = {
      id: user.id,
      role: roleCode,
      roleId,
      managesGlobalRoles: user.managesGlobalRoles,
      sessionId: sid,
      jti,
    } satisfies AuthenticatedUser;
    return true;
  }

  private async resolveRoleIdByCode(code: string): Promise<string | null> {
    const role = await this.prisma.role.findUnique({ where: { code }, select: { id: true } });
    return role?.id ?? null;
  }
}
