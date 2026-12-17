import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { MastersController } from './masters.controller';
import { InstructorsController } from './instructors.controller';
import { StaffModule } from './staff.module';
import {
  CreateInstructorDto,
  CreateMasterDto,
  UpdateInstructorDto,
  UpdateMasterDto,
} from './dto/staff.dto';

describe('Staff controllers, DTOs & module', () => {
  const caller = { id: 'u-1', role: 'ADMIN', sessionId: 's', jti: 'j' };

  it('DTO transforms collapse whitespace and map empty strings to null', () => {
    const master = plainToInstance(CreateMasterDto, {
      fullName: '  Nguyễn   Minh   An ',
      email: '  ',
      phone: '',
      address: '  12 Lê Lợi  ',
      qualification: ' ',
    });
    expect(master.fullName).toBe('Nguyễn Minh An');
    expect(master.email).toBeNull();
    expect(master.phone).toBeNull();
    expect(master.address).toBe('12 Lê Lợi');
    expect(master.qualification).toBeNull();

    const masterUpd = plainToInstance(UpdateMasterDto, {
      fullName: '  An  ',
      email: ' Master@Example.COM ',
    });
    expect(masterUpd.fullName).toBe('An');
    expect(masterUpd.email).toBe('master@example.com');

    const inst = plainToInstance(CreateInstructorDto, {
      clubId: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
      fullName: '  Trần  Quốc  Bảo ',
      email: '',
    });
    expect(inst.fullName).toBe('Trần Quốc Bảo');
    expect(inst.email).toBeNull();

    const instUpd = plainToInstance(UpdateInstructorDto, {
      fullName: ' Bảo ',
      phone: '0901234567',
    });
    expect(instUpd.fullName).toBe('Bảo');
    expect(instUpd.phone).toBe('0901234567');
  });

  it('MastersController delegates to MastersService', async () => {
    const svc = {
      list: jest.fn(),
      create: jest.fn(),
      getById: jest.fn(),
      update: jest.fn(),
      setWards: jest.fn(),
      remove: jest.fn(),
    };
    const ctrl = new MastersController(svc as never);
    await ctrl.list(caller as never, { page: 1, limit: 20 });
    await ctrl.create(caller as never, { fullName: 'Master An' });
    await ctrl.getById(caller as never, 'm-1');
    await ctrl.update(caller as never, 'm-1', { status: 'PAUSED' });
    await ctrl.setWards(caller as never, 'm-1', { wardIds: ['w-1'] });
    await ctrl.remove(caller as never, 'm-1');
    expect(svc.setWards).toHaveBeenCalledWith(caller, 'm-1', { wardIds: ['w-1'] });
    expect(svc.remove).toHaveBeenCalledWith(caller, 'm-1');
  });

  it('InstructorsController delegates to InstructorsService and loads StaffModule', async () => {
    const svc = {
      list: jest.fn(),
      create: jest.fn(),
      getById: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
    };
    const ctrl = new InstructorsController(svc as never);
    await ctrl.list(caller as never, { page: 1, limit: 20 });
    await ctrl.create(caller as never, { clubId: 'c-1', fullName: 'HLV Bảo' });
    await ctrl.getById(caller as never, 'i-1');
    await ctrl.update(caller as never, 'i-1', { status: 'PAUSED' });
    await ctrl.remove(caller as never, 'i-1');
    expect(svc.update).toHaveBeenCalledWith(caller, 'i-1', { status: 'PAUSED' });
    expect(svc.remove).toHaveBeenCalledWith(caller, 'i-1');
    expect(new StaffModule()).toBeDefined();
  });
});
