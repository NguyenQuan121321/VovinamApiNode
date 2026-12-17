import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { SchedulesController } from './schedules.controller';
import { CreateTrainingScheduleDto, SyncClubSchedulesDto } from './dto/schedules.dto';

const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as never;

describe('SchedulesController & DTOs', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    create: jest.fn().mockResolvedValue({ id: 'sch-1' }),
    getById: jest.fn().mockResolvedValue({ id: 'sch-1' }),
    update: jest.fn().mockResolvedValue({ id: 'sch-1' }),
    remove: jest.fn().mockResolvedValue({ id: 'sch-1', deleted: true }),
  };
  const controller = new SchedulesController(service as never);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('transforms numeric schedule DTO fields', () => {
    const createDto = plainToInstance(CreateTrainingScheduleDto, {
      classId: 'class-1',
      sessionDate: '2026-12-21',
      startTime: '18:00',
      endTime: '19:30',
      repeatWeeks: '4',
    });
    expect(createDto.repeatWeeks).toBe(4);

    const syncDto = plainToInstance(SyncClubSchedulesDto, { weeks: '6' });
    expect(syncDto.weeks).toBe(6);
  });

  it('delegates all schedule operations to SchedulesService', async () => {
    await controller.list(admin, { page: 1, limit: 20 });
    expect(service.list).toHaveBeenCalledWith(admin, { page: 1, limit: 20 });

    const dto = {
      classId: 'class-1',
      sessionDate: '2026-12-21',
      startTime: '18:00',
      endTime: '19:30',
    };
    await controller.create(admin, dto);
    expect(service.create).toHaveBeenCalledWith(admin, dto);

    await controller.getById(admin, 'sch-1');
    expect(service.getById).toHaveBeenCalledWith(admin, 'sch-1');

    await controller.update(admin, 'sch-1', { startTime: '18:30', endTime: '20:00' });
    expect(service.update).toHaveBeenCalledWith(admin, 'sch-1', {
      startTime: '18:30',
      endTime: '20:00',
    });

    await controller.remove(admin, 'sch-1');
    expect(service.remove).toHaveBeenCalledWith(admin, 'sch-1');
  });
});
