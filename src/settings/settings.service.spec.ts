import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { CallerScope, ScopeService } from '../auth/scope/scope.service';
import type { PrismaService } from '../prisma/prisma.service';
import { SettingsModule } from './settings.module';
import { SettingsService } from './settings.service';

function makePrismaMock() {
  return {
    systemSetting: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    province: {
      findFirst: jest.fn().mockResolvedValue({ id: 'prov-hcm' }),
    },
    $transaction: jest.fn(async (arg: unknown) => Promise.all(arg as Promise<unknown>[])),
  };
}

const admin: AuthenticatedUser = { id: 'a-1', role: 'ADMIN', sessionId: 's', jti: 'j' };
const master: AuthenticatedUser = { id: 'm-1', role: 'MASTER', sessionId: 's', jti: 'j' };

const settingRow = {
  id: 'set-1',
  provinceId: 'prov-1',
  name: 'tuition_exempt_min_level',
  value: 10,
  description: 'Minimum rank level exempt from tuition',
  status: 'ACTIVE',
  updatedBy: 'a-1',
  updatedAt: new Date('2026-12-18T00:00:00Z'),
  createdAt: new Date('2026-12-18T00:00:00Z'),
};

describe('SettingsService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let audit: { record: jest.Mock };
  let scope: { resolve: jest.Mock };
  let service: SettingsService;

  beforeEach(() => {
    prisma = makePrismaMock();
    audit = { record: jest.fn() };
    scope = {
      resolve: jest.fn(async (caller: AuthenticatedUser): Promise<CallerScope> => {
        if (caller.role === 'ADMIN') {
          return { level: 'PROVINCE', provinceId: 'prov-1' };
        }
        return { level: 'WARD', provinceId: 'prov-1', wardIds: ['ward-1'] };
      }),
    };
    service = new SettingsService(
      prisma as unknown as PrismaService,
      scope as unknown as ScopeService,
      audit as unknown as AuditService,
    );
  });

  it('lists and filters settings strictly within the caller province', async () => {
    prisma.systemSetting.findMany.mockResolvedValue([settingRow]);
    prisma.systemSetting.count.mockResolvedValue(1);
    const res = await service.list(admin, {
      page: 1,
      limit: 20,
      search: 'tuition',
      status: 'ACTIVE',
    });
    expect(res.total).toBe(1);
    expect(prisma.systemSetting.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ AND: expect.arrayContaining([{ provinceId: 'prov-1' }]) }),
      }),
    );
  });

  it('blocks non-PROVINCE scope callers with 403', async () => {
    await expect(service.list(master, { page: 1, limit: 20 })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('blocks secret key names and secret-like values with 400', async () => {
    await expect(
      service.create(admin, { name: 'jwt_secret', value: 'abc' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(admin, { name: 'safe_key', value: { api_key: '12345' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(admin, { name: 'safe_key', value: 'Bearer eyJhbGciOiJIUzI1NiJ9.abcdef' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(admin, { name: 'oversized', value: 'x'.repeat(8_200) }),
    ).rejects.toBeInstanceOf(BadRequestException);
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 9; i += 1) {
      deep = { nested: deep };
    }
    await expect(service.create(admin, { name: 'too_deep', value: deep })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('validates tuition_exempt_min_level (D4) and handles null via Prisma.JsonNull', async () => {
    await expect(
      service.create(admin, { name: 'tuition_exempt_min_level', value: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(admin, { name: 'tuition_exempt_min_level', value: '6' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.systemSetting.create.mockResolvedValue({ ...settingRow, value: null });
    await service.create(admin, { name: 'tuition_exempt_min_level', value: null });
    expect(prisma.systemSetting.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ value: Prisma.JsonNull }),
    });
  });

  it('maps duplicate (provinceId, name) P2002 to 409 Conflict', async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: '6.12.0',
    });
    prisma.systemSetting.create.mockRejectedValue(p2002);
    await expect(
      service.create(admin, { name: 'tuition_exempt_min_level', value: 10 }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('gets, updates, and deletes own province settings and returns 404 for foreign/missing', async () => {
    prisma.systemSetting.findFirst.mockResolvedValue(null);
    await expect(service.getById(admin, 'set-foreign')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.update(admin, 'set-foreign', { value: 9 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.remove(admin, 'set-foreign')).rejects.toBeInstanceOf(NotFoundException);

    prisma.systemSetting.findFirst.mockResolvedValue(settingRow);
    await expect(service.getById(admin, 'set-1')).resolves.toMatchObject({ id: 'set-1' });

    prisma.systemSetting.update.mockResolvedValue({ ...settingRow, value: 12 });
    await expect(service.update(admin, 'set-1', { value: 12 })).resolves.toMatchObject({
      value: 12,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'system_setting_updated' }),
    );

    prisma.systemSetting.delete.mockResolvedValue(settingRow);
    await expect(service.remove(admin, 'set-1')).resolves.toEqual({ deleted: true, id: 'set-1' });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'system_setting_deleted' }),
    );
  });

  it('handles unscoped province fallback, missing province error, and null description updates', async () => {
    expect(SettingsModule).toBeDefined();
    scope.resolve.mockResolvedValue({ level: 'PROVINCE', provinceId: null });
    prisma.province.findFirst.mockResolvedValueOnce({ id: 'prov-fallback' });
    prisma.systemSetting.findMany.mockResolvedValueOnce([]);
    prisma.systemSetting.count.mockResolvedValueOnce(0);
    await service.list(admin, { page: 1, limit: 20 });

    prisma.province.findFirst.mockResolvedValueOnce(null);
    await expect(service.list(admin, { page: 1, limit: 20 })).rejects.toBeInstanceOf(
      BadRequestException,
    );

    scope.resolve.mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' });
    prisma.systemSetting.findFirst.mockResolvedValue(settingRow);
    prisma.systemSetting.update.mockResolvedValue({
      ...settingRow,
      description: null,
      status: 'PAUSED',
      value: null,
    });
    const res = await service.update(admin, 'set-1', {
      value: null,
      description: null,
      status: 'PAUSED',
    });
    expect(res).toMatchObject({ description: null, status: 'PAUSED', value: null });
  });
});
