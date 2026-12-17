import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { AttendanceController } from './attendance.controller';

describe('AttendanceController', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    getById: jest.fn().mockResolvedValue({ id: 'entry-1' }),
    summary: jest.fn().mockResolvedValue({ total: 0 }),
    history: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    monthlyReport: jest.fn().mockResolvedValue([]),
  };
  const controller = new AttendanceController(service as never);
  const user = {
    id: 'u-1',
    role: 'INSTRUCTOR',
    roleId: 'role-1',
    managesGlobalRoles: false,
    sessionId: 's',
    jti: 'j',
  } as AuthenticatedUser;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates list, detail, summary, history, and monthly report to AttendanceService', async () => {
    await controller.list(user, { page: 1, limit: 20, status: 'PRESENT' });
    expect(service.list).toHaveBeenCalledWith(user, { page: 1, limit: 20, status: 'PRESENT' });

    await controller.getById(user, 'entry-1');
    expect(service.getById).toHaveBeenCalledWith(user, 'entry-1');

    await controller.summary(user, { studentId: 'sp-1', month: '2026-09' });
    expect(service.summary).toHaveBeenCalledWith(user, { studentId: 'sp-1', month: '2026-09' });

    await controller.history(user, 'sp-1', { from: '2026-09-01', page: 1, limit: 20 });
    expect(service.history).toHaveBeenCalledWith(user, 'sp-1', {
      from: '2026-09-01',
      page: 1,
      limit: 20,
    });

    await controller.monthlyReport(user, { month: '2026-09' });
    expect(service.monthlyReport).toHaveBeenCalledWith(user, 9, 2026);
  });
});
