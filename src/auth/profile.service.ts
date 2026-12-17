import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EnvService } from '../config/env.service';
import { AuditService } from './audit/audit.service';
import { isValidPhone, normalizePhone } from './domain/identifier';
import type { UpdateProfileDto } from './dto/auth.dto';

/**
 * Account identity surface (V20-02): the enriched who-am-I payload and the
 * UC-06.01 profile self-service. Identity lives on the linked `people` row;
 * the scope fields and the effective permission matrix come from the user row
 * and role_permissions.
 */
@Injectable()
export class ProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly env: EnvService,
    private readonly audit: AuditService,
  ) {}

  /** GET /auth/me — role code, scope anchor, ward assignments and permission matrix. */
  async getMe(userId: string): Promise<Record<string, unknown>> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        person: { include: { masterProfile: { include: { masterWards: true } } } },
        roleRef: true,
      },
    });
    if (user === null) {
      // The JWT guard guarantees a live account; this defensive branch keeps the
      // response shape honest if the row vanishes mid-session.
      throw new UnauthorizedException('Unauthorized');
    }
    const roleCode = user.roleRef?.code ?? user.role;
    const roleId =
      user.roleRef?.id ??
      (await this.prisma.role.findUnique({ where: { code: roleCode } }))?.id ??
      null;
    const masterWards = user.person?.masterProfile?.masterWards;
    const wardIds =
      masterWards !== undefined && masterWards.length > 0
        ? masterWards.map((assignment) => assignment.wardId)
        : user.wardId !== null
          ? [user.wardId]
          : [];
    return {
      id: user.id,
      email: user.email,
      role: roleCode,
      emailVerified: user.emailVerifiedAt !== null,
      createdAt: user.createdAt,
      fullName: user.person?.fullName ?? null,
      phone: user.person?.phone ?? null,
      scopeLevel: user.scopeLevel,
      provinceId: user.provinceId,
      wardIds,
      clubId: user.clubId,
      managesGlobalRoles: user.managesGlobalRoles,
      permissions: roleId !== null ? await this.matrixFor(roleId) : {},
    };
  }

  /**
   * PATCH /auth/profile (UC-06.01): full name (trimmed, min 2 after trim) and
   * phone (normalized +84/84 → 0, format-validated, R8-capped) on the caller's
   * identity row.
   */
  async updateProfile(
    userId: string,
    dto: UpdateProfileDto,
    ip?: string,
  ): Promise<{ fullName: string | null; phone: string | null }> {
    if (dto.fullName === undefined && dto.phone === undefined) {
      throw new BadRequestException('Nothing to update');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { person: true },
    });
    if (user === null) {
      throw new UnauthorizedException('Unauthorized');
    }

    let fullName: string | undefined;
    if (dto.fullName !== undefined) {
      fullName = dto.fullName.trim().replace(/\s+/g, ' ');
      if (fullName.length < 2) {
        throw new BadRequestException('Full name must be at least 2 characters');
      }
    }
    let phone: string | null | undefined;
    if (dto.phone !== undefined) {
      const normalized = normalizePhone(dto.phone);
      if (!isValidPhone(normalized)) {
        throw new BadRequestException('Invalid phone number format');
      }
      if (normalized !== user.person?.phone) {
        await this.assertPhoneCap(normalized, user.personId ?? undefined);
      }
      phone = normalized;
    }

    if (user.personId === null) {
      // Defensive: every migrated/registered account has an identity row; a
      // missing one is repaired here rather than leaving the profile unusable.
      const personData = {
        fullName: fullName ?? user.email.split('@')[0] ?? user.email,
        email: user.email.toLowerCase(),
        phone: phone ?? null,
      };
      let created: { id: string; fullName: string; phone: string | null };
      try {
        created = await this.prisma.person.create({
          data: personData,
          select: { id: true, fullName: true, phone: true },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          created = await this.prisma.person.create({
            data: { ...personData, email: null },
            select: { id: true, fullName: true, phone: true },
          });
        } else {
          throw error;
        }
      }
      await this.prisma.user.update({
        where: { id: userId },
        data: { personId: created.id },
      });
      this.audit.record({ userId, event: 'profile_updated', success: true, ip });
      return { fullName: created.fullName, phone: created.phone };
    }

    const updated = await this.prisma.person.update({
      where: { id: user.personId },
      data: {
        ...(fullName === undefined ? {} : { fullName }),
        ...(phone === undefined ? {} : { phone }),
      },
      select: { fullName: true, phone: true },
    });
    this.audit.record({ userId, event: 'profile_updated', success: true, ip });
    return { fullName: updated.fullName, phone: updated.phone };
  }

  /** R8: refuses a phone that would exceed the active-account cap. */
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

  private async matrixFor(roleId: string): Promise<Record<string, string>> {
    const cells = await this.prisma.rolePermission.findMany({ where: { roleId } });
    const byModule = new Map<string, string[]>();
    for (const cell of cells) {
      const actions = byModule.get(cell.moduleCode) ?? [];
      actions.push(cell.action);
      byModule.set(cell.moduleCode, actions);
    }
    const order = ['V', 'C', 'E', 'D', 'A', 'P'];
    const matrix: Record<string, string> = {};
    for (const [moduleCode, actions] of byModule) {
      matrix[moduleCode] = [...actions]
        .sort((a, b) => order.indexOf(a) - order.indexOf(b))
        .join('');
    }
    return matrix;
  }
}
