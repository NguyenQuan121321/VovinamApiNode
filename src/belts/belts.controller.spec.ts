import { BadRequestException } from '@nestjs/common';
import { BeltReportsController, BeltsController } from './belts.controller';

describe('BeltsController', () => {
  const service = {
    list: jest.fn().mockResolvedValue([]),
    getById: jest.fn().mockResolvedValue({ id: 1 }),
    create: jest.fn().mockResolvedValue({ id: 1 }),
    update: jest.fn().mockResolvedValue({ id: 1 }),
    remove: jest.fn().mockResolvedValue({ id: 1, deleted: true }),
    distribution: jest.fn().mockResolvedValue({ distribution: [] }),
  };
  const controller = new BeltsController(service as never);
  const reports = new BeltReportsController(service as never);
  const caller = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as never;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('lists, gets by id, creates, updates, and deletes belt ranks', async () => {
    await controller.list({ search: 'Vang', status: 'ACTIVE' });
    expect(service.list).toHaveBeenCalledWith({ search: 'Vang', status: 'ACTIVE' });

    await controller.getById('2');
    expect(service.getById).toHaveBeenCalledWith(2);

    await controller.create({
      code: 'VANG_1',
      name: 'Yellow Belt I',
      rankGroup: 'VANG',
      orderIndex: 4,
    });
    expect(service.create).toHaveBeenCalledWith({
      code: 'VANG_1',
      name: 'Yellow Belt I',
      rankGroup: 'VANG',
      orderIndex: 4,
    });

    await controller.update('1', { name: 'Renamed' });
    expect(service.update).toHaveBeenCalledWith(1, { name: 'Renamed' });

    await controller.remove('3');
    expect(service.remove).toHaveBeenCalledWith(3);
  });

  it('rejects malformed integer ids with 400', () => {
    expect(() => controller.getById('not-an-int')).toThrow(BadRequestException);
    expect(() => controller.update('0', { name: 'X' })).toThrow(BadRequestException);
    expect(() => controller.remove('1abc')).toThrow(BadRequestException);
  });

  it('delegates the belt distribution report with the caller for scoping', async () => {
    await reports.distribution(caller);
    expect(service.distribution).toHaveBeenCalledWith(caller);
  });
});
