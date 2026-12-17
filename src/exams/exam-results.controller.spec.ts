import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ExamResultsController } from './exam-results.controller';

describe('ExamResultsController', () => {
  const service = {
    getTemplateCsv: jest.fn().mockReturnValue('\uFEFFstudentCode,...'),
    importResults: jest.fn().mockResolvedValue({ createdCount: 1 }),
    list: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    getById: jest.fn().mockResolvedValue({ id: 'res-1' }),
    create: jest.fn().mockResolvedValue({ id: 'res-1' }),
    update: jest.fn().mockResolvedValue({ id: 'res-1' }),
    remove: jest.fn().mockResolvedValue({ id: 'res-1', deleted: true }),
    approve: jest.fn().mockResolvedValue({ id: 'res-1', status: 'PASS' }),
    reject: jest.fn().mockResolvedValue({ id: 'res-1', status: 'REJECTED' }),
  };
  const controller = new ExamResultsController(service as never);
  const caller = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates template download, import, CRUD, and approve/reject', async () => {
    expect(controller.downloadTemplate()).toContain('studentCode');

    await controller.importResults(caller, { examId: 'ex-1', csv: 'a,b' });
    expect(service.importResults).toHaveBeenCalledWith(caller, { examId: 'ex-1', csv: 'a,b' });

    await controller.list(caller, { page: 1, limit: 20 });
    expect(service.list).toHaveBeenCalledWith(caller, { page: 1, limit: 20 });

    await controller.getById(caller, 'res-1');
    expect(service.getById).toHaveBeenCalledWith(caller, 'res-1');

    const createDto = {
      examId: 'ex-1',
      studentId: 'sp-1',
      classId: 'cls-1',
      quyenScore: 8,
      theoryFitnessScore: 8,
      basicScore: 8,
      sparringScore: 8,
    };
    await controller.create(caller, createDto);
    expect(service.create).toHaveBeenCalledWith(caller, createDto);

    await controller.update(caller, 'res-1', { sparringScore: 9 });
    expect(service.update).toHaveBeenCalledWith(caller, 'res-1', { sparringScore: 9 });

    await controller.remove(caller, 'res-1');
    expect(service.remove).toHaveBeenCalledWith(caller, 'res-1');

    await controller.approve(caller, 'res-1', { outcome: 'PASS', expectedVersion: 1 });
    expect(service.approve).toHaveBeenCalledWith(caller, 'res-1', {
      outcome: 'PASS',
      expectedVersion: 1,
    });

    await controller.reject(caller, 'res-1', { expectedVersion: 1, reason: 'Invalid' });
    expect(service.reject).toHaveBeenCalledWith(caller, 'res-1', {
      expectedVersion: 1,
      reason: 'Invalid',
    });
  });
});
