import { PermissionsController } from './permissions.controller';

describe('PermissionsController', () => {
  const service = { getForCaller: jest.fn(), updateMatrix: jest.fn() };
  const controller = new PermissionsController(service as never);
  const admin = {
    id: 'admin-1',
    role: 'ADMIN',
    roleId: 'r-admin',
    managesGlobalRoles: true,
    sessionId: 's',
    jti: 'j',
  };

  beforeEach(() => jest.clearAllMocks());

  it('delegates GET and PATCH to PermissionsService', async () => {
    await controller.getMatrix(admin as never);
    await controller.updateMatrix(admin as never, {
      matrix: { evaluations: { INSTRUCTOR: 'VCE' } },
    });

    expect(service.getForCaller).toHaveBeenCalledWith(admin);
    expect(service.updateMatrix).toHaveBeenCalledWith(admin, {
      evaluations: { INSTRUCTOR: 'VCE' },
    });
  });
});
