import { randomInt } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { CreateRoleDto, ListRolesQueryDto, UpdateRoleDto } from './dto/rbac.dto';

const PAGE_MAX = 100;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ACTION_ORDER = ['V', 'C', 'E', 'D', 'A', 'P'] as const;
const ACTIVE_USERS_COUNT = { select: { users: { where: { deletedAt: null } } } } as const;

export function sortActions(actions: Iterable<string>): string[] {
  const unique = new Set(actions);
  return ACTION_ORDER.filter((a) => unique.has(a));
}

/**
 * Dynamic role catalog (UC-10.01..UC-10.08).
 * Role codes are server-generated and read-only; system roles (isSystem=true)
 * cannot be renamed or deleted; roles assigned to any user cannot be deleted.
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(query: ListRolesQueryDto): Promise<Record<string, unknown>> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, PAGE_MAX);
    const where: Prisma.RoleWhereInput = {
      ...(query.search === undefined || query.search === ''
        ? {}
        : {
            OR: [
              { code: { contains: query.search, mode: 'insensitive' } },
              { name: { contains: query.search, mode: 'insensitive' } },
              { description: { contains: query.search, mode: 'insensitive' } },
            ],
          }),
      ...(query.isSystem === undefined ? {} : { isSystem: query.isSystem === 'true' }),
    };
    const [total, roles] = await this.prisma.$transaction([
      this.prisma.role.count({ where }),
      this.prisma.role.findMany({
        where,
        include: { _count: ACTIVE_USERS_COUNT },
        orderBy: [{ isSystem: 'desc' }, { code: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      items: roles.map((role) => ({
        id: role.id,
        code: role.code,
        name: role.name,
        description: role.description,
        isSystem: role.isSystem,
        userCount: role._count.users,
        createdAt: role.createdAt,
      })),
      total,
      page,
      limit,
    };
  }

  async getById(roleId: string): Promise<Record<string, unknown>> {
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      include: {
        _count: ACTIVE_USERS_COUNT,
        permissions: { select: { moduleCode: true, action: true } },
      },
    });
    if (role === null) {
      throw new NotFoundException('Not found');
    }
    const byModule = new Map<string, string[]>();
    for (const cell of role.permissions) {
      const list = byModule.get(cell.moduleCode) ?? [];
      list.push(cell.action);
      byModule.set(cell.moduleCode, list);
    }
    const permissions: Record<string, string> = {};
    for (const [moduleCode, actions] of byModule) {
      permissions[moduleCode] = sortActions(actions).join('');
    }
    return {
      id: role.id,
      code: role.code,
      name: role.name,
      description: role.description,
      isSystem: role.isSystem,
      userCount: role._count.users,
      createdAt: role.createdAt,
      permissions,
    };
  }

  async create(caller: AuthenticatedUser, dto: CreateRoleDto): Promise<Record<string, unknown>> {
    const name = dto.name.trim().replace(/\s+/g, ' ');
    if (name.length < 2) {
      throw new BadRequestException('Role name must be at least 2 characters');
    }
    const description = dto.description?.trim() || null;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateRoleCode();
      try {
        const created = await this.prisma.role.create({
          data: { code, name, description, isSystem: false },
          include: { _count: ACTIVE_USERS_COUNT },
        });
        this.audit.record({
          userId: caller.id,
          event: 'role_created',
          success: true,
          detail: `role:${created.id} code:${created.code}`,
        });
        return {
          id: created.id,
          code: created.code,
          name: created.name,
          description: created.description,
          isSystem: created.isSystem,
          userCount: created._count.users,
          createdAt: created.createdAt,
        };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          const target = String(error.meta?.target ?? '');
          if (target.includes('name')) {
            throw new ConflictException('Role name already exists');
          }
          continue;
        }
        throw error;
      }
    }
    throw new ConflictException('Could not generate a unique role code');
  }

  async update(
    caller: AuthenticatedUser,
    roleId: string,
    dto: UpdateRoleDto,
  ): Promise<Record<string, unknown>> {
    if (dto.name === undefined && dto.description === undefined) {
      throw new BadRequestException('Nothing to update');
    }
    const trimmedName = dto.name !== undefined ? dto.name.trim().replace(/\s+/g, ' ') : undefined;
    if (trimmedName !== undefined && trimmedName.length < 2) {
      throw new BadRequestException('Role name must be at least 2 characters');
    }
    const existing = await this.prisma.role.findUnique({ where: { id: roleId } });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    if (existing.isSystem && trimmedName !== undefined && trimmedName !== existing.name) {
      throw new ConflictException('System role cannot be renamed');
    }
    try {
      const updated = await this.prisma.role.update({
        where: { id: roleId },
        data: {
          ...(trimmedName === undefined ? {} : { name: trimmedName }),
          ...(dto.description === undefined
            ? {}
            : { description: dto.description === null ? null : dto.description.trim() || null }),
        },
        include: { _count: ACTIVE_USERS_COUNT },
      });
      this.audit.record({
        userId: caller.id,
        event: 'role_updated',
        success: true,
        detail: `role:${roleId}`,
      });
      return {
        id: updated.id,
        code: updated.code,
        name: updated.name,
        description: updated.description,
        isSystem: updated.isSystem,
        userCount: updated._count.users,
        createdAt: updated.createdAt,
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Role name already exists');
      }
      throw error;
    }
  }

  async remove(
    caller: AuthenticatedUser,
    roleId: string,
  ): Promise<{ id: string; deleted: boolean }> {
    const existing = await this.prisma.role.findUnique({ where: { id: roleId } });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    if (existing.isSystem) {
      throw new ConflictException('System roles cannot be deleted');
    }
    let detachedCount = 0;
    try {
      detachedCount = await this.prisma.$transaction(async (tx) => {
        const inUse = await tx.user.count({ where: { roleId, deletedAt: null } });
        if (inUse > 0) {
          throw new ConflictException('Role is currently assigned to one or more users');
        }
        // Soft-deleted accounts keep deletedAt/isActive/user.role and audit trail,
        // while detaching their FK so unused custom roles can be deleted cleanly.
        const detached = await tx.user.updateMany({
          where: { roleId, deletedAt: { not: null } },
          data: { roleId: null },
        });
        await tx.role.delete({ where: { id: roleId } });
        return detached.count;
      });
    } catch (error) {
      if (
        (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') ||
        (error instanceof Prisma.PrismaClientUnknownRequestError &&
          (error.message.includes('23001') || error.message.includes('23503')))
      ) {
        throw new ConflictException('Role is currently assigned to one or more users');
      }
      throw error;
    }
    this.audit.record({
      userId: caller.id,
      event: 'role_deleted',
      success: true,
      entityType: 'role',
      entityId: roleId,
      beforeData: { id: existing.id, code: existing.code, name: existing.name },
      detail: `role:${roleId} code:${existing.code} detachedSoftDeletedUsers:${detachedCount}`,
    });
    return { id: roleId, deleted: true };
  }
}

function generateRoleCode(): string {
  let suffix = '';
  for (let i = 0; i < 8; i += 1) {
    suffix += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)] as string;
  }
  return `R-${suffix}`;
}
