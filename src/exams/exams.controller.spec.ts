import { ExamsController } from './exams.controller';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';

describe('ExamsController', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    getById: jest.fn().mockResolvedValue({ id: 'exam-1' }),
    create: jest.fn().mockResolvedValue({ id: 'exam-1' }),
    update: jest.fn().mockResolvedValue({ id: 'exam-1' }),
    remove: jest.fn().mockResolvedValue({ id: 'exam-1', deleted: true }),
    approveExam: jest.fn().mockResolvedValue({ id: 'exam-1', approvalStatus: 'APPROVED' }),
    rejectExam: jest.fn().mockResolvedValue({ id: 'exam-1', approvalStatus: 'REJECTED' }),
    listCandidates: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    addCandidates: jest.fn().mockResolvedValue({ addedCount: 1 }),
    reviewCandidates: jest.fn().mockResolvedValue({ updatedCount: 1 }),
    sendFees: jest.fn().mockResolvedValue({ createdCount: 1 }),
    complete: jest.fn().mockResolvedValue({ id: 'exam-1', status: 'COMPLETED' }),
    lockResults: jest.fn().mockResolvedValue({ id: 'exam-1', resultsLocked: true }),
    unlockResults: jest.fn().mockResolvedValue({ id: 'exam-1', resultsLocked: false }),
    register: jest.fn().mockResolvedValue({ id: 'reg-1' }),
    listStudentRegistrations: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    recordResult: jest.fn().mockResolvedValue({ id: 'reg-1', status: 'RESULT_PASS' }),
  };
  const controller = new ExamsController(service as never);
  const user = {
    id: 'u-1',
    role: 'ADMIN',
    sessionId: 's',
    jti: 'j',
  } as AuthenticatedUser;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates exam CRUD, approval, candidate workflow, fees, completion, and lock/unlock', async () => {
    await controller.list(user, { page: 1, limit: 20 });
    expect(service.list).toHaveBeenCalledWith(user, { page: 1, limit: 20 });

    await controller.getById(user, 'exam-1');
    expect(service.getById).toHaveBeenCalledWith(user, 'exam-1');

    const createDto = {
      title: 'Grading',
      examDate: '2026-03-20',
      targetRankId: 4,
      feeAmount: 300000,
      registrationDeadline: '2026-03-01',
    };
    await controller.create(user, createDto);
    expect(service.create).toHaveBeenCalledWith(user, createDto);

    await controller.update(user, 'exam-1', { status: 'OPEN' });
    expect(service.update).toHaveBeenCalledWith(user, 'exam-1', { status: 'OPEN' });

    await controller.remove(user, 'exam-1');
    expect(service.remove).toHaveBeenCalledWith(user, 'exam-1');

    await controller.approveExam(user, 'exam-1', { expectedVersion: 1 });
    expect(service.approveExam).toHaveBeenCalledWith(user, 'exam-1', { expectedVersion: 1 });

    await controller.rejectExam(user, 'exam-1', { expectedVersion: 1, reason: 'No' });
    expect(service.rejectExam).toHaveBeenCalledWith(user, 'exam-1', {
      expectedVersion: 1,
      reason: 'No',
    });

    await controller.listCandidates(user, 'exam-1', { page: 1, limit: 20 });
    expect(service.listCandidates).toHaveBeenCalledWith(user, 'exam-1', { page: 1, limit: 20 });

    await controller.addCandidates(user, 'exam-1', { studentIds: ['sp-1'] });
    expect(service.addCandidates).toHaveBeenCalledWith(user, 'exam-1', { studentIds: ['sp-1'] });

    await controller.reviewCandidates(user, 'exam-1', {
      candidateIds: ['cand-1'],
      decision: 'APPROVED',
    });
    expect(service.reviewCandidates).toHaveBeenCalledWith(user, 'exam-1', {
      candidateIds: ['cand-1'],
      decision: 'APPROVED',
    });

    await controller.sendFees(user, 'exam-1');
    expect(service.sendFees).toHaveBeenCalledWith(user, 'exam-1');

    await controller.complete(user, 'exam-1');
    expect(service.complete).toHaveBeenCalledWith(user, 'exam-1');

    await controller.lockResults(user, 'exam-1');
    expect(service.lockResults).toHaveBeenCalledWith(user, 'exam-1');

    await controller.unlockResults(user, 'exam-1', { reason: 'Appeal' });
    expect(service.unlockResults).toHaveBeenCalledWith(user, 'exam-1', { reason: 'Appeal' });
  });

  it('delegates legacy v3 registration and result recording with the caller identity', async () => {
    await controller.register(user, 'exam-1', { studentId: 'sp-1' });
    expect(service.register).toHaveBeenCalledWith(user, 'exam-1', { studentId: 'sp-1' });

    await controller.listStudentRegistrations(user, { studentId: 'sp-1', page: 1, limit: 20 });
    expect(service.listStudentRegistrations).toHaveBeenCalledWith(user, 'sp-1', {
      studentId: 'sp-1',
      page: 1,
      limit: 20,
    });

    await controller.recordResult(user, 'reg-1', { status: 'RESULT_PASS' });
    expect(service.recordResult).toHaveBeenCalledWith(user, 'reg-1', { status: 'RESULT_PASS' });
  });
});
