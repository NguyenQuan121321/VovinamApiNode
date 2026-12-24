import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { StudentsController } from './students.controller';
import {
  CreateStudentDto,
  UnlinkStudentParentQueryDto,
  UpdateOwnStudentDto,
  UpdateStudentDto,
} from './dto/students.dto';

describe('StudentsController & DTOs', () => {
  const service = {
    myProfile: jest.fn().mockResolvedValue({ id: 'sp-1' }),
    updateOwn: jest.fn().mockResolvedValue({ id: 'sp-1' }),
    list: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    create: jest.fn().mockResolvedValue({ id: 'sp-1' }),
    getById: jest.fn().mockResolvedValue({ id: 'sp-1' }),
    update: jest.fn().mockResolvedValue({ id: 'sp-1' }),
    softDelete: jest.fn().mockResolvedValue({ deleted: true }),
    regenerateInviteCode: jest.fn().mockResolvedValue({ inviteCode: 'ABCD2345' }),
    listParents: jest.fn().mockResolvedValue([]),
    unlinkParent: jest
      .fn()
      .mockResolvedValue({ unlinked: true, studentId: 'sp-1', parentUserId: 'p-1' }),
  };
  const controller = new StudentsController(service as never);
  const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as never;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('normalizes empty strings and numeric fields on student DTOs', () => {
    const createDto = plainToInstance(CreateStudentDto, {
      fullName: '  Nguyen Van A  ',
      dob: '2008-05-14',
      gender: 'MALE',
      email: '   ',
      rankId: '2',
      currentBeltRankId: '2',
    });
    expect(createDto.fullName).toBe('Nguyen Van A');
    expect(createDto.email).toBeUndefined();
    expect(createDto.rankId).toBe(2);

    const updateDto = plainToInstance(UpdateStudentDto, { email: '  ', phone: '  ' });
    expect(updateDto.email).toBeNull();
    expect(updateDto.phone).toBeNull();

    const ownDto = plainToInstance(UpdateOwnStudentDto, {
      parentName: '  ',
      address: '  12 Le Loi ',
    });
    expect(ownDto.parentName).toBeNull();
    expect(ownDto.address).toBe('12 Le Loi');

    const unlinkQueryEmpty = plainToInstance(UnlinkStudentParentQueryDto, { reason: '   ' });
    expect(unlinkQueryEmpty.reason).toBeUndefined();
    const unlinkQuery = plainToInstance(UnlinkStudentParentQueryDto, {
      reason: '  Custody update  ',
    });
    expect(unlinkQuery.reason).toBe('Custody update');
  });

  it('delegates every student operation to the service', async () => {
    await controller.me(admin);
    expect(service.myProfile).toHaveBeenCalledWith(admin);

    await controller.updateOwn(admin, { phone: '0901' });
    expect(service.updateOwn).toHaveBeenCalledWith(admin, { phone: '0901' });

    await controller.list(admin, { page: 1, limit: 20 });
    expect(service.list).toHaveBeenCalledWith(admin, { page: 1, limit: 20 });

    await controller.create(admin, { fullName: 'X', dob: '2010-01-01', gender: 'MALE' });
    expect(service.create).toHaveBeenCalled();

    await controller.getById(admin, 'sp-1');
    expect(service.getById).toHaveBeenCalledWith(admin, 'sp-1');

    await controller.update(admin, 'sp-1', { status: 'ACTIVE' });
    expect(service.update).toHaveBeenCalledWith(admin, 'sp-1', { status: 'ACTIVE' });

    await controller.softDelete(admin, 'sp-1');
    expect(service.softDelete).toHaveBeenCalledWith(admin, 'sp-1');

    await controller.regenerateInviteCode(admin, 'sp-1');
    expect(service.regenerateInviteCode).toHaveBeenCalledWith(admin, 'sp-1');

    await controller.listParents(admin, 'sp-1');
    expect(service.listParents).toHaveBeenCalledWith(admin, 'sp-1');

    await controller.unlinkParent(admin, 'sp-1', 'p-1', { reason: 'Moved away' });
    expect(service.unlinkParent).toHaveBeenCalledWith(admin, 'sp-1', 'p-1', 'Moved away');
  });
});
