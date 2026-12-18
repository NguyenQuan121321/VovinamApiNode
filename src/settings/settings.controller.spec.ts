import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { SettingsController } from './settings.controller';

describe('SettingsController', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    create: jest.fn().mockResolvedValue({ id: 'set-1' }),
    getById: jest.fn().mockResolvedValue({ id: 'set-1' }),
    update: jest.fn().mockResolvedValue({ id: 'set-1' }),
    remove: jest.fn().mockResolvedValue({ deleted: true, id: 'set-1' }),
  };
  const controller = new SettingsController(service as never);
  const admin: AuthenticatedUser = { id: 'a-1', role: 'ADMIN', sessionId: 's', jti: 'j' };

  beforeEach(() => jest.clearAllMocks());

  it('delegates settings CRUD to SettingsService', async () => {
    await controller.list(admin, { page: 1, limit: 20 });
    expect(service.list).toHaveBeenCalledWith(admin, { page: 1, limit: 20 });

    await controller.create(admin, { name: 'tuition_exempt_min_level', value: 10 });
    expect(service.create).toHaveBeenCalledWith(admin, {
      name: 'tuition_exempt_min_level',
      value: 10,
    });

    await controller.getById(admin, 'set-1');
    expect(service.getById).toHaveBeenCalledWith(admin, 'set-1');

    await controller.update(admin, 'set-1', { value: 12 });
    expect(service.update).toHaveBeenCalledWith(admin, 'set-1', { value: 12 });

    await controller.remove(admin, 'set-1');
    expect(service.remove).toHaveBeenCalledWith(admin, 'set-1');
  });
});
