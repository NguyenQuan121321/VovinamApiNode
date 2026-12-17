import { BadRequestException, Injectable } from '@nestjs/common';
import { PermissionAction, type UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { sortActions } from './roles.service';

const VALID_ACTIONS = new Set<string>(Object.values(PermissionAction));
const LEGACY_ENUM_CODES = new Set<string>(['ADMIN', 'INSTRUCTOR', 'STUDENT', 'PARENT']);
const ACTION_ORDER = ['V', 'C', 'E', 'D', 'A', 'P'] as const;

export function formatPermissionMatrix(
  rows: Array<{ roleId: string; moduleCode: string; action: PermissionAction }>,
  roleCodeById: Map<string, string>,
): Record<string, Record<string, string>> {
  const grouped = new Map<string, Map<string, Set<string>>>();
  for (const row of rows) {
    const roleCode = roleCodeById.get(row.roleId);
    if (roleCode === undefined) continue;
    let byRole = grouped.get(row.moduleCode);
    if (byRole === undefined) {
      byRole = new Map<string, Set<string>>();
      grouped.set(row.moduleCode, byRole);
    }
    let actions = byRole.get(roleCode);
    if (actions === undefined) {
      actions = new Set<string>();
      byRole.set(roleCode, actions);
    }
    actions.add(row.action);
  }
  const matrix: Record<string, Record<string, string>> = {};
  for (const [moduleCode, byRole] of grouped) {
    const entry: Record<string, string> = {};
    for (const [roleCode, actions] of byRole) {
      entry[roleCode] = ACTION_ORDER.filter((a) => actions.has(a)).join('');
    }
    matrix[moduleCode] = entry;
  }
  return matrix;
}

/**
 * Permission matrix read & write (UC-10.09..10.10, API-144..145).
 *
 * GET /permissions returns the caller's effective permissions (and the full
 * role × module matrix for callers holding `roles:V`).
 * PATCH /permissions atomically updates the targeted (module, role) cells and
 * bumps pwdVersion + revokes active sessions for every user holding an affected
 * role so stale tokens cannot retain revoked permissions.
 */
@Injectable()
export class PermissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async getForCaller(caller: AuthenticatedUser): Promise<Record<string, unknown>> {
    const roleId =
      caller.roleId ??
      (
        await this.prisma.role.findUnique({
          where: { code: caller.role },
          select: { id: true },
        })
      )?.id ??
      null;

    const ownRows =
      roleId !== null
        ? await this.prisma.rolePermission.findMany({
            where: { roleId },
            select: { moduleCode: true, action: true },
          })
        : [];

    const ownByModule = new Map<string, string[]>();
    for (const row of ownRows) {
      const list = ownByModule.get(row.moduleCode) ?? [];
      list.push(row.action);
      ownByModule.set(row.moduleCode, list);
    }
    const permissions: Record<string, string> = {};
    for (const [moduleCode, actions] of ownByModule) {
      permissions[moduleCode] = sortActions(actions).join('');
    }

    const modules = await this.prisma.appModule.findMany({
      orderBy: { code: 'asc' },
      select: { code: true, name: true },
    });

    const canViewFullMatrix = ownRows.some(
      (row) => row.moduleCode === 'roles' && row.action === PermissionAction.V,
    );
    if (!canViewFullMatrix) {
      return {
        roleId,
        roleCode: caller.role,
        managesGlobalRoles: caller.managesGlobalRoles,
        permissions,
        modules,
      };
    }

    const [roles, allRows] = await Promise.all([
      this.prisma.role.findMany({
        orderBy: [{ isSystem: 'desc' }, { code: 'asc' }],
        select: { id: true, code: true, name: true, isSystem: true },
      }),
      this.prisma.rolePermission.findMany({
        select: { roleId: true, moduleCode: true, action: true },
      }),
    ]);
    const roleCodeById = new Map(roles.map((r) => [r.id, r.code]));
    return {
      roleId,
      roleCode: caller.role,
      managesGlobalRoles: caller.managesGlobalRoles,
      permissions,
      modules,
      roles,
      matrix: formatPermissionMatrix(allRows, roleCodeById),
    };
  }

  async updateMatrix(
    caller: AuthenticatedUser,
    matrix: Record<string, Record<string, string>>,
  ): Promise<Record<string, unknown>> {
    const moduleEntries = Object.entries(matrix);
    if (moduleEntries.length === 0) {
      throw new BadRequestException('matrix must contain at least one module');
    }

    const parsedEntries: Array<{
      moduleCode: string;
      roleCode: string;
      actions: PermissionAction[];
    }> = [];
    const requestedModules = new Set<string>();
    const requestedRoleCodes = new Set<string>();

    for (const [moduleCode, byRole] of moduleEntries) {
      if (typeof byRole !== 'object' || byRole === null || Array.isArray(byRole)) {
        throw new BadRequestException(`Module ${moduleCode} must map role codes to action strings`);
      }
      const roleEntries = Object.entries(byRole);
      if (roleEntries.length === 0) {
        throw new BadRequestException(`Module ${moduleCode} must specify at least one role`);
      }
      requestedModules.add(moduleCode);
      for (const [rawRoleCode, rawActions] of roleEntries) {
        if (typeof rawActions !== 'string') {
          throw new BadRequestException(
            `Permission actions for ${moduleCode}.${rawRoleCode} must be a string`,
          );
        }
        const roleCode = rawRoleCode.trim().toUpperCase();
        requestedRoleCodes.add(roleCode);
        const actions = parseActions(rawActions, moduleCode, roleCode);
        parsedEntries.push({ moduleCode, roleCode, actions });
      }
    }

    const [existingModules, existingRoles] = await Promise.all([
      this.prisma.appModule.findMany({
        where: { code: { in: [...requestedModules] } },
        select: { code: true },
      }),
      this.prisma.role.findMany({
        where: { code: { in: [...requestedRoleCodes] } },
        select: { id: true, code: true },
      }),
    ]);
    const knownModules = new Set(existingModules.map((m) => m.code));
    const roleByCode = new Map(existingRoles.map((r) => [r.code, r]));

    for (const moduleCode of requestedModules) {
      if (!knownModules.has(moduleCode)) {
        throw new BadRequestException(`Unknown module: ${moduleCode}`);
      }
    }
    for (const roleCode of requestedRoleCodes) {
      if (!roleByCode.has(roleCode)) {
        throw new BadRequestException(`Unknown role: ${roleCode}`);
      }
    }

    // Guard against locking every admin out of reading or editing the permission matrix itself.
    for (const entry of parsedEntries) {
      if (
        entry.moduleCode === 'roles' &&
        entry.roleCode === 'ADMIN' &&
        (!entry.actions.includes(PermissionAction.V) || !entry.actions.includes(PermissionAction.E))
      ) {
        throw new BadRequestException('Cannot revoke roles management from ADMIN');
      }
    }

    const affectedRoleIds = new Set<string>();
    const affectedRoleCodes = new Set<string>();

    await this.prisma.$transaction(async (tx) => {
      for (const entry of parsedEntries) {
        const role = roleByCode.get(entry.roleCode);
        if (role === undefined) continue;
        const current = await tx.rolePermission.findMany({
          where: { roleId: role.id, moduleCode: entry.moduleCode },
          select: { action: true },
        });
        const currentSet = sortActions(current.map((c) => c.action)).join('');
        const nextSet = entry.actions.join('');
        if (currentSet === nextSet) {
          continue;
        }
        await tx.rolePermission.deleteMany({
          where: { roleId: role.id, moduleCode: entry.moduleCode },
        });
        if (entry.actions.length > 0) {
          await tx.rolePermission.createMany({
            data: entry.actions.map((action) => ({
              roleId: role.id,
              moduleCode: entry.moduleCode,
              action,
            })),
            skipDuplicates: true,
          });
        }
        affectedRoleIds.add(role.id);
        affectedRoleCodes.add(role.code);
      }

      if (affectedRoleIds.size > 0) {
        const legacyEnums = [...affectedRoleCodes].filter((code) =>
          LEGACY_ENUM_CODES.has(code),
        ) as UserRole[];
        const affectedUsers = await tx.user.findMany({
          where: {
            OR: [
              { roleId: { in: [...affectedRoleIds] } },
              ...(legacyEnums.length > 0 ? [{ roleId: null, role: { in: legacyEnums } }] : []),
            ],
          },
          select: { id: true },
        });
        const userIds = affectedUsers.map((u) => u.id);
        if (userIds.length > 0) {
          await tx.user.updateMany({
            where: { id: { in: userIds } },
            data: { pwdVersion: { increment: 1 } },
          });
          await tx.session.updateMany({
            where: { userId: { in: userIds }, revoked: false },
            data: { revoked: true },
          });
          await tx.refreshToken.updateMany({
            where: { userId: { in: userIds }, revoked: false },
            data: { revoked: true },
          });
        }
      }
    });

    this.audit.record({
      userId: caller.id,
      event: 'permissions_updated',
      success: true,
      detail: `roles:${[...affectedRoleCodes].join(',') || 'none'}`,
    });

    return this.getForCaller(caller);
  }
}

function parseActions(raw: string, moduleCode: string, roleCode: string): PermissionAction[] {
  const cleaned = raw.replace(/\s+/g, '').toUpperCase();
  const actions: PermissionAction[] = [];
  for (const ch of cleaned) {
    if (!VALID_ACTIONS.has(ch)) {
      throw new BadRequestException(
        `Invalid permission action "${ch}" for ${moduleCode}.${roleCode}`,
      );
    }
    actions.push(ch as PermissionAction);
  }
  return sortActions(actions) as PermissionAction[];
}
