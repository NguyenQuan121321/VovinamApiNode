import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { SECURITY_AUTH_EVENT_LIST } from '../auth/audit/audit-sanitizer';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { CallerScope, ScopeService } from '../auth/scope/scope.service';
import type { PrismaService } from '../prisma/prisma.service';
import { AuditQueryService } from './audit-query.service';
import { AuditModule } from './audit.module';
import { ListAuditQueryDto } from './dto/audit.dto';

function makePrismaMock() {
  return {
    auditLog: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn(),
    },
    club: { findMany: jest.fn().mockResolvedValue([{ id: 'club-1' }]) },
    class: { findMany: jest.fn().mockResolvedValue([{ id: 'class-1' }]) },
    $transaction: jest.fn(async (arg: unknown) => Promise.all(arg as Promise<unknown>[])),
  };
}

const admin: AuthenticatedUser = { id: 'a-1', role: 'ADMIN', sessionId: 's', jti: 'j' };
const master: AuthenticatedUser = { id: 'm-1', role: 'MASTER', sessionId: 's', jti: 'j' };
const instructor: AuthenticatedUser = { id: 'i-1', role: 'INSTRUCTOR', sessionId: 's', jti: 'j' };

const sampleRow = {
  eventId: 'evt-1',
  id: 42,
  userId: 'a-1',
  event: 'announcement_published',
  ip: '127.0.0.1',
  success: true,
  detail: 'announcement:a1',
  createdAt: new Date('2026-12-18T00:00:00Z'),
  provinceId: 'prov-1',
  actorName: 'Admin',
  actorRole: 'ADMIN',
  entityType: 'announcements',
  entityId: 'a1',
  beforeData: { status: 'DRAFT' },
  afterData: { status: 'PUBLISHED' },
  scopeSnapshot: { actorScope: 'PROVINCE', provinceId: 'prov-1' },
  reason: null,
  requestId: 'req-1',
};

describe('AuditQueryService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let scope: { resolve: jest.Mock };
  let service: AuditQueryService;

  beforeEach(() => {
    prisma = makePrismaMock();
    scope = {
      resolve: jest.fn(async (caller: AuthenticatedUser): Promise<CallerScope> => {
        if (caller.role === 'ADMIN') {
          return { level: 'PROVINCE', provinceId: 'prov-1' };
        }
        if (caller.role === 'MASTER') {
          return { level: 'WARD', provinceId: 'prov-1', wardIds: ['ward-1'] };
        }
        return {
          level: 'ASSIGNED',
          provinceId: 'prov-1',
          clubIds: ['club-1'],
          classIds: ['class-1'],
        };
      }),
    };
    service = new AuditQueryService(
      prisma as unknown as PrismaService,
      scope as unknown as ScopeService,
    );
  });

  it('scopes ADMIN by province and strips ip from serialized entries', async () => {
    prisma.auditLog.findMany.mockResolvedValue([sampleRow]);
    prisma.auditLog.count.mockResolvedValue(1);

    const res = await service.list(admin, {
      page: 1,
      limit: 20,
      from: '2026-12-01',
      to: '2026-12-31',
      search: 'published',
    });
    expect(res.total).toBe(1);
    expect(res.items[0]).toMatchObject({
      id: 'evt-1',
      action: 'announcement_published',
      requestId: 'req-1',
    });
    expect(res.items[0]).not.toHaveProperty('ip');
  });

  it('excludes security/auth events for MASTER and INSTRUCTOR and isolates 0-ward MASTER', async () => {
    const masterWhere = await service.buildScopeWhere(master);
    expect(masterWhere.event).toEqual({ notIn: [...SECURITY_AUTH_EVENT_LIST] });

    const instrWhere = await service.buildScopeWhere(instructor);
    expect(instrWhere.event).toEqual({ notIn: [...SECURITY_AUTH_EVENT_LIST] });

    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: [] });
    const zeroWardWhere = await service.buildScopeWhere(master);
    expect(zeroWardWhere).toEqual({ eventId: { in: [] } });
  });

  it('returns uniform 404 from getById when audit entry is outside caller scope', async () => {
    prisma.auditLog.findFirst.mockResolvedValue(null);
    await expect(service.getById(instructor, 'evt-foreign')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.auditLog.findFirst.mockResolvedValue(sampleRow);
    await expect(service.getById(admin, 'evt-1')).resolves.toMatchObject({ id: 'evt-1' });
  });

  it('supports filters, CLUB/SELF/unscoped-PROVINCE scopes, listForExport, and DTO transforms', async () => {
    expect(AuditModule).toBeDefined();
    const dtoTrue = plainToInstance(ListAuditQueryDto, { success: 'true' });
    const dtoFalse = plainToInstance(ListAuditQueryDto, { success: 'false' });
    const dtoEmpty = plainToInstance(ListAuditQueryDto, { success: '' });
    expect(dtoTrue.success).toBe(true);
    expect(dtoFalse.success).toBe(false);
    expect(dtoEmpty.success).toBeUndefined();

    await service.list(admin, {
      page: 1,
      limit: 20,
      action: 'class_created',
      entityType: 'classes',
      entityId: 'cls-1',
      actorId: 'a-1',
      success: true,
    });
    expect(prisma.auditLog.findMany).toHaveBeenCalled();

    scope.resolve.mockResolvedValueOnce({ level: 'PROVINCE', provinceId: null });
    expect(await service.buildScopeWhere(admin)).toEqual({});

    scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: 'prov-1', clubId: null });
    expect(await service.buildScopeWhere(master)).toEqual({ eventId: { in: [] } });

    scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: 'prov-1', clubId: 'club-1' });
    const clubWhere = await service.buildScopeWhere(master);
    expect(clubWhere.OR).toBeDefined();

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: [],
    });
    expect(await service.buildScopeWhere(master)).toEqual({ eventId: { in: [] } });

    prisma.auditLog.findMany.mockResolvedValue([sampleRow]);
    const exported = await service.listForExport(admin, 50);
    expect(exported).toHaveLength(1);
  });
});
