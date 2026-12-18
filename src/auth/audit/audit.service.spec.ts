import { requestContext } from '../../common/request-context';
import { AuditService, type AuditEntry } from './audit.service';

type CreateManyArgs = { data: Array<Record<string, unknown>> };

describe('AuditService', () => {
  const createMany = jest.fn(async (_args?: CreateManyArgs): Promise<{ count: number }> => ({
    count: 1,
  }));
  const prisma = { auditLog: { createMany } };
  const service = new AuditService(prisma as never);

  beforeEach(() => {
    createMany.mockClear();
    createMany.mockImplementation(async (_args?: CreateManyArgs) => ({ count: 1 }));
  });

  it('buffers entries and flushes them in batches', async () => {
    for (let i = 0; i < 120; i += 1) {
      service.record({ event: 'login', success: true, userId: 'u-1', ip: '127.0.0.1' });
    }
    await service.flush();
    expect(createMany).toHaveBeenCalledTimes(3);
    expect(Array.isArray(createMany.mock.calls[0]?.[0]?.data)).toBe(true);
  });

  it('truncates details and retains a failed batch for the next flush', async () => {
    service.record({
      event: 'login_failed',
      success: false,
      detail: 'x'.repeat(900),
      userId: undefined,
    } satisfies AuditEntry);
    await service.flush();
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(String(createMany.mock.calls[0]?.[0]?.data[0]?.detail)).toHaveLength(500);

    createMany.mockRejectedValueOnce(new Error('db down'));
    service.record({ event: 'login', success: true });
    await service.flush();
    await service.flush();
    expect(createMany).toHaveBeenCalledTimes(3);
    expect(createMany.mock.calls[1]?.[0]?.data).toEqual(createMany.mock.calls[2]?.[0]?.data);
  });

  it('isolates and drops poison rows after repeated batch failures without blocking healthy rows', async () => {
    const isolatedPrisma = {
      auditLog: {
        createMany: jest.fn(async ({ data }: CreateManyArgs) => {
          if (data.length > 1 || data[0]?.event === 'register_duplicate') {
            throw new Error('poison row');
          }
          return { count: data.length };
        }),
      },
    };
    const isolated = new AuditService(isolatedPrisma as never);
    isolated.record({ event: 'register_duplicate', success: false });
    isolated.record({ event: 'login', success: true });
    await isolated.flush(); // failure 1
    await isolated.flush(); // failure 2
    await isolated.flush(); // failure 3 -> isolates batch
    expect(isolatedPrisma.auditLog.createMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: [expect.objectContaining({ event: 'login' })] }),
    );
  });

  it('flushes on module destroy', async () => {
    service.record({ event: 'logout', success: true });
    await service.onModuleDestroy();
    expect(createMany).toHaveBeenCalled();
  });

  it('hydrates actor/requestId from requestContext and sanitizes before/after snapshots', async () => {
    requestContext.run(
      {
        requestId: 'req-ctx-1',
        actor: {
          id: 'u-admin',
          role: 'ADMIN',
          name: 'Master Admin',
          provinceId: 'prov-1',
          wardId: null,
          clubId: null,
          scopeLevel: 'PROVINCE',
        },
      },
      () => {
        service.record({
          event: 'announcement_published',
          success: true,
          entityType: 'announcements',
          entityId: 'ann-1',
          beforeData: { status: 'DRAFT', version: 1, email: 'hidden@example.com' },
          afterData: { status: 'PUBLISHED', version: 2, passwordHash: 'secret' },
          reason: 'Published to all',
        });
      },
    );
    await service.flush();
    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: 'u-admin',
          provinceId: 'prov-1',
          actorName: 'Master Admin',
          actorRole: 'ADMIN',
          entityType: 'announcements',
          entityId: 'ann-1',
          beforeData: { status: 'DRAFT', version: 1 },
          afterData: { status: 'PUBLISHED', version: 2 },
          scopeSnapshot: {
            actorScope: 'PROVINCE',
            provinceId: 'prov-1',
            wardId: null,
            clubId: null,
          },
          reason: 'Published to all',
          requestId: 'req-ctx-1',
        }),
      ],
      skipDuplicates: true,
    });
  });
});
