import { RolesController } from './roles.controller';

describe('RolesController', () => {
  const service = {
    list: jest.fn(),
    getById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
  };
  const controller = new RolesController(service as never);
  const admin = {
    id: 'admin-1',
    role: 'ADMIN',
    roleId: 'r-admin',
    managesGlobalRoles: true,
    sessionId: 's',
    jti: 'j',
  };

  beforeEach(() => jest.clearAllMocks());

  it('delegates CRUD operations to RolesService', async () => {
    await controller.list({ page: 1, limit: 20 });
    await controller.getById('r-1');
    await controller.create(admin as never, { name: 'Custom' });
    await controller.update(admin as never, 'r-1', { description: 'Updated' });
    await controller.remove(admin as never, 'r-1');

    expect(service.list).toHaveBeenCalledWith({ page: 1, limit: 20 });
    expect(service.getById).toHaveBeenCalledWith('r-1');
    expect(service.create).toHaveBeenCalledWith(admin, { name: 'Custom' });
    expect(service.update).toHaveBeenCalledWith(admin, 'r-1', { description: 'Updated' });
    expect(service.remove).toHaveBeenCalledWith(admin, 'r-1');
  });
});
