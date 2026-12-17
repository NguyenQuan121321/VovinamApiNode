import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { EvaluationsController } from './evaluations.controller';

describe('EvaluationsController', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    getById: jest.fn().mockResolvedValue({ id: 'ev-1' }),
    create: jest.fn().mockResolvedValue({ id: 'ev-1' }),
    update: jest.fn().mockResolvedValue({ id: 'ev-1' }),
    delete: jest.fn().mockResolvedValue({ id: 'ev-1', deleted: true }),
  };
  const controller = new EvaluationsController(service as never);
  const caller = { id: 'u-1', role: 'INSTRUCTOR', sessionId: 's', jti: 'j' } as AuthenticatedUser;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates evaluation list, detail, create, update, and delete to EvaluationsService', async () => {
    const query = { page: 1, limit: 20, studentId: 'sp-1', classId: 'c-1', period: '2026-09' };
    await controller.list(caller, query);
    expect(service.list).toHaveBeenCalledWith(caller, query);

    await controller.getById(caller, 'ev-1');
    expect(service.getById).toHaveBeenCalledWith(caller, 'ev-1');

    const dto = { studentId: 'sp-1', classId: 'c-1', period: '2026-09-15', rating: 8.5 };
    await controller.create(caller, dto);
    expect(service.create).toHaveBeenCalledWith(caller, dto);

    await controller.update(caller, 'ev-1', { rating: 9.25 });
    expect(service.update).toHaveBeenCalledWith(caller, 'ev-1', { rating: 9.25 });

    await controller.delete(caller, 'ev-1');
    expect(service.delete).toHaveBeenCalledWith(caller, 'ev-1');
  });
});
