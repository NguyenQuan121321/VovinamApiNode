import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { BeltHistoryController } from './belt-history.controller';

describe('BeltHistoryController', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    getById: jest.fn().mockResolvedValue({ id: 'bh-1' }),
  };
  const controller = new BeltHistoryController(service as never);
  const caller = { id: 'u-1', role: 'STUDENT', sessionId: 's', jti: 'j' } as AuthenticatedUser;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates list and getById to BeltHistoryService', async () => {
    await controller.list(caller, { page: 1, limit: 20, studentId: 'sp-1' });
    expect(service.list).toHaveBeenCalledWith(caller, {
      page: 1,
      limit: 20,
      studentId: 'sp-1',
    });

    await controller.getById(caller, 'bh-1');
    expect(service.getById).toHaveBeenCalledWith(caller, 'bh-1');
  });
});
