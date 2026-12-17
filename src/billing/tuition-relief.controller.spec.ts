import { Test } from '@nestjs/testing';
import { TuitionReliefController } from './tuition-relief.controller';
import { TuitionReliefService } from './tuition-relief.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

describe('TuitionReliefController', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    create: jest.fn().mockResolvedValue({ id: 'rel-1' }),
    getById: jest.fn().mockResolvedValue({ id: 'rel-1' }),
    approve: jest.fn().mockResolvedValue({ id: 'rel-1', status: 'APPROVED' }),
    reject: jest.fn().mockResolvedValue({ id: 'rel-1', status: 'REJECTED' }),
  };
  let controller: TuitionReliefController;
  const user = { id: 'u-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;

  beforeEach(async () => {
    jest.clearAllMocks();
    const mod = await Test.createTestingModule({
      controllers: [TuitionReliefController],
      providers: [{ provide: TuitionReliefService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = mod.get(TuitionReliefController);
  });

  it('delegates tuition relief routes to TuitionReliefService', async () => {
    await controller.list(user, { page: 1, limit: 20 });
    expect(service.list).toHaveBeenCalledWith(user, { page: 1, limit: 20 });

    const createDto = {
      studentId: 's-1',
      classId: 'c-1',
      period: '2026-10',
      reliefType: 'REDUCTION' as const,
      percent: 25,
      reason: 'Policy',
    };
    await controller.create(user, createDto);
    expect(service.create).toHaveBeenCalledWith(user, createDto);

    await controller.getById(user, 'rel-1');
    expect(service.getById).toHaveBeenCalledWith(user, 'rel-1');

    await controller.approve(user, 'rel-1', { expectedVersion: 1 });
    expect(service.approve).toHaveBeenCalledWith(user, 'rel-1', { expectedVersion: 1 });

    await controller.reject(user, 'rel-1', { expectedVersion: 1, reason: 'Incomplete' });
    expect(service.reject).toHaveBeenCalledWith(user, 'rel-1', {
      expectedVersion: 1,
      reason: 'Incomplete',
    });
  });
});
