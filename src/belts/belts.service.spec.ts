import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../auth/audit/audit.service';
import type { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import { BeltsService } from './belts.service';

function makePrismaMock() {
  return {
    beltRank: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    studentProfile: { groupBy: jest.fn(), count: jest.fn().mockResolvedValue(0) },
    beltExam: { count: jest.fn().mockResolvedValue(0) },
    examRegistration: { count: jest.fn().mockResolvedValue(0) },
    examCandidate: { count: jest.fn().mockResolvedValue(0) },
    promotionProposal: { count: jest.fn().mockResolvedValue(0) },
    beltHistory: { count: jest.fn().mockResolvedValue(0) },
    $transaction: jest.fn(),
  };
}

type PrismaMock = ReturnType<typeof makePrismaMock>;

function makeService(prisma: PrismaMock) {
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg as Promise<unknown>[])
      : (arg as (tx: unknown) => unknown)(prisma),
  );
  const audit = { record: jest.fn() };
  const scope = {
    studentScopeWhere: jest.fn().mockResolvedValue({}),
    resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' }),
  };
  return {
    service: new BeltsService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      scope as unknown as ScopeService,
    ),
    auditRecord: audit.record as jest.Mock,
    scope,
  };
}

const dto = {
  code: 'VANG_1',
  name: 'Yellow Belt I',
  rankGroup: 'VANG' as const,
  orderIndex: 4,
};

describe('BeltsService', () => {
  let prisma: PrismaMock;
  let service: BeltsService;
  let auditRecord: jest.Mock;

  beforeEach(() => {
    prisma = makePrismaMock();
    ({ service, auditRecord } = makeService(prisma));
  });

  it('lists ranks ordered by order index and applies optional filters', async () => {
    prisma.beltRank.findMany.mockResolvedValue([
      {
        id: 1,
        code: 'LAM_1',
        name: 'Blue Belt I',
        rankGroup: 'LAM',
        orderIndex: 1,
        color: '#0066cc',
        description: null,
        isActive: true,
      },
      {
        id: 2,
        code: 'VANG_1',
        name: 'Yellow Belt I',
        rankGroup: 'VANG',
        orderIndex: 4,
        color: '#ffcc00',
        description: 'Intermediate',
        isActive: false,
      },
    ]);
    const items = await service.list({ search: 'Belt', status: 'ACTIVE', rankGroup: 'LAM' });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ code: 'LAM_1', level: 1, status: 'ACTIVE' });
    expect(items[1]).toMatchObject({ status: 'PAUSED' });
    expect(prisma.beltRank.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { orderIndex: 'asc' } }),
    );
  });

  it('gets rank by id or throws 404', async () => {
    prisma.beltRank.findUnique.mockResolvedValueOnce(null);
    await expect(service.getById(99)).rejects.toBeInstanceOf(NotFoundException);

    prisma.beltRank.findUnique.mockResolvedValueOnce({
      id: 2,
      code: 'VANG_1',
      name: 'Yellow Belt I',
      rankGroup: 'VANG',
      orderIndex: 4,
      color: 'yellow',
      description: 'Desc',
      isActive: true,
    });
    await expect(service.getById(2)).resolves.toMatchObject({
      id: 2,
      level: 4,
      color: 'yellow',
      description: 'Desc',
      status: 'ACTIVE',
    });
  });

  it('creates a rank (supporting level/status aliases) and audits it', async () => {
    prisma.beltRank.create.mockResolvedValue({
      id: 9,
      code: 'LAM_3',
      name: 'Lam 3',
      rankGroup: 'LAM',
      orderIndex: 3,
      color: '#112233',
      description: 'Cap 3',
      isActive: true,
    });
    await expect(
      service.create({
        name: 'Lam 3',
        level: 3,
        color: '#112233',
        description: 'Cap 3',
        status: 'ACTIVE',
      }),
    ).resolves.toMatchObject({ id: 9, code: 'LAM_3', level: 3 });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'belt_rank_created', success: true }),
    );
  });

  it('validates contradicting level/orderIndex and status/isActive on create', async () => {
    await expect(service.create({ name: 'Bad' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create({ name: 'Bad', orderIndex: 2, level: 3 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.create({ name: 'Bad', orderIndex: 2, isActive: true, status: 'PAUSED' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('maps unique violations to distinct 409 messages', async () => {
    prisma.beltRank.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: '6.12.0',
        meta: { target: ['order_index'] },
      }),
    );
    await expect(service.create(dto)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.create(dto)).rejects.toMatchObject({
      message: 'Order index already exists',
    });

    prisma.beltRank.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: '6.12.0',
        meta: { target: ['code'] },
      }),
    );
    await expect(service.create(dto)).rejects.toMatchObject({
      message: 'Belt rank code already exists',
    });
  });

  it('404s unknown ranks on update and protects orderIndex when rank is in use', async () => {
    prisma.beltRank.findUnique.mockResolvedValue(null);
    await expect(service.update(99, { name: 'X' })).rejects.toBeInstanceOf(NotFoundException);

    prisma.beltRank.findUnique.mockResolvedValue({ id: 9, orderIndex: 4, isActive: true });
    prisma.studentProfile.count.mockResolvedValueOnce(1);
    await expect(service.update(9, { level: 5 })).rejects.toBeInstanceOf(ConflictException);
  });

  it('updates an existing rank and audits it', async () => {
    prisma.beltRank.findUnique.mockResolvedValue({ id: 9, orderIndex: 4, isActive: true });
    prisma.beltRank.update.mockResolvedValue({
      id: 9,
      code: 'VANG_1',
      name: 'Renamed',
      rankGroup: 'VANG',
      orderIndex: 4,
      color: 'gold',
      description: 'Updated',
      isActive: false,
    });
    await expect(
      service.update(9, {
        name: 'Renamed',
        color: 'gold',
        description: 'Updated',
        status: 'PAUSED',
      }),
    ).resolves.toMatchObject({ name: 'Renamed', status: 'PAUSED' });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'belt_rank_updated', success: true }),
    );
  });

  it('blocks deleting referenced ranks with 409 and deletes unused ranks cleanly', async () => {
    prisma.beltRank.findUnique.mockResolvedValueOnce(null);
    await expect(service.remove(99)).rejects.toBeInstanceOf(NotFoundException);

    prisma.beltRank.findUnique.mockResolvedValueOnce({ id: 9, code: 'VANG_1' });
    prisma.beltHistory.count.mockResolvedValueOnce(1);
    await expect(service.remove(9)).rejects.toBeInstanceOf(ConflictException);

    prisma.beltRank.findUnique.mockResolvedValueOnce({ id: 9, code: 'VANG_1' });
    prisma.beltRank.delete.mockRejectedValueOnce(
      new Prisma.PrismaClientUnknownRequestError('ERROR: 23001 restrict', {
        clientVersion: '6.12.0',
      }),
    );
    await expect(service.remove(9)).rejects.toBeInstanceOf(ConflictException);

    prisma.beltRank.findUnique.mockResolvedValueOnce({ id: 9, code: 'VANG_1' });
    prisma.beltRank.delete.mockResolvedValueOnce({ id: 9 });
    await expect(service.remove(9)).resolves.toEqual({ id: 9, deleted: true });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'belt_rank_deleted', success: true }),
    );
  });

  it('allows ward-assigned WARD masters to create/update belt ranks, blocks 0-ward/lower scopes and WARD delete', async () => {
    const { service: guardedService, scope } = makeService(prisma);
    const wardMaster = {
      id: 'u-master',
      role: 'MASTER',
      sessionId: 's',
      jti: 'j',
    } as never;

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: ['w-1'] });
    prisma.beltRank.create.mockResolvedValueOnce({
      id: 10,
      code: 'VANG_1',
      name: 'Yellow Belt I',
      rankGroup: 'VANG',
      orderIndex: 4,
      color: null,
      description: null,
      isActive: true,
    });
    await expect(guardedService.create(dto, wardMaster)).resolves.toMatchObject({
      id: 10,
      code: 'VANG_1',
    });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: ['w-1'] });
    prisma.beltRank.findUnique.mockResolvedValueOnce({ id: 10, orderIndex: 4, isActive: true });
    prisma.beltRank.update.mockResolvedValueOnce({
      id: 10,
      code: 'VANG_1',
      name: 'Updated',
      rankGroup: 'VANG',
      orderIndex: 4,
      color: null,
      description: null,
      isActive: true,
    });
    await expect(guardedService.update(10, { name: 'Updated' }, wardMaster)).resolves.toMatchObject(
      {
        name: 'Updated',
      },
    );

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: [] });
    await expect(guardedService.create(dto, wardMaster)).rejects.toBeInstanceOf(ForbiddenException);

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    await expect(guardedService.create(dto, wardMaster)).rejects.toBeInstanceOf(ForbiddenException);

    scope.resolve.mockResolvedValueOnce({ level: 'SELF', provinceId: 'prov-1', studentIds: [] });
    await expect(guardedService.create(dto, wardMaster)).rejects.toBeInstanceOf(ForbiddenException);

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: ['w-1'] });
    await expect(guardedService.remove(10, wardMaster)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
