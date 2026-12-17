import { Test } from '@nestjs/testing';
import { TuitionController } from './tuition.controller';
import { TuitionService } from './tuition.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

describe('TuitionController', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    create: jest.fn().mockResolvedValue({ id: 'tr-1' }),
    getById: jest.fn().mockResolvedValue({ id: 'tr-1' }),
    update: jest.fn().mockResolvedValue({ id: 'tr-1' }),
    remove: jest.fn().mockResolvedValue({ id: 'tr-1', deleted: true }),
  };
  let controller: TuitionController;
  const user = { id: 'u-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;

  beforeEach(async () => {
    jest.clearAllMocks();
    const mod = await Test.createTestingModule({
      controllers: [TuitionController],
      providers: [{ provide: TuitionService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = mod.get(TuitionController);
  });

  it('delegates tuition rate routes to TuitionService', async () => {
    await controller.list(user, { page: 1, limit: 20 });
    expect(service.list).toHaveBeenCalledWith(user, { page: 1, limit: 20 });

    await controller.create(user, { classId: 'c-1', period: '2026-10', amount: 400000 });
    expect(service.create).toHaveBeenCalledWith(user, {
      classId: 'c-1',
      period: '2026-10',
      amount: 400000,
    });

    await controller.getById(user, 'tr-1');
    expect(service.getById).toHaveBeenCalledWith(user, 'tr-1');

    await controller.update(user, 'tr-1', { amount: 450000 });
    expect(service.update).toHaveBeenCalledWith(user, 'tr-1', { amount: 450000 });

    await controller.remove(user, 'tr-1');
    expect(service.remove).toHaveBeenCalledWith(user, 'tr-1');
  });
});
