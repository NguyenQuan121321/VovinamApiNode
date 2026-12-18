import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { AuditController } from './audit.controller';

describe('AuditController', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    getById: jest.fn().mockResolvedValue({ id: 'evt-1' }),
  };
  const controller = new AuditController(service as never);
  const master: AuthenticatedUser = { id: 'm-1', role: 'MASTER', sessionId: 's', jti: 'j' };

  beforeEach(() => jest.clearAllMocks());

  it('delegates list and getById to AuditQueryService', async () => {
    await controller.list(master, { page: 1, limit: 20, entityType: 'classes' });
    expect(service.list).toHaveBeenCalledWith(master, {
      page: 1,
      limit: 20,
      entityType: 'classes',
    });

    await controller.getById(master, 'evt-1');
    expect(service.getById).toHaveBeenCalledWith(master, 'evt-1');
  });
});
