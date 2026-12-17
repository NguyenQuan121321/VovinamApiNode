import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { AttendanceWorkflowController } from './attendance-workflow.controller';

describe('AttendanceWorkflowController', () => {
  const workflow = {
    listDates: jest.fn().mockResolvedValue({ dates: [], items: [] }),
    listSessions: jest.fn().mockResolvedValue({ date: '2026-09-22', items: [], total: 0 }),
    getSessionRoster: jest.fn().mockResolvedValue({ scheduleId: 'sch-1' }),
    markPresent: jest.fn().mockResolvedValue({ scheduleId: 'sch-1', items: [] }),
    undoMark: jest.fn().mockResolvedValue({ entry: {}, change: {} }),
    closeSession: jest.fn().mockResolvedValue({ scheduleId: 'sch-1', status: 'CLOSED' }),
    correctEntry: jest.fn().mockResolvedValue({ entry: {}, change: {} }),
    requestUnlock: jest.fn().mockResolvedValue({ id: 'ur-1', status: 'PENDING' }),
    reviewUnlock: jest.fn().mockResolvedValue({ sessionStatus: 'OPEN' }),
  };
  const controller = new AttendanceWorkflowController(workflow as never);
  const caller = {
    id: 'u-1',
    role: 'ADMIN',
    roleId: 'role-1',
    managesGlobalRoles: true,
    sessionId: 's',
    jti: 'j',
  } as AuthenticatedUser;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates all workflow endpoints to AttendanceWorkflowService', async () => {
    await controller.listDates(caller, { month: '2026-09' });
    expect(workflow.listDates).toHaveBeenCalledWith(caller, { month: '2026-09' });

    await controller.listSessions(caller, { date: '2026-09-22' });
    expect(workflow.listSessions).toHaveBeenCalledWith(caller, { date: '2026-09-22' });

    await controller.getSessionRoster(caller, 'sch-1');
    expect(workflow.getSessionRoster).toHaveBeenCalledWith(caller, 'sch-1');

    await controller.markPresent(caller, 'sch-1', { studentIds: ['sp-1'], status: 'PRESENT' });
    expect(workflow.markPresent).toHaveBeenCalledWith(caller, 'sch-1', {
      studentIds: ['sp-1'],
      status: 'PRESENT',
    });

    await controller.undoMark(caller, 'sch-1', { studentId: 'sp-1', reason: 'Wrong student' });
    expect(workflow.undoMark).toHaveBeenCalledWith(caller, 'sch-1', {
      studentId: 'sp-1',
      reason: 'Wrong student',
    });

    await controller.closeSession(caller, 'sch-1', { confirm: true });
    expect(workflow.closeSession).toHaveBeenCalledWith(caller, 'sch-1', { confirm: true });

    await controller.correctEntry(caller, 'sch-1', {
      studentId: 'sp-1',
      status: 'EXCUSED',
      reason: 'Approved leave',
    });
    expect(workflow.correctEntry).toHaveBeenCalledWith(caller, 'sch-1', {
      studentId: 'sp-1',
      status: 'EXCUSED',
      reason: 'Approved leave',
    });

    await controller.requestUnlock(caller, 'sch-1', { reason: 'Late entry' });
    expect(workflow.requestUnlock).toHaveBeenCalledWith(caller, 'sch-1', { reason: 'Late entry' });

    await controller.reviewUnlock(caller, 'sch-1', { decision: 'APPROVED', reason: 'OK' });
    expect(workflow.reviewUnlock).toHaveBeenCalledWith(caller, 'sch-1', {
      decision: 'APPROVED',
      reason: 'OK',
    });
  });
});
