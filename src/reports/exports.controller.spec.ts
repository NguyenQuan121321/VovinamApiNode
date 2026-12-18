import { StreamableFile } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ExportsController } from './exports.controller';

describe('ExportsController', () => {
  it('streams the xlsx buffer from ExportsService', async () => {
    const buf = Buffer.from('PK');
    const exportsService = { exportSystem: jest.fn().mockResolvedValue(buf) };
    const controller = new ExportsController(exportsService as never);
    const caller: AuthenticatedUser = { id: 'a-1', role: 'ADMIN', sessionId: 's', jti: 'j' };

    const result = await controller.exportSystem(caller, { month: '2026-12' });
    expect(result).toBeInstanceOf(StreamableFile);
    expect(exportsService.exportSystem).toHaveBeenCalledWith(caller, { month: '2026-12' });
  });
});
