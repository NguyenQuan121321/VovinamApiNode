import { PromotionsController } from './promotions.controller';

describe('PromotionsController', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    create: jest.fn().mockResolvedValue({ id: 'p-1' }),
    bulkReview: jest.fn().mockResolvedValue({ updatedCount: 1 }),
    getById: jest.fn().mockResolvedValue({ id: 'p-1' }),
    update: jest.fn().mockResolvedValue({ id: 'p-1' }),
    remove: jest.fn().mockResolvedValue({ id: 'p-1', deleted: true }),
    approve: jest.fn().mockResolvedValue({ id: 'p-1', status: 'APPROVED' }),
    reject: jest.fn().mockResolvedValue({ id: 'p-1', status: 'REJECTED' }),
  };
  const controller = new PromotionsController(service as never);
  const caller = { id: 'u-1', role: 'INSTRUCTOR', sessionId: 's', jti: 'j' } as never;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates the v20 proposal lifecycle and bulk-review to the service', async () => {
    const createDto = { studentId: 'sp-1', classId: 'cls-1', proposedRankId: 4 };
    await controller.create(caller, createDto);
    expect(service.create).toHaveBeenCalledWith(caller, createDto);

    await controller.list(caller, { page: 1, limit: 20, classId: 'cls-1' });
    expect(service.list).toHaveBeenCalledWith(caller, { page: 1, limit: 20, classId: 'cls-1' });

    await controller.getById(caller, 'p-1');
    expect(service.getById).toHaveBeenCalledWith(caller, 'p-1');

    await controller.update(caller, 'p-1', { note: 'Ready' });
    expect(service.update).toHaveBeenCalledWith(caller, 'p-1', { note: 'Ready' });

    await controller.remove(caller, 'p-1');
    expect(service.remove).toHaveBeenCalledWith(caller, 'p-1');

    await controller.approve(caller, 'p-1', { expectedVersion: 1, note: 'OK' });
    expect(service.approve).toHaveBeenCalledWith(caller, 'p-1', {
      expectedVersion: 1,
      note: 'OK',
    });

    await controller.reject(caller, 'p-1', { expectedVersion: 1, reason: 'Not ready' });
    expect(service.reject).toHaveBeenCalledWith(caller, 'p-1', {
      expectedVersion: 1,
      reason: 'Not ready',
    });

    const bulkDto = {
      classId: 'cls-1',
      ids: ['p-1'],
      action: 'approve' as const,
      versions: { 'p-1': 1 },
    };
    await controller.bulkReview(caller, bulkDto);
    expect(service.bulkReview).toHaveBeenCalledWith(caller, bulkDto);
  });
});
