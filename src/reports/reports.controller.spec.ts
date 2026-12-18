import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ReportsController } from './reports.controller';

describe('ReportsController', () => {
  const reports = {
    getDashboard: jest.fn().mockResolvedValue({}),
    getOverview: jest.fn().mockResolvedValue({}),
    getStudentReport: jest.fn().mockResolvedValue({}),
    getAttendanceReport: jest.fn().mockResolvedValue({}),
    getTuitionReport: jest.fn().mockResolvedValue({}),
    getPromotionReport: jest.fn().mockResolvedValue({}),
    getStudentReportCharts: jest.fn().mockResolvedValue({}),
    getAttendanceReportCharts: jest.fn().mockResolvedValue({}),
    getTuitionReportCharts: jest.fn().mockResolvedValue({}),
    getPromotionReportCharts: jest.fn().mockResolvedValue({}),
  };
  const controller = new ReportsController(reports as never);
  const caller: AuthenticatedUser = { id: 'a-1', role: 'ADMIN', sessionId: 's', jti: 'j' };

  beforeEach(() => jest.clearAllMocks());

  it('delegates dashboard, overview alias, and all domain reports/charts', async () => {
    await controller.getDashboard(caller);
    expect(reports.getDashboard).toHaveBeenCalledWith(caller);

    await controller.getReportsOverview(caller, { month: '2026-12' });
    await controller.getOverview(caller, { month: '2026-12' });
    expect(reports.getOverview).toHaveBeenCalledTimes(2);

    await controller.getStudentReport(caller, {});
    await controller.getAttendanceReport(caller, {});
    await controller.getTuitionReport(caller, {});
    await controller.getPromotionReport(caller, {});
    await controller.getStudentReportCharts(caller, {});
    await controller.getAttendanceReportCharts(caller, {});
    await controller.getTuitionReportCharts(caller, {});
    await controller.getPromotionReportCharts(caller, {});

    expect(reports.getStudentReport).toHaveBeenCalledTimes(1);
    expect(reports.getAttendanceReport).toHaveBeenCalledTimes(1);
    expect(reports.getTuitionReport).toHaveBeenCalledTimes(1);
    expect(reports.getPromotionReport).toHaveBeenCalledTimes(1);
    expect(reports.getStudentReportCharts).toHaveBeenCalledTimes(1);
    expect(reports.getAttendanceReportCharts).toHaveBeenCalledTimes(1);
    expect(reports.getTuitionReportCharts).toHaveBeenCalledTimes(1);
    expect(reports.getPromotionReportCharts).toHaveBeenCalledTimes(1);
  });
});
