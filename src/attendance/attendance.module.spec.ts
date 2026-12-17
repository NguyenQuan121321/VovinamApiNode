import { AttendanceWorkflowController } from './attendance-workflow.controller';
import { AttendanceWorkflowService } from './attendance-workflow.service';
import { AttendanceController } from './attendance.controller';
import { AttendanceModule } from './attendance.module';
import { AttendanceService } from './attendance.service';

describe('AttendanceModule', () => {
  it('exposes the module and its members (wired into AppModule)', () => {
    expect(AttendanceModule).toBeDefined();
    expect(AttendanceService).toBeDefined();
    expect(AttendanceController).toBeDefined();
    expect(AttendanceWorkflowService).toBeDefined();
    expect(AttendanceWorkflowController).toBeDefined();
  });
});
