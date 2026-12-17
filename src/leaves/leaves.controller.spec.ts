import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { LeavesController } from './leaves.controller';

describe('LeavesController', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    getById: jest.fn().mockResolvedValue({ id: 'lr-1' }),
    create: jest.fn().mockResolvedValue({ id: 'lr-1' }),
    update: jest.fn().mockResolvedValue({ id: 'lr-1', version: 2 }),
    delete: jest.fn().mockResolvedValue({ id: 'lr-1', deleted: true }),
    approve: jest.fn().mockResolvedValue({ id: 'lr-1', status: 'APPROVED' }),
    reject: jest.fn().mockResolvedValue({ id: 'lr-1', status: 'REJECTED' }),
    cancel: jest.fn().mockResolvedValue({ id: 'lr-1', status: 'CANCELLED' }),
  };
  const controller = new LeavesController(service as never);
  const caller = { id: 'u-1', role: 'STUDENT', sessionId: 's', jti: 'j' } as AuthenticatedUser;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates all leave request routes to LeavesService', async () => {
    await controller.list(caller, { page: 1, limit: 20 });
    expect(service.list).toHaveBeenCalledWith(caller, { page: 1, limit: 20 });

    await controller.getById(caller, 'lr-1');
    expect(service.getById).toHaveBeenCalledWith(caller, 'lr-1');

    const dto = { studentId: 'sp-1', classId: 'c-1', scheduleId: 'sch-1', reason: 'Sick' };
    await controller.create(caller, dto);
    expect(service.create).toHaveBeenCalledWith(caller, dto);

    await controller.update(caller, 'lr-1', { reason: 'Updated' });
    expect(service.update).toHaveBeenCalledWith(caller, 'lr-1', { reason: 'Updated' });

    await controller.delete(caller, 'lr-1');
    expect(service.delete).toHaveBeenCalledWith(caller, 'lr-1');

    await controller.approve(caller, 'lr-1', { expectedVersion: 1, note: 'OK' });
    expect(service.approve).toHaveBeenCalledWith(caller, 'lr-1', {
      expectedVersion: 1,
      note: 'OK',
    });

    await controller.reject(caller, 'lr-1', { expectedVersion: 1, reason: 'No proof' });
    expect(service.reject).toHaveBeenCalledWith(caller, 'lr-1', {
      expectedVersion: 1,
      reason: 'No proof',
    });

    await controller.cancel(caller, 'lr-1');
    expect(service.cancel).toHaveBeenCalledWith(caller, 'lr-1');
  });
});
