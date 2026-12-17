import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { ClassesController } from './classes.controller';
import {
  ClassScheduleSlotDto,
  CreateClassDto,
  CreateScheduleDto,
  ListClassesQueryDto,
  UpdateClassDto,
} from './dto/classes.dto';

const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as never;

describe('ClassesController & DTOs', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    getById: jest.fn().mockResolvedValue({ id: 'class-1' }),
    create: jest.fn().mockResolvedValue({ id: 'class-1' }),
    update: jest.fn().mockResolvedValue({ id: 'class-1' }),
    remove: jest.fn().mockResolvedValue({ id: 'class-1', deleted: true }),
    addSchedule: jest.fn().mockResolvedValue({ id: 'sched-1' }),
    removeSchedule: jest.fn().mockResolvedValue({ removed: true }),
  };
  const controller = new ClassesController(service as never);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('transforms class DTO fields and nested schedule slots', () => {
    const createDto = plainToInstance(CreateClassDto, {
      clubId: 'c-1',
      name: '  Co ban A1  ',
      instructorId: 'inst-1',
      defaultVenueId: 'v-1',
      capacity: '25',
      defaultTuition: '300000',
      scheduleSlots: [{ weekday: '1', startTime: '18:00', endTime: '19:30' }],
    });
    expect(createDto.name).toBe('Co ban A1');
    expect(createDto.capacity).toBe(25);
    expect(createDto.defaultTuition).toBe(300000);
    expect(createDto.scheduleSlots?.[0]).toBeInstanceOf(ClassScheduleSlotDto);
    expect(createDto.scheduleSlots?.[0]?.weekday).toBe(1);

    const updateDto = plainToInstance(UpdateClassDto, {
      name: '  Nang cao  ',
      capacity: '30',
      defaultTuition: '400000',
      scheduleSlots: [{ weekday: '3', startTime: '19:00', endTime: '20:30' }],
    });
    expect(updateDto.name).toBe('Nang cao');
    expect(updateDto.capacity).toBe(30);
    expect(updateDto.defaultTuition).toBe(400000);

    const legacyDto = plainToInstance(CreateScheduleDto, {
      weekday: '2',
      startTime: '18:00',
      endTime: '19:30',
      effectiveFrom: '2026-09-01',
    });
    expect(legacyDto.weekday).toBe(2);

    const queryDto = plainToInstance(ListClassesQueryDto, { page: '2', limit: '10' });
    expect(queryDto.page).toBe(2);
    expect(queryDto.limit).toBe(10);
  });

  it('delegates reads and writes to ClassesService', async () => {
    await controller.list(admin, { page: 1, limit: 20 });
    expect(service.list).toHaveBeenCalledWith(admin, { page: 1, limit: 20 });

    await controller.getById(admin, 'class-1');
    expect(service.getById).toHaveBeenCalledWith(admin, 'class-1');

    const dto = {
      clubId: 'club-1',
      name: 'White Belt A',
      instructorId: 'inst-1',
      defaultVenueId: 'venue-1',
      capacity: 25,
      defaultTuition: 300000,
    };
    await controller.create(admin, dto);
    expect(service.create).toHaveBeenCalledWith(admin, dto);

    await controller.update(admin, 'class-1', { name: 'Renamed' });
    expect(service.update).toHaveBeenCalledWith(admin, 'class-1', { name: 'Renamed' });

    await expect(controller.remove(admin, 'class-1')).resolves.toEqual({
      id: 'class-1',
      deleted: true,
    });
    expect(service.remove).toHaveBeenCalledWith(admin, 'class-1');

    await controller.addSchedule(admin, 'class-1', {
      weekday: 1,
      startTime: '18:00',
      endTime: '20:00',
      effectiveFrom: '2026-01-01',
    });
    expect(service.addSchedule).toHaveBeenCalledWith(admin, 'class-1', {
      weekday: 1,
      startTime: '18:00',
      endTime: '20:00',
      effectiveFrom: '2026-01-01',
    });

    await expect(controller.removeSchedule(admin, 'class-1', 'sched-1')).resolves.toEqual({
      removed: true,
    });
    expect(service.removeSchedule).toHaveBeenCalledWith(admin, 'class-1', 'sched-1');
  });
});
