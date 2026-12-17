import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { EnvService } from '../config/env.service';
import type { Env } from '../config/env.validation';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from './audit/audit.service';
import { ProfileService } from './profile.service';

function makeEnv(maxPerPhone = 10): EnvService {
  return new EnvService(
    new ConfigService({
      NODE_ENV: 'test',
      AUTH_MAX_ACCOUNTS_PER_PHONE: maxPerPhone,
    }) as ConfigService<Env, true>,
  );
}

describe('ProfileService (GET /auth/me + PATCH /auth/profile)', () => {
  let prisma: {
    user: { findUnique: jest.Mock; count: jest.Mock; update: jest.Mock };
    role: { findUnique: jest.Mock };
    rolePermission: { findMany: jest.Mock };
    person: { create: jest.Mock; update: jest.Mock };
  };
  let audit: { record: jest.Mock };
  let service: ProfileService;

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
        update: jest.fn(),
      },
      role: { findUnique: jest.fn().mockResolvedValue(null) },
      rolePermission: { findMany: jest.fn().mockResolvedValue([]) },
      person: { create: jest.fn(), update: jest.fn() },
    };
    audit = { record: jest.fn() };
    service = new ProfileService(
      prisma as unknown as PrismaService,
      makeEnv(3),
      audit as unknown as AuditService,
    );
  });

  it('getMe returns role code, scope, master wardIds and sorted permission summary', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-1',
      email: 'master@example.com',
      role: 'DYNAMIC',
      emailVerifiedAt: new Date(),
      createdAt: new Date('2026-01-01T00:00:00Z'),
      personId: 'p-1',
      provinceId: 'prov-1',
      wardId: null,
      clubId: null,
      scopeLevel: 'WARD',
      managesGlobalRoles: false,
      person: {
        fullName: 'Võ Sư A',
        phone: '0901234567',
        masterProfile: { masterWards: [{ wardId: 'w-1' }, { wardId: 'w-2' }] },
      },
      roleRef: { id: 'r-master', code: 'MASTER' },
    });
    prisma.rolePermission.findMany.mockResolvedValue([
      { moduleCode: 'students', action: 'E' },
      { moduleCode: 'students', action: 'V' },
      { moduleCode: 'students', action: 'C' },
    ]);

    const result = await service.getMe('u-1');
    expect(result).toMatchObject({
      id: 'u-1',
      email: 'master@example.com',
      role: 'MASTER',
      fullName: 'Võ Sư A',
      phone: '0901234567',
      scopeLevel: 'WARD',
      provinceId: 'prov-1',
      wardIds: ['w-1', 'w-2'],
      clubId: null,
      managesGlobalRoles: false,
      permissions: { students: 'VCE' },
    });
  });

  it('getMe throws 401 if the account no longer exists', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.getMe('missing')).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('updateProfile trims fullName, normalizes +84 phone, and audits', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-1',
      email: 'a@example.com',
      personId: 'p-1',
      person: { fullName: 'Old Name', phone: null },
    });
    prisma.person.update.mockResolvedValue({ fullName: 'Nguyễn Minh An', phone: '0901234567' });

    const result = await service.updateProfile(
      'u-1',
      { fullName: '  Nguyễn   Minh   An  ', phone: '+84 901-234-567' },
      '127.0.0.1',
    );
    expect(result).toEqual({ fullName: 'Nguyễn Minh An', phone: '0901234567' });
    expect(prisma.person.update).toHaveBeenCalledWith({
      where: { id: 'p-1' },
      data: { fullName: 'Nguyễn Minh An', phone: '0901234567' },
      select: { fullName: true, phone: true },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'profile_updated', userId: 'u-1' }),
    );
  });

  it('updateProfile rejects empty payload, short trimmed name, bad phone, and R8 cap overflow', async () => {
    await expect(service.updateProfile('u-1', {})).rejects.toBeInstanceOf(BadRequestException);

    prisma.user.findUnique.mockResolvedValue({
      id: 'u-1',
      email: 'a@example.com',
      personId: 'p-1',
      person: { phone: null },
    });
    await expect(service.updateProfile('u-1', { fullName: ' a ' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.updateProfile('u-1', { phone: '12345' })).rejects.toBeInstanceOf(
      BadRequestException,
    );

    // R8 cap = 3: 3 active accounts already use 0901234567.
    prisma.user.count.mockResolvedValue(3);
    await expect(service.updateProfile('u-1', { phone: '+84901234567' })).rejects.toThrow(
      /too many accounts/,
    );
  });

  it('repairs a missing person row lazily and falls back to email=null on P2002 case-twin collision', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-1',
      email: 'Alpha@Example.com',
      personId: null,
      person: null,
    });
    prisma.person.create
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6' }),
      )
      .mockResolvedValueOnce({ id: 'p-new', fullName: 'Alpha Fixed', phone: '0901234567' });

    const result = await service.updateProfile('u-1', {
      fullName: 'Alpha Fixed',
      phone: '0901234567',
    });
    expect(result).toEqual({ fullName: 'Alpha Fixed', phone: '0901234567' });
    expect(prisma.person.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ email: null, fullName: 'Alpha Fixed' }),
      }),
    );
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { personId: 'p-new' },
    });
  });
});
