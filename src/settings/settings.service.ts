import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { containsSecretValue, isSecretKeyName } from '../auth/audit/audit-sanitizer';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateSystemSettingDto,
  ListSettingsQueryDto,
  UpdateSystemSettingDto,
} from './dto/settings.dto';

/**
 * Per-province system settings (`UC-36.01`..`UC-36.08`, `API-128`..`API-132`).
 * Strictly ADMIN-only, scoped to the caller's province, and blocks storing any
 * secrets, passwords, API keys, or tokens.
 */
@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListSettingsQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const provinceId = await this.resolveProvinceId(caller);
    const filters: Prisma.SystemSettingWhereInput[] = [{ provinceId }];
    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    const search = query.search?.trim();
    if (search !== undefined && search.length > 0) {
      filters.push({
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
        ],
      });
    }
    const where: Prisma.SystemSettingWhereInput =
      filters.length === 1 ? filters[0]! : { AND: filters };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.systemSetting.findMany({
        where,
        orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.systemSetting.count({ where }),
    ]);

    return {
      items: rows.map((row) => this.serialize(row)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getById(caller: AuthenticatedUser, id: string): Promise<Record<string, unknown>> {
    const provinceId = await this.resolveProvinceId(caller);
    const row = await this.prisma.systemSetting.findFirst({
      where: { id, provinceId },
    });
    if (row === null) {
      throw new NotFoundException('Not found');
    }
    return this.serialize(row);
  }

  async create(
    caller: AuthenticatedUser,
    dto: CreateSystemSettingDto,
  ): Promise<Record<string, unknown>> {
    const provinceId = await this.resolveProvinceId(caller);
    const name = dto.name.trim();
    this.assertSafeSetting(name, dto.value);

    const jsonValue: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput =
      dto.value === null ? Prisma.JsonNull : (dto.value as Prisma.InputJsonValue);

    try {
      const created = await this.prisma.systemSetting.create({
        data: {
          provinceId,
          name,
          value: jsonValue,
          description: dto.description?.trim() || null,
          status: dto.status ?? 'ACTIVE',
          updatedBy: caller.id,
        },
      });
      this.audit.record({
        userId: caller.id,
        event: 'system_setting_created',
        success: true,
        detail: `setting:${created.name}`,
        provinceId,
        entityType: 'system_settings',
        entityId: created.id,
        afterData: {
          id: created.id,
          name: created.name,
          value: created.value,
          status: created.status,
          description: created.description,
        },
      });
      return this.serialize(created);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(`Setting "${name}" already exists for this province`);
      }
      throw error;
    }
  }

  async update(
    caller: AuthenticatedUser,
    id: string,
    dto: UpdateSystemSettingDto,
  ): Promise<Record<string, unknown>> {
    const provinceId = await this.resolveProvinceId(caller);
    const existing = await this.prisma.systemSetting.findFirst({
      where: { id, provinceId },
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }

    if (dto.value !== undefined) {
      this.assertSafeSetting(existing.name, dto.value);
    }

    const updated = await this.prisma.systemSetting.update({
      where: { id: existing.id },
      data: {
        ...(dto.value !== undefined
          ? {
              value: dto.value === null ? Prisma.JsonNull : (dto.value as Prisma.InputJsonValue),
            }
          : {}),
        ...(dto.description !== undefined
          ? { description: dto.description === null ? null : dto.description.trim() || null }
          : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        updatedBy: caller.id,
      },
    });

    this.audit.record({
      userId: caller.id,
      event: 'system_setting_updated',
      success: true,
      detail: `setting:${updated.name}`,
      provinceId,
      entityType: 'system_settings',
      entityId: updated.id,
      beforeData: {
        id: existing.id,
        name: existing.name,
        value: existing.value,
        status: existing.status,
        description: existing.description,
      },
      afterData: {
        id: updated.id,
        name: updated.name,
        value: updated.value,
        status: updated.status,
        description: updated.description,
      },
    });
    return this.serialize(updated);
  }

  async remove(caller: AuthenticatedUser, id: string): Promise<{ deleted: boolean; id: string }> {
    const provinceId = await this.resolveProvinceId(caller);
    const existing = await this.prisma.systemSetting.findFirst({
      where: { id, provinceId },
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }

    await this.prisma.systemSetting.delete({ where: { id: existing.id } });
    this.audit.record({
      userId: caller.id,
      event: 'system_setting_deleted',
      success: true,
      detail: `setting:${existing.name}`,
      provinceId,
      entityType: 'system_settings',
      entityId: existing.id,
      beforeData: {
        id: existing.id,
        name: existing.name,
        value: existing.value,
        status: existing.status,
      },
    });
    return { deleted: true, id: existing.id };
  }

  private async resolveProvinceId(caller: AuthenticatedUser): Promise<string> {
    const callerScope = await this.scope.resolve(caller);
    if (callerScope.level !== 'PROVINCE') {
      throw new ForbiddenException('Only province-scoped admins may manage system settings');
    }
    if (callerScope.provinceId !== null) {
      return callerScope.provinceId;
    }
    const defaultProvince = await this.prisma.province.findFirst({
      where: { status: 'ACTIVE' },
      orderBy: [{ code: 'asc' }, { createdAt: 'asc' }],
      select: { id: true },
    });
    if (defaultProvince === null) {
      throw new BadRequestException('No active province available for system settings');
    }
    return defaultProvince.id;
  }

  private assertSafeSetting(name: string, value: unknown): void {
    if (isSecretKeyName(name) || containsSecretValue(value)) {
      throw new BadRequestException(
        'System settings cannot store secret keys, passwords, credentials, or tokens',
      );
    }
    let serialized: string;
    try {
      serialized = JSON.stringify(value) ?? '';
    } catch {
      throw new BadRequestException('Setting value must be valid JSON');
    }
    if (Buffer.byteLength(serialized, 'utf8') > 8_192) {
      throw new BadRequestException('Setting value must not exceed 8192 bytes');
    }
    if (this.exceedsJsonDepth(value, 0)) {
      throw new BadRequestException('Setting value nesting depth exceeds maximum allowed (8)');
    }
    if (name === 'tuition_exempt_min_level') {
      if (
        value !== null &&
        (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100)
      ) {
        throw new BadRequestException(
          'tuition_exempt_min_level must be null or an integer between 1 and 100',
        );
      }
    }
  }

  private exceedsJsonDepth(value: unknown, depth: number): boolean {
    if (depth > 8) {
      return true;
    }
    if (Array.isArray(value)) {
      return value.some((item) => this.exceedsJsonDepth(item, depth + 1));
    }
    if (value !== null && typeof value === 'object') {
      return Object.values(value).some((entry) => this.exceedsJsonDepth(entry, depth + 1));
    }
    return false;
  }

  private serialize(row: {
    id: string;
    provinceId: string;
    name: string;
    value: Prisma.JsonValue;
    description: string | null;
    status: string;
    updatedBy: string | null;
    updatedAt: Date;
    createdAt: Date;
  }): Record<string, unknown> {
    return {
      id: row.id,
      provinceId: row.provinceId,
      name: row.name,
      value: row.value,
      description: row.description,
      status: row.status,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
      createdAt: row.createdAt,
    };
  }
}
