import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { RolesService } from './roles.service';

const admin: AuthenticatedUser = {
  id: 'admin-1',
  role: 'ADMIN',
  roleId: 'r-admin',
  managesGlobalRoles: true,
  sessionId: 's-1',
  jti: 'j-1',
};

describe('RolesService', () => {
  let prisma: {
    role: {
      count: jest.Mock;
      findMany: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      delete: jest.Mock;
    };
    user: { count: jest.Mock; updateMany: jest.Mock };
    $transaction: jest.Mock;
  };
  let audit: { record: jest.Mock };
  let service: RolesService;

  beforeEach(() => {
    prisma = {
      role: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      user: {
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation(async (arg: unknown) => {
      if (Array.isArray(arg)) {
        return Promise.all(arg);
      }
      if (typeof arg === 'function') {
        return (arg as (tx: unknown) => unknown)(prisma);
      }
      return arg;
    });
    audit = { record: jest.fn() };
    service = new RolesService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
    );
  });

  it('lists roles with search and isSystem filters', async () => {
    prisma.role.findMany.mockResolvedValue([
      {
        id: 'r-1',
        code: 'ADMIN',
        name: 'Admin',
        description: null,
        isSystem: true,
        createdAt: new Date(),
        _count: { users: 2 },
      },
    ]);
    prisma.role.count.mockResolvedValue(1);
    const res = await service.list({ page: 1, limit: 20, search: 'adm', isSystem: 'true' });
    expect(res).toMatchObject({ total: 1, page: 1, limit: 20 });
    expect((res.items as Array<Record<string, unknown>>)[0]).toMatchObject({
      code: 'ADMIN',
      userCount: 2,
    });
    expect(prisma.role.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: { _count: { select: { users: { where: { deletedAt: null } } } } },
      }),
    );
  });

  it('getById returns permissions grouped by module and 404 when unknown', async () => {
    prisma.role.findUnique.mockResolvedValueOnce(null);
    await expect(service.getById('00000000-0000-4000-8000-000000000001')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.role.findUnique.mockResolvedValueOnce({
      id: 'r-1',
      code: 'INSTRUCTOR',
      name: 'HLV',
      description: null,
      isSystem: true,
      createdAt: new Date(),
      _count: { users: 3 },
      permissions: [
        { moduleCode: 'attendance', action: 'E' },
        { moduleCode: 'attendance', action: 'V' },
        { moduleCode: 'attendance', action: 'C' },
      ],
    });
    const res = await service.getById('r-1');
    expect(res).toMatchObject({ code: 'INSTRUCTOR', permissions: { attendance: 'VCE' } });
    expect(prisma.role.findUnique).toHaveBeenLastCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          _count: { select: { users: { where: { deletedAt: null } } } },
        }),
      }),
    );
  });

  it('create generates a read-only server code and retries on code collision', async () => {
    prisma.role.create
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: '6',
          meta: { target: ['code'] },
        }),
      )
      .mockResolvedValueOnce({
        id: 'r-new',
        code: 'R-ABCD2345',
        name: 'Trưởng CLB',
        description: 'Quản lý CLB',
        isSystem: false,
        createdAt: new Date(),
        _count: { users: 0 },
      });

    const res = await service.create(admin, {
      name: '  Trưởng   CLB  ',
      description: ' Quản lý CLB ',
    });
    expect(res).toMatchObject({
      code: 'R-ABCD2345',
      name: 'Trưởng CLB',
      description: 'Quản lý CLB',
      isSystem: false,
    });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ event: 'role_created' }));
  });

  it('update protects system role name from renaming and rejects empty updates', async () => {
    await expect(service.update(admin, 'r-1', {})).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.update(admin, 'missing', { name: 'Missing Role' })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.role.findUnique.mockResolvedValueOnce({
      id: 'r-admin',
      code: 'ADMIN',
      name: 'Quản trị viên',
      isSystem: true,
    });
    await expect(service.update(admin, 'r-admin', { name: 'SuperAdmin' })).rejects.toBeInstanceOf(
      ConflictException,
    );

    await expect(service.update(admin, 'r-custom', { name: '  a  ' })).rejects.toBeInstanceOf(
      BadRequestException,
    );

    prisma.role.findUnique.mockResolvedValueOnce({
      id: 'r-custom',
      code: 'R-12345678',
      name: 'Old',
      isSystem: false,
    });
    prisma.role.update.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6' }),
    );
    await expect(service.update(admin, 'r-custom', { name: 'Taken Name' })).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.role.findUnique.mockResolvedValueOnce({
      id: 'r-custom',
      code: 'R-12345678',
      name: 'Old',
      isSystem: false,
    });
    prisma.role.update.mockResolvedValueOnce({
      id: 'r-custom',
      code: 'R-12345678',
      name: 'New Name',
      description: 'Desc',
      isSystem: false,
      createdAt: new Date(),
      _count: { users: 0 },
    });
    const res = await service.update(admin, 'r-custom', { name: 'New Name', description: 'Desc' });
    expect(res).toMatchObject({ name: 'New Name', description: 'Desc' });
  });

  it('remove refuses deleting system roles (409), in-use roles (409), FK races (409), and unknown ids (404)', async () => {
    prisma.role.findUnique.mockResolvedValueOnce(null);
    await expect(service.remove(admin, 'missing')).rejects.toBeInstanceOf(NotFoundException);

    prisma.role.findUnique.mockResolvedValueOnce({ id: 'r-sys', code: 'ADMIN', isSystem: true });
    await expect(service.remove(admin, 'r-sys')).rejects.toBeInstanceOf(ConflictException);

    prisma.role.findUnique.mockResolvedValueOnce({ id: 'r-used', code: 'R-1', isSystem: false });
    prisma.user.count.mockResolvedValueOnce(2);
    await expect(service.remove(admin, 'r-used')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.user.count).toHaveBeenCalledWith({
      where: { roleId: 'r-used', deletedAt: null },
    });
    expect(prisma.user.updateMany).not.toHaveBeenCalled();

    prisma.role.findUnique.mockResolvedValueOnce({ id: 'r-fk', code: 'R-FK', isSystem: false });
    prisma.user.count.mockResolvedValueOnce(0);
    prisma.role.delete.mockRejectedValueOnce(
      new Prisma.PrismaClientUnknownRequestError('SQLSTATE 23001', { clientVersion: '6' }),
    );
    await expect(service.remove(admin, 'r-fk')).rejects.toBeInstanceOf(ConflictException);

    prisma.user.updateMany.mockClear();
    prisma.role.findUnique.mockResolvedValueOnce({
      id: 'r-free',
      code: 'R-2',
      name: 'Old Custom',
      isSystem: false,
    });
    prisma.user.count.mockResolvedValueOnce(0);
    prisma.user.updateMany.mockResolvedValueOnce({ count: 2 });
    await expect(service.remove(admin, 'r-free')).resolves.toEqual({ id: 'r-free', deleted: true });
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { roleId: 'r-free', deletedAt: { not: null } },
      data: { roleId: null },
    });
    expect(prisma.role.delete).toHaveBeenCalledWith({ where: { id: 'r-free' } });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'role_deleted',
        entityType: 'role',
        entityId: 'r-free',
        detail: 'role:r-free code:R-2 detachedSoftDeletedUsers:2',
      }),
    );
  });
});
