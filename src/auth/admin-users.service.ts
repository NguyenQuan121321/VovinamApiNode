import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { ActivityState, Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EnvService } from '../config/env.service';
import { AuditService } from './audit/audit.service';
import { validatePasswordPolicy } from './domain/password-policy';
import { isValidPhone, normalizePhone } from './domain/identifier';
import { ScopeService, SYSTEM_ROLE_SCOPE, validateRoleScopeInvariant } from './scope/scope.service';
import type { AuthenticatedUser } from './guards/authenticated-request';
import type { CreateUserDto, ListUsersQueryDto, UpdateUserDto } from './dto/users.dto';

const PAGE_MAX = 100;
const LEGACY_ENUM_SET = new Set<string>(['ADMIN', 'INSTRUCTOR', 'STUDENT', 'PARENT']);

export const USER_DETAIL_INCLUDE = {
  roleRef: { select: { id: true, code: true, name: true, isSystem: true } },
  person: {
    select: {
      id: true,
      fullName: true,
      phone: true,
      masterProfile: { select: { id: true, masterWards: { select: { wardId: true } } } },
      instructorProfile: { select: { id: true, clubId: true } },
      studentProfile: { select: { id: true } },
    },
  },
} satisfies Prisma.UserInclude;

export type UserWithDetails = Prisma.UserGetPayload<{ include: typeof USER_DETAIL_INCLUDE }>;

export function serializeUser(user: UserWithDetails): Record<string, unknown> {
  const roleCode = user.roleRef?.code ?? user.role;
  const masterWardIds = (user.person?.masterProfile?.masterWards ?? []).map((w) => w.wardId);
  const wardIds =
    masterWardIds.length > 0 ? masterWardIds : user.wardId !== null ? [user.wardId] : [];
  return {
    id: user.id,
    email: user.email,
    role: roleCode,
    roleId: user.roleRef?.id ?? user.roleId ?? null,
    roleName: user.roleRef?.name ?? null,
    emailVerified: user.emailVerifiedAt !== null,
    isActive: user.isActive,
    status: user.isActive ? ActivityState.ACTIVE : ActivityState.PAUSED,
    deletedAt: user.deletedAt,
    createdAt: user.createdAt,
    personId: user.personId,
    fullName: user.person?.fullName ?? null,
    phone: user.person?.phone ?? null,
    scopeLevel: user.scopeLevel,
    provinceId: user.provinceId,
    wardId: user.wardId,
    wardIds,
    clubId: user.clubId,
    managesGlobalRoles: user.managesGlobalRoles,
  };
}

/**
 * Admin backoffice over user accounts (UC-09.01..UC-09.16, V20-02).
 *
 * Every read and write is scoped through ScopeService (uniform 404 on foreign
 * or unknown ids). Role-to-scope invariants, verified profile linking, R8 phone
 * caps, and `managesGlobalRoles` checks are enforced server-side. Any change to
 * role, scope, activation, global-role privilege, or password bumps pwdVersion
 * and revokes all active sessions and refresh tokens in the same transaction.
 */
@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
    private readonly env: EnvService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListUsersQueryDto,
  ): Promise<Record<string, unknown>> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, PAGE_MAX);
    const scopeWhere = await this.scope.userScopeWhere(caller);
    const where = this.buildListWhere(scopeWhere, query);
    const [total, users] = await this.prisma.$transaction([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        include: USER_DETAIL_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return { items: users.map(serializeUser), total, page, limit };
  }

  async getById(caller: AuthenticatedUser, userId: string): Promise<Record<string, unknown>> {
    await this.scope.assertCanAccessUser(caller, userId);
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: USER_DETAIL_INCLUDE,
    });
    if (user === null) {
      throw new NotFoundException('Not found');
    }
    return serializeUser(user);
  }

  async create(caller: AuthenticatedUser, dto: CreateUserDto): Promise<Record<string, unknown>> {
    if (!validatePasswordPolicy(dto.password, [dto.email, dto.email.split('@')[0] ?? ''])) {
      throw new BadRequestException(
        'Password must be 8+ characters with letters and digits and must not contain the email',
      );
    }
    if (dto.managesGlobalRoles === true && caller.managesGlobalRoles !== true) {
      throw new ForbiddenException('Forbidden');
    }

    const role = await this.resolveRole(dto);
    if (role.code === 'ADMIN' && caller.role !== 'ADMIN') {
      throw new ForbiddenException('Forbidden');
    }
    if (
      role.code === 'ADMIN' &&
      dto.managesGlobalRoles === true &&
      caller.managesGlobalRoles !== true
    ) {
      throw new ForbiddenException('Forbidden');
    }
    await this.assertCallerCanGrantRole(caller, role.id);
    if (dto.managesGlobalRoles === true && role.code !== 'ADMIN') {
      throw new BadRequestException('Only ADMIN accounts may hold managesGlobalRoles');
    }
    const provinceId = dto.provinceId ?? (await this.callerProvinceId(caller));
    const wardList = this.extractWardList(dto.wardId, dto.wardIds);
    const effectiveScope = validateRoleScopeInvariant(
      { roleCode: role.code, isSystem: role.isSystem },
      dto.scopeLevel,
      { wardId: dto.wardId, wardIds: dto.wardIds, clubId: dto.clubId },
    );
    const callerScope = await this.scope.resolve(caller);
    await this.assertCanAssignScope(callerScope, {
      scopeLevel: effectiveScope,
      provinceId,
      wardIds: wardList ?? [],
      clubId: dto.clubId ?? null,
    });

    if (dto.phone !== undefined && dto.phone !== '') {
      const normalizedPhone = normalizePhone(dto.phone);
      if (!isValidPhone(normalizedPhone)) {
        throw new BadRequestException('Invalid phone number format');
      }
    }
    const isActive = dto.status !== undefined ? dto.status === ActivityState.ACTIVE : true;
    if (dto.phone !== undefined && dto.phone !== '' && isActive) {
      await this.assertPhoneCap(normalizePhone(dto.phone));
    }

    if (provinceId !== null) {
      await this.assertProvinceExists(provinceId);
    }
    if (wardList !== undefined && wardList.length > 0) {
      await this.assertWardsInProvince(wardList, provinceId);
    }
    if (dto.clubId !== undefined && dto.clubId !== null) {
      await this.assertClubInProvince(dto.clubId, provinceId);
    }

    const linkedProfile =
      dto.profileId !== undefined
        ? await this.resolveVerifiedProfile(callerScope, dto.profileId, role.code, provinceId)
        : null;

    const fullName = (dto.fullName?.trim() || dto.email.split('@')[0] || dto.email).slice(0, 150);
    const normalizedPhone =
      dto.phone !== undefined && dto.phone !== '' ? normalizePhone(dto.phone) : null;
    const legacyEnumRole = this.toLegacyEnum(role.code);
    const passwordHash = await bcrypt.hash(dto.password, 10);

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        let personId: string;
        if (linkedProfile !== null) {
          personId = linkedProfile.personId;
          if (linkedProfile.personEmail === null || linkedProfile.personEmail === '') {
            const emailTaken = await tx.person.findUnique({
              where: { email: dto.email.toLowerCase() },
              select: { id: true },
            });
            if (emailTaken === null) {
              await tx.person.update({
                where: { id: personId },
                data: { email: dto.email.toLowerCase() },
              });
            }
          }
          if (fullName !== '' && dto.fullName !== undefined) {
            await tx.person.update({
              where: { id: personId },
              data: {
                fullName,
                ...(normalizedPhone !== null ? { phone: normalizedPhone } : {}),
              },
            });
          } else if (normalizedPhone !== null) {
            await tx.person.update({
              where: { id: personId },
              data: { phone: normalizedPhone },
            });
          }
        } else {
          const person = await this.createPersonTx(tx, {
            fullName,
            email: dto.email.toLowerCase(),
            phone: normalizedPhone,
          });
          personId = person.id;
        }

        const primaryWardId = wardList !== undefined ? (wardList[0] ?? null) : null;
        const user = await tx.user.create({
          data: {
            email: dto.email.toLowerCase(),
            passwordHash,
            role: legacyEnumRole,
            roleId: role.id,
            personId,
            scopeLevel: effectiveScope,
            provinceId,
            wardId: primaryWardId,
            clubId: dto.clubId ?? null,
            managesGlobalRoles: dto.managesGlobalRoles ?? false,
            isActive,
            // Admin-created accounts are verified by the admin (anti-enumeration
            // uniform flows do not apply to this backoffice surface).
            emailVerifiedAt: new Date(),
          },
          include: USER_DETAIL_INCLUDE,
        });

        if (linkedProfile !== null) {
          await this.bindProfileToUserTx(tx, linkedProfile, user.id, role.code);
        }
        if (wardList !== undefined && wardList.length > 0) {
          await this.syncMasterWardsTx(tx, user.personId, wardList, caller.id);
        }
        return tx.user.findUniqueOrThrow({
          where: { id: user.id },
          include: USER_DETAIL_INCLUDE,
        });
      });

      this.audit.record({
        userId: caller.id,
        event: 'user_created',
        success: true,
        detail: `user:${created.id} role:${role.code}`,
      });
      return serializeUser(created);
    } catch (error) {
      this.rethrowKnownPrismaError(error);
    }
  }

  async update(
    caller: AuthenticatedUser,
    userId: string,
    dto: UpdateUserDto,
  ): Promise<Record<string, unknown>> {
    this.assertHasUpdates(dto);
    await this.scope.assertCanAccessUser(caller, userId);

    const existing = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: USER_DETAIL_INCLUDE,
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }

    const requestedStatus =
      dto.status !== undefined ? dto.status === ActivityState.ACTIVE : dto.isActive;

    if (
      caller.id === userId &&
      (this.hasRoleInput(dto) ||
        requestedStatus === false ||
        dto.scopeLevel !== undefined ||
        dto.provinceId !== undefined ||
        dto.wardId !== undefined ||
        dto.wardIds !== undefined ||
        dto.clubId !== undefined ||
        dto.managesGlobalRoles !== undefined)
    ) {
      throw new BadRequestException(
        'Admins cannot change their own role, scope, global-role privilege, or deactivate themselves',
      );
    }

    if (existing.managesGlobalRoles && caller.managesGlobalRoles !== true) {
      throw new ForbiddenException('Forbidden');
    }

    if (
      dto.managesGlobalRoles !== undefined &&
      dto.managesGlobalRoles !== existing.managesGlobalRoles &&
      caller.managesGlobalRoles !== true
    ) {
      throw new ForbiddenException('Forbidden');
    }

    if (
      dto.newPassword !== undefined &&
      !validatePasswordPolicy(dto.newPassword, [existing.email, existing.email.split('@')[0] ?? ''])
    ) {
      throw new BadRequestException(
        'Password must be 8+ characters with letters and digits and must not contain the email',
      );
    }

    const existingRoleCode = existing.roleRef?.code ?? existing.role;
    if (existingRoleCode === 'ADMIN' && caller.role !== 'ADMIN') {
      throw new ForbiddenException('Forbidden');
    }

    const roleChanged = this.hasRoleInput(dto);
    const nextRole = roleChanged
      ? await this.resolveRole(dto)
      : existing.roleRef !== null
        ? {
            id: existing.roleRef.id,
            code: existing.roleRef.code,
            isSystem: existing.roleRef.isSystem,
          }
        : await this.resolveRole({ role: existing.role as Exclude<UserRole, 'DYNAMIC'> });

    if (nextRole.code === 'ADMIN' && caller.role !== 'ADMIN') {
      throw new ForbiddenException('Forbidden');
    }
    if (roleChanged) {
      await this.assertCallerCanGrantRole(caller, nextRole.id);
    }
    if (dto.managesGlobalRoles === true && nextRole.code !== 'ADMIN') {
      throw new BadRequestException('Only ADMIN accounts may hold managesGlobalRoles');
    }
    const nextManagesGlobalRoles =
      nextRole.code !== 'ADMIN' ? false : (dto.managesGlobalRoles ?? existing.managesGlobalRoles);

    const wardList = this.extractWardList(dto.wardId, dto.wardIds);
    const existingMasterWardIds = (existing.person?.masterProfile?.masterWards ?? []).map(
      (w) => w.wardId,
    );
    const targetAllowsWards =
      dto.scopeLevel === 'WARD' || (dto.scopeLevel === undefined && nextRole.code === 'MASTER');
    const targetAllowsClub =
      dto.scopeLevel === 'CLUB' ||
      dto.scopeLevel === 'ASSIGNED' ||
      (dto.scopeLevel === undefined && nextRole.code === 'INSTRUCTOR');
    const clearStaleUnitsOnTransition = roleChanged || dto.scopeLevel !== undefined;

    const nextProvinceId = dto.provinceId !== undefined ? dto.provinceId : existing.provinceId;
    const nextClubId =
      dto.clubId !== undefined
        ? dto.clubId
        : clearStaleUnitsOnTransition && !targetAllowsClub
          ? null
          : existing.clubId;
    const nextWardId =
      wardList !== undefined
        ? (wardList[0] ?? null)
        : clearStaleUnitsOnTransition && !targetAllowsWards
          ? null
          : existing.wardId;
    const nextWardIds =
      wardList !== undefined
        ? wardList
        : clearStaleUnitsOnTransition && !targetAllowsWards
          ? []
          : existingMasterWardIds.length > 0
            ? existingMasterWardIds
            : existing.wardId !== null
              ? [existing.wardId]
              : [];

    const effectiveScope = validateRoleScopeInvariant(
      { roleCode: nextRole.code, isSystem: nextRole.isSystem },
      dto.scopeLevel ?? (roleChanged ? undefined : (existing.scopeLevel ?? undefined)),
      {
        wardId: nextWardId,
        wardIds: nextWardIds,
        clubId: nextClubId,
      },
    );
    const callerScope = await this.scope.resolve(caller);
    await this.assertCanAssignScope(callerScope, {
      scopeLevel: effectiveScope,
      provinceId: nextProvinceId,
      wardIds: nextWardIds,
      clubId: nextClubId,
    });

    const nextActive = requestedStatus ?? existing.isActive;
    let normalizedFullName: string | undefined;
    if (dto.fullName !== undefined) {
      normalizedFullName = dto.fullName.trim().replace(/\s+/g, ' ');
      if (normalizedFullName.length < 2) {
        throw new BadRequestException('Full name must be at least 2 characters');
      }
    }
    let normalizedPhone: string | null | undefined;
    if (dto.phone !== undefined) {
      if (dto.phone === null || dto.phone === '') {
        normalizedPhone = null;
      } else {
        normalizedPhone = normalizePhone(dto.phone);
        if (!isValidPhone(normalizedPhone)) {
          throw new BadRequestException('Invalid phone number format');
        }
        if (normalizedPhone !== existing.person?.phone && nextActive) {
          await this.assertPhoneCap(normalizedPhone, existing.personId ?? undefined);
        }
      }
    } else if (!existing.isActive && nextActive && existing.person?.phone) {
      await this.assertPhoneCap(existing.person.phone, existing.personId ?? undefined);
    }

    if (dto.provinceId !== undefined && dto.provinceId !== existing.provinceId) {
      await this.assertProvinceExists(dto.provinceId);
    }
    if (wardList !== undefined && wardList.length > 0) {
      await this.assertWardsInProvince(wardList, nextProvinceId);
    }
    if (dto.clubId !== undefined && dto.clubId !== null && dto.clubId !== existing.clubId) {
      await this.assertClubInProvince(dto.clubId, nextProvinceId);
    }

    const linkedProfile =
      dto.profileId !== undefined
        ? await this.resolveVerifiedProfile(
            callerScope,
            dto.profileId,
            nextRole.code,
            nextProvinceId,
            existing.id,
          )
        : null;

    const existingEffectiveScope =
      existing.scopeLevel ?? SYSTEM_ROLE_SCOPE[existingRoleCode] ?? 'SELF';
    const scopeChanged =
      effectiveScope !== existingEffectiveScope ||
      nextProvinceId !== existing.provinceId ||
      nextWardId !== existing.wardId ||
      (wardList !== undefined &&
        JSON.stringify(wardList) !== JSON.stringify(existingMasterWardIds)) ||
      nextClubId !== existing.clubId;
    const roleLinkChanged =
      roleChanged && nextRole.id !== (existing.roleRef?.id ?? existing.roleId);
    const roleTrustChanged = roleChanged && nextRole.code !== existingRoleCode;
    const globalFlagChanged = nextManagesGlobalRoles !== existing.managesGlobalRoles;
    const trustChanged =
      roleTrustChanged ||
      scopeChanged ||
      globalFlagChanged ||
      nextActive === false ||
      dto.newPassword !== undefined;

    const passwordHash =
      dto.newPassword !== undefined ? await bcrypt.hash(dto.newPassword, 10) : undefined;

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        let nextPersonId = existing.personId;
        if (linkedProfile !== null) {
          nextPersonId = linkedProfile.personId;
        } else if (
          existing.personId === null &&
          (normalizedFullName !== undefined || normalizedPhone !== undefined)
        ) {
          const created = await this.createPersonTx(tx, {
            fullName: (normalizedFullName || existing.email.split('@')[0] || existing.email).slice(
              0,
              150,
            ),
            email: existing.email.toLowerCase(),
            phone: normalizedPhone ?? null,
          });
          nextPersonId = created.id;
        } else if (
          existing.personId !== null &&
          (normalizedFullName !== undefined || normalizedPhone !== undefined)
        ) {
          await tx.person.update({
            where: { id: existing.personId },
            data: {
              ...(normalizedFullName === undefined ? {} : { fullName: normalizedFullName }),
              ...(normalizedPhone === undefined ? {} : { phone: normalizedPhone }),
            },
          });
        }

        await tx.user.update({
          where: { id: userId },
          data: {
            ...(roleLinkChanged
              ? { roleId: nextRole.id, role: this.toLegacyEnum(nextRole.code) }
              : {}),
            ...(nextPersonId !== existing.personId ? { personId: nextPersonId } : {}),
            scopeLevel: effectiveScope,
            provinceId: nextProvinceId,
            wardId: nextWardId,
            clubId: nextClubId,
            isActive: nextActive,
            ...(globalFlagChanged || dto.managesGlobalRoles !== undefined
              ? { managesGlobalRoles: nextManagesGlobalRoles }
              : {}),
            ...(passwordHash === undefined ? {} : { passwordHash }),
            ...(trustChanged ? { pwdVersion: { increment: 1 } } : {}),
          },
        });

        if (linkedProfile !== null) {
          await this.bindProfileToUserTx(tx, linkedProfile, userId, nextRole.code);
        }
        if (wardList !== undefined) {
          await this.syncMasterWardsTx(tx, nextPersonId, wardList, caller.id);
        }
        if (trustChanged) {
          await tx.session.updateMany({
            where: { userId, revoked: false },
            data: { revoked: true },
          });
          await tx.refreshToken.updateMany({
            where: { userId, revoked: false },
            data: { revoked: true },
          });
        }
        return tx.user.findUniqueOrThrow({
          where: { id: userId },
          include: USER_DETAIL_INCLUDE,
        });
      });

      this.audit.record({
        userId: caller.id,
        event: 'user_updated',
        success: true,
        detail: `user:${userId} role:${nextRole.code} active:${updated.isActive} password:${dto.newPassword !== undefined}`,
      });
      return serializeUser(updated);
    } catch (error) {
      this.rethrowKnownPrismaError(error);
    }
  }

  async deactivate(caller: AuthenticatedUser, userId: string): Promise<Record<string, unknown>> {
    if (caller.id === userId) {
      throw new BadRequestException('Admins cannot deactivate their own account here');
    }
    await this.scope.assertCanAccessUser(caller, userId);
    const existing = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: { roleRef: { select: { code: true } } },
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    if (existing.managesGlobalRoles && caller.managesGlobalRoles !== true) {
      throw new ForbiddenException('Forbidden');
    }
    if ((existing.roleRef?.code ?? existing.role) === 'ADMIN' && caller.role !== 'ADMIN') {
      throw new ForbiddenException('Forbidden');
    }
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { deletedAt: new Date(), isActive: false, pwdVersion: { increment: 1 } },
      }),
      this.prisma.session.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
    ]);
    this.audit.record({
      userId: caller.id,
      event: 'user_deactivated',
      success: true,
      detail: `user:${userId}`,
    });
    return { id: userId, deactivated: true };
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────

  private buildListWhere(
    scopeWhere: Prisma.UserWhereInput,
    query: ListUsersQueryDto,
  ): Prisma.UserWhereInput {
    const filters: Prisma.UserWhereInput[] = [{ deletedAt: null }, scopeWhere];
    if (query.status !== undefined) {
      filters.push({ isActive: query.status === ActivityState.ACTIVE });
    }
    if (query.scopeLevel !== undefined) {
      filters.push({ scopeLevel: query.scopeLevel });
    }
    if (query.provinceId !== undefined) {
      filters.push({ provinceId: query.provinceId });
    }
    if (query.wardId !== undefined) {
      filters.push({
        OR: [
          { wardId: query.wardId },
          { person: { masterProfile: { masterWards: { some: { wardId: query.wardId } } } } },
        ],
      });
    }
    if (query.clubId !== undefined) {
      filters.push({ clubId: query.clubId });
    }
    if (query.role !== undefined && query.role !== '') {
      const code = query.role;
      if (LEGACY_ENUM_SET.has(code)) {
        filters.push({
          OR: [{ roleRef: { code } }, { roleId: null, role: code as UserRole }],
        });
      } else {
        filters.push({ roleRef: { code } });
      }
    }
    if (query.search !== undefined && query.search !== '') {
      filters.push({
        OR: [
          { email: { contains: query.search, mode: 'insensitive' } },
          { person: { fullName: { contains: query.search, mode: 'insensitive' } } },
          { person: { phone: { contains: query.search, mode: 'insensitive' } } },
        ],
      });
    }
    return { AND: filters };
  }

  private assertHasUpdates(dto: UpdateUserDto): void {
    const hasAny =
      this.hasRoleInput(dto) ||
      dto.isActive !== undefined ||
      dto.status !== undefined ||
      dto.newPassword !== undefined ||
      dto.fullName !== undefined ||
      dto.phone !== undefined ||
      dto.scopeLevel !== undefined ||
      dto.provinceId !== undefined ||
      dto.wardId !== undefined ||
      dto.wardIds !== undefined ||
      dto.clubId !== undefined ||
      dto.profileId !== undefined ||
      dto.managesGlobalRoles !== undefined;
    if (!hasAny) {
      throw new BadRequestException('Nothing to update');
    }
  }

  private hasRoleInput(dto: { role?: unknown; roleId?: unknown; roleCode?: unknown }): boolean {
    return dto.role !== undefined || dto.roleId !== undefined || dto.roleCode !== undefined;
  }

  private async resolveRole(dto: {
    role?: unknown;
    roleId?: string;
    roleCode?: string;
  }): Promise<{ id: string; code: string; isSystem: boolean }> {
    const provided = [dto.role, dto.roleId, dto.roleCode].filter((v) => v !== undefined);
    if (provided.length === 0) {
      throw new BadRequestException('One of role, roleId, or roleCode is required');
    }
    if (provided.length > 1) {
      throw new BadRequestException('Specify only one of role, roleId, or roleCode');
    }
    if (dto.roleId !== undefined) {
      const role = await this.prisma.role.findUnique({
        where: { id: dto.roleId },
        select: { id: true, code: true, isSystem: true },
      });
      if (role === null) {
        throw new NotFoundException('Role not found');
      }
      return role;
    }
    const code = (dto.roleCode ?? (dto.role as string)).trim().toUpperCase();
    const role = await this.prisma.role.findUnique({
      where: { code },
      select: { id: true, code: true, isSystem: true },
    });
    if (role === null) {
      throw new BadRequestException(`Unknown role code: ${code}`);
    }
    return role;
  }

  private toLegacyEnum(roleCode: string): UserRole {
    return LEGACY_ENUM_SET.has(roleCode) ? (roleCode as UserRole) : UserRole.DYNAMIC;
  }

  private extractWardList(wardId?: string | null, wardIds?: string[]): string[] | undefined {
    if (wardId !== undefined && wardIds !== undefined) {
      throw new BadRequestException('Specify either wardId or wardIds, not both');
    }
    if (wardIds !== undefined) {
      return [...new Set(wardIds)];
    }
    if (wardId !== undefined) {
      return wardId === null ? [] : [wardId];
    }
    return undefined;
  }

  private async callerProvinceId(caller: AuthenticatedUser): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: caller.id },
      select: { provinceId: true },
    });
    return user?.provinceId ?? null;
  }

  private async assertProvinceExists(provinceId: string): Promise<void> {
    const province = await this.prisma.province.findUnique({
      where: { id: provinceId },
      select: { id: true },
    });
    if (province === null) {
      throw new NotFoundException('Province not found');
    }
  }

  private async assertWardsInProvince(wardIds: string[], provinceId: string | null): Promise<void> {
    const unique = [...new Set(wardIds)];
    const wards = await this.prisma.ward.findMany({
      where: { id: { in: unique } },
      select: { id: true, provinceId: true },
    });
    if (wards.length !== unique.length) {
      throw new NotFoundException('Ward not found');
    }
    if (provinceId !== null && wards.some((w) => w.provinceId !== provinceId)) {
      throw new BadRequestException('Assigned ward does not belong to the user province');
    }
  }

  private async assertClubInProvince(clubId: string, provinceId: string | null): Promise<void> {
    const club = await this.prisma.club.findUnique({
      where: { id: clubId },
      select: { id: true, ward: { select: { provinceId: true } } },
    });
    if (club === null) {
      throw new NotFoundException('Club not found');
    }
    if (provinceId !== null && club.ward.provinceId !== provinceId) {
      throw new BadRequestException('Assigned club does not belong to the user province');
    }
  }

  private async assertCallerCanGrantRole(
    caller: AuthenticatedUser,
    targetRoleId: string,
  ): Promise<void> {
    if (caller.role === 'ADMIN' || caller.managesGlobalRoles === true) {
      return;
    }
    const permRepo = (
      this.prisma as unknown as {
        rolePermission?: {
          findMany: (args: {
            where: { roleId: string };
            select: { moduleCode: true; action: true };
          }) => Promise<Array<{ moduleCode: string; action: string }>>;
        };
      }
    ).rolePermission;
    if (permRepo === undefined || caller.roleId === undefined || caller.roleId === null) {
      return;
    }
    const [callerPerms, targetPerms] = await Promise.all([
      permRepo.findMany({
        where: { roleId: caller.roleId },
        select: { moduleCode: true, action: true },
      }),
      permRepo.findMany({
        where: { roleId: targetRoleId },
        select: { moduleCode: true, action: true },
      }),
    ]);
    const held = new Set(callerPerms.map((p) => `${p.moduleCode}:${p.action}`));
    if (targetPerms.some((p) => !held.has(`${p.moduleCode}:${p.action}`))) {
      throw new ForbiddenException('Cannot assign a role holding permissions you do not hold');
    }
  }

  private async assertCanAssignScope(
    callerScope: Awaited<ReturnType<ScopeService['resolve']>>,
    target: {
      scopeLevel: string;
      provinceId: string | null;
      wardIds: string[];
      clubId: string | null;
    },
  ): Promise<void> {
    if (callerScope.level === 'PROVINCE') {
      if (callerScope.provinceId !== null && target.provinceId !== callerScope.provinceId) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (callerScope.level === 'WARD') {
      if (target.scopeLevel === 'PROVINCE') {
        throw new ForbiddenException('Forbidden');
      }
      if (callerScope.provinceId !== null && target.provinceId !== callerScope.provinceId) {
        throw new NotFoundException('Not found');
      }
      if (target.wardIds.some((id) => !callerScope.wardIds.includes(id))) {
        throw new NotFoundException('Not found');
      }
      if (target.clubId !== null) {
        const club = await this.prisma.club.findUnique({
          where: { id: target.clubId },
          select: { wardId: true },
        });
        if (club === null || !callerScope.wardIds.includes(club.wardId)) {
          throw new NotFoundException('Not found');
        }
      }
      return;
    }
    if (callerScope.level === 'CLUB') {
      if (target.scopeLevel === 'PROVINCE' || target.scopeLevel === 'WARD') {
        throw new ForbiddenException('Forbidden');
      }
      if (callerScope.provinceId !== null && target.provinceId !== callerScope.provinceId) {
        throw new NotFoundException('Not found');
      }
      if (target.clubId !== null && target.clubId !== callerScope.clubId) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    throw new ForbiddenException('Forbidden');
  }

  private async resolveVerifiedProfile(
    callerScope: Awaited<ReturnType<ScopeService['resolve']>>,
    profileId: string,
    roleCode: string,
    provinceId: string | null,
    targetUserId?: string,
  ): Promise<{
    kind: 'STUDENT' | 'MASTER' | 'INSTRUCTOR';
    id: string;
    personId: string;
    personEmail: string | null;
  }> {
    if (roleCode === 'STUDENT') {
      const student = await this.prisma.studentProfile.findFirst({
        where: { id: profileId, deletedAt: null },
        select: {
          id: true,
          userId: true,
          personId: true,
          provinceId: true,
          clubId: true,
          club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
        },
      });
      if (student === null) {
        throw new NotFoundException('Student profile not found');
      }
      if (
        callerScope.provinceId !== null &&
        ((student.provinceId !== undefined &&
          student.provinceId !== null &&
          student.provinceId !== callerScope.provinceId) ||
          (student.club !== undefined &&
            student.club !== null &&
            student.club.ward.provinceId !== callerScope.provinceId))
      ) {
        throw new NotFoundException('Not found');
      }
      if (
        callerScope.level === 'WARD' &&
        student.club !== undefined &&
        (student.club === null || !callerScope.wardIds.includes(student.club.wardId))
      ) {
        throw new NotFoundException('Not found');
      }
      if (
        callerScope.level === 'CLUB' &&
        student.clubId !== undefined &&
        student.clubId !== callerScope.clubId
      ) {
        throw new NotFoundException('Not found');
      }
      if (
        provinceId !== null &&
        student.provinceId !== undefined &&
        student.provinceId !== null &&
        student.provinceId !== provinceId
      ) {
        throw new BadRequestException('Student profile belongs to a different province');
      }
      if (student.userId !== null && student.userId !== targetUserId) {
        throw new ConflictException('Student profile is already linked to another account');
      }
      const personId =
        student.personId ?? (await this.createProfilePerson('student_profiles', student.id));
      const person = await this.prisma.person.findUniqueOrThrow({
        where: { id: personId },
        select: { email: true, userAccount: { select: { id: true } } },
      });
      if (person.userAccount !== null && person.userAccount.id !== targetUserId) {
        throw new ConflictException('Identity is already linked to another account');
      }
      return { kind: 'STUDENT', id: student.id, personId, personEmail: person.email };
    }
    if (roleCode === 'MASTER') {
      const master = await this.prisma.master.findUnique({
        where: { id: profileId },
        select: {
          id: true,
          status: true,
          personId: true,
          provinceId: true,
          masterWards: { select: { wardId: true } },
        },
      });
      if (master === null) {
        throw new NotFoundException('Master profile not found');
      }
      if (callerScope.provinceId !== null && master.provinceId !== callerScope.provinceId) {
        throw new NotFoundException('Not found');
      }
      if (
        callerScope.level === 'WARD' &&
        !(master.masterWards ?? []).some((w) => callerScope.wardIds.includes(w.wardId))
      ) {
        throw new NotFoundException('Not found');
      }
      if (master.status !== ActivityState.ACTIVE) {
        throw new BadRequestException('Master profile is not active');
      }
      if (provinceId !== null && master.provinceId !== provinceId) {
        throw new BadRequestException('Master profile belongs to a different province');
      }
      const person = await this.prisma.person.findUniqueOrThrow({
        where: { id: master.personId },
        select: { email: true, userAccount: { select: { id: true } } },
      });
      if (person.userAccount !== null && person.userAccount.id !== targetUserId) {
        throw new ConflictException('Master profile is already linked to another account');
      }
      return {
        kind: 'MASTER',
        id: master.id,
        personId: master.personId,
        personEmail: person.email,
      };
    }
    if (roleCode === 'INSTRUCTOR') {
      const instructor = await this.prisma.instructor.findUnique({
        where: { id: profileId },
        select: {
          id: true,
          status: true,
          personId: true,
          clubId: true,
          club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
        },
      });
      if (instructor === null) {
        throw new NotFoundException('Instructor profile not found');
      }
      if (
        callerScope.provinceId !== null &&
        instructor.club.ward.provinceId !== callerScope.provinceId
      ) {
        throw new NotFoundException('Not found');
      }
      if (callerScope.level === 'WARD' && !callerScope.wardIds.includes(instructor.club.wardId)) {
        throw new NotFoundException('Not found');
      }
      if (callerScope.level === 'CLUB' && instructor.clubId !== callerScope.clubId) {
        throw new NotFoundException('Not found');
      }
      if (instructor.status !== ActivityState.ACTIVE) {
        throw new BadRequestException('Instructor profile is not active');
      }
      if (provinceId !== null && instructor.club.ward.provinceId !== provinceId) {
        throw new BadRequestException('Instructor profile belongs to a different province');
      }
      const person = await this.prisma.person.findUniqueOrThrow({
        where: { id: instructor.personId },
        select: { email: true, userAccount: { select: { id: true } } },
      });
      if (person.userAccount !== null && person.userAccount.id !== targetUserId) {
        throw new ConflictException('Instructor profile is already linked to another account');
      }
      return {
        kind: 'INSTRUCTOR',
        id: instructor.id,
        personId: instructor.personId,
        personEmail: person.email,
      };
    }
    throw new BadRequestException(`Role ${roleCode} does not accept profileId linking`);
  }

  private async createProfilePerson(table: 'student_profiles', profileId: string): Promise<string> {
    const student = await this.prisma.studentProfile.findUniqueOrThrow({
      where: { id: profileId },
      select: { fullName: true, phone: true, address: true },
    });
    const person = await this.prisma.person.create({
      data: {
        fullName: student.fullName,
        phone: student.phone,
        address: student.address,
      },
      select: { id: true },
    });
    await this.prisma.studentProfile.update({
      where: { id: profileId },
      data: { personId: person.id },
    });
    void table;
    return person.id;
  }

  private async bindProfileToUserTx(
    tx: Prisma.TransactionClient,
    profile: { kind: 'STUDENT' | 'MASTER' | 'INSTRUCTOR'; id: string; personId: string },
    userId: string,
    roleCode: string,
  ): Promise<void> {
    void roleCode;
    if (profile.kind === 'STUDENT') {
      await tx.studentProfile.update({
        where: { id: profile.id },
        data: { userId, personId: profile.personId },
      });
    }
  }

  private async syncMasterWardsTx(
    tx: Prisma.TransactionClient,
    personId: string | null,
    wardIds: string[],
    assignedBy: string,
  ): Promise<void> {
    if (personId === null) {
      if (wardIds.length > 1) {
        throw new BadRequestException('Multiple wards require a linked Master profile');
      }
      return;
    }
    const master = await tx.master.findUnique({
      where: { personId },
      select: { id: true },
    });
    if (master === null) {
      if (wardIds.length > 1) {
        throw new BadRequestException('Multiple wards require a linked Master profile');
      }
      return;
    }
    await tx.masterWard.deleteMany({ where: { masterId: master.id } });
    if (wardIds.length > 0) {
      await tx.masterWard.createMany({
        data: wardIds.map((wardId) => ({ masterId: master.id, wardId, assignedBy })),
      });
    }
  }

  private async createPersonTx(
    tx: Prisma.TransactionClient,
    data: { fullName: string; email: string; phone: string | null },
  ): Promise<{ id: string }> {
    const emailTaken = await tx.person.findUnique({
      where: { email: data.email },
      select: { id: true },
    });
    return tx.person.create({
      data: { ...data, email: emailTaken === null ? data.email : null },
      select: { id: true },
    });
  }

  private async assertPhoneCap(phone: string, excludePersonId?: string): Promise<void> {
    const count = await this.prisma.user.count({
      where: {
        deletedAt: null,
        isActive: true,
        person: {
          phone,
          ...(excludePersonId === undefined ? {} : { id: { not: excludePersonId } }),
        },
      },
    });
    if (count >= this.env.authMaxAccountsPerPhone) {
      throw new BadRequestException('Phone number is linked to too many accounts');
    }
  }

  private rethrowKnownPrismaError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        const target = String(error.meta?.target ?? '');
        if (target.includes('ward_id')) {
          throw new ConflictException('Ward is already assigned to another master');
        }
        if (target.includes('email')) {
          throw new ConflictException('Email already exists');
        }
        throw new ConflictException('Unique constraint violated');
      }
      if (error.code === 'P2003') {
        throw new ConflictException('Referenced record is in use');
      }
    }
    if (
      error instanceof Prisma.PrismaClientUnknownRequestError &&
      (error.message.includes('23001') || error.message.includes('23503'))
    ) {
      throw new ConflictException('Referenced record is in use');
    }
    throw error;
  }
}
