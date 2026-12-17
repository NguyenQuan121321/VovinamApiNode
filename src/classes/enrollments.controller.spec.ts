import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { EnrollmentsController } from './enrollments.controller';
import { CancelEnrollmentQueryDto } from './dto/enrollments.dto';

const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as never;

describe('EnrollmentsController & DTOs', () => {
  const service = {
    create: jest.fn().mockResolvedValue({ id: 'e-1' }),
    list: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    getById: jest.fn().mockResolvedValue({ id: 'e-1' }),
    update: jest.fn().mockResolvedValue({ id: 'e-1' }),
    cancel: jest.fn().mockResolvedValue({ id: 'e-1', status: 'CANCELLED' }),
    batchTransfer: jest
      .fn()
      .mockResolvedValue({ updated: 1, skipped: 0, failedIds: [], errors: {} }),
  };
  const controller = new EnrollmentsController(service as never);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('trims cancel reason query parameter', () => {
    const query = plainToInstance(CancelEnrollmentQueryDto, { reason: '  Switched class  ' });
    expect(query.reason).toBe('Switched class');
  });

  it('delegates enrollment operations to EnrollmentsService', async () => {
    await controller.create(admin, {
      studentId: 'sp-1',
      classId: 'class-1',
      joinedOn: '2026-12-20',
    });
    expect(service.create).toHaveBeenCalledWith(admin, {
      studentId: 'sp-1',
      classId: 'class-1',
      joinedOn: '2026-12-20',
    });

    await controller.list(admin, { page: 1, limit: 20, classId: 'class-1' });
    expect(service.list).toHaveBeenCalledWith(admin, { page: 1, limit: 20, classId: 'class-1' });

    await controller.getById(admin, 'e-1');
    expect(service.getById).toHaveBeenCalledWith(admin, 'e-1');

    await controller.update(admin, 'e-1', { leftOn: '2026-12-30' });
    expect(service.update).toHaveBeenCalledWith(admin, 'e-1', { leftOn: '2026-12-30' });

    await controller.cancel(admin, 'e-1', { reason: 'Changed mind' });
    expect(service.cancel).toHaveBeenCalledWith(admin, 'e-1', 'Changed mind');

    await controller.batchTransfer(admin, {
      targetClassId: 'class-2',
      ids: ['e-1'],
      effectiveDate: '2026-12-25',
    });
    expect(service.batchTransfer).toHaveBeenCalledWith(admin, {
      targetClassId: 'class-2',
      ids: ['e-1'],
      effectiveDate: '2026-12-25',
    });
  });
});
