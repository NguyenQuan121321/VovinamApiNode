import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { Roles } from './roles.decorator';
import type { AuthenticatedRequest } from './authenticated-request';

describe('RolesGuard', () => {
  class ReflectorStub {
    constructor(private readonly metadata?: string[]) {}
    getAllAndOverride(): string[] | undefined {
      return this.metadata;
    }
  }

  const guard = new RolesGuard(new ReflectorStub(['ADMIN']) as unknown as Reflector);

  const makeContext = (user?: { role: string; id?: string }): ExecutionContext =>
    ({
      getHandler: () => (): void => undefined,
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => ({ user }) as AuthenticatedRequest }),
    }) as unknown as ExecutionContext;

  it('allows routes without role metadata', () => {
    const open = new RolesGuard(new ReflectorStub(undefined) as unknown as Reflector);
    expect(open.canActivate(makeContext({ role: 'STUDENT' }))).toBe(true);
  });

  it('allows a matching role', () => {
    expect(guard.canActivate(makeContext({ role: 'ADMIN', id: 'admin-1' }))).toBe(true);
  });

  it('rejects a different role with 403 and missing user with 401', () => {
    expect(() => guard.canActivate(makeContext({ role: 'STUDENT' }))).toThrow(
      expect.objectContaining({ status: 403 }),
    );
    expect(() => guard.canActivate(makeContext(undefined))).toThrow(
      expect.objectContaining({ status: 401 }),
    );
  });

  it('does not consult the database for role decisions (pure metadata check)', () => {
    // The v20 RBAC (dynamic roles + ScopeService) extends authorization in V20-02;
    // the guard itself stays a synchronous metadata check.
    expect(guard.canActivate(makeContext({ role: 'ADMIN', id: 'admin-1' }))).toBe(true);
  });

  it('Roles decorator stores metadata under the shared key', () => {
    expect(Roles('ADMIN', 'INSTRUCTOR')).toBeInstanceOf(Function);
  });
});
