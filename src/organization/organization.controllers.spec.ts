import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { WardsController } from './wards.controller';
import { ClubsController } from './clubs.controller';
import { VenuesController } from './venues.controller';
import { ProvincesController } from './provinces.controller';
import { OrganizationController } from './organization.controller';
import { LookupsController } from './lookups.controller';
import { OrganizationModule } from './organization.module';
import {
  CreateClubDto,
  CreateVenueDto,
  CreateWardDto,
  ScheduleSlotDto,
  UpdateClubDto,
  UpdateVenueDto,
  UpdateWardDto,
} from './dto/organization.dto';

describe('Organization controllers, DTOs & module', () => {
  const caller = { id: 'u-1', role: 'ADMIN', sessionId: 's', jti: 'j' };

  it('DTO transforms normalize whitespace and nested schedule slots', () => {
    const ward = plainToInstance(CreateWardDto, { name: '  Phường   1 ', address: '  12 Lê Lợi ' });
    expect(ward.name).toBe('Phường 1');
    expect(ward.address).toBe('12 Lê Lợi');

    const wardUpd = plainToInstance(UpdateWardDto, { name: '  Phường   2 ', address: '  45  ' });
    expect(wardUpd.name).toBe('Phường 2');
    expect(wardUpd.address).toBe('45');

    const club = plainToInstance(CreateClubDto, {
      wardId: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
      name: '  CLB   A ',
      address: '  10   Võ Đạo ',
      monthlyTuition: '300000',
      scheduleSlots: [{ weekday: '1', startTime: '18:00', endTime: '19:30' }],
    });
    expect(club.monthlyTuition).toBe(300000);
    expect(club.scheduleSlots?.[0]).toBeInstanceOf(ScheduleSlotDto);
    expect(club.scheduleSlots?.[0]?.weekday).toBe(1);

    const clubUpd = plainToInstance(UpdateClubDto, {
      name: '  CLB  B ',
      address: '  20  St ',
      monthlyTuition: '400000',
      scheduleSlots: [{ weekday: '2', startTime: '18:00', endTime: '19:30' }],
    });
    expect(clubUpd.monthlyTuition).toBe(400000);
    expect(clubUpd.scheduleSlots?.[0]?.weekday).toBe(2);

    const venue = plainToInstance(CreateVenueDto, {
      name: '  Sân   1 ',
      locationKey: ' SAN-1 ',
      address: ' 123 ',
    });
    expect(venue.name).toBe('Sân 1');
    expect(venue.locationKey).toBe('SAN-1');

    const venueUpd = plainToInstance(UpdateVenueDto, {
      name: '  Sân   2 ',
      locationKey: ' SAN-2 ',
      address: ' 456 ',
    });
    expect(venueUpd.name).toBe('Sân 2');
    expect(venueUpd.locationKey).toBe('SAN-2');
  });

  it('WardsController delegates to WardsService', async () => {
    const svc = {
      list: jest.fn(),
      create: jest.fn(),
      getById: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
    };
    const ctrl = new WardsController(svc as never);
    await ctrl.list(caller as never, { page: 1, limit: 20 });
    await ctrl.create(caller as never, { name: 'Phường 1' });
    await ctrl.getById(caller as never, 'w-1');
    await ctrl.update(caller as never, 'w-1', { name: 'Phường 2' });
    await ctrl.remove(caller as never, 'w-1');
    expect(svc.list).toHaveBeenCalledWith(caller, { page: 1, limit: 20 });
    expect(svc.create).toHaveBeenCalledWith(caller, { name: 'Phường 1' });
    expect(svc.getById).toHaveBeenCalledWith(caller, 'w-1');
    expect(svc.update).toHaveBeenCalledWith(caller, 'w-1', { name: 'Phường 2' });
    expect(svc.remove).toHaveBeenCalledWith(caller, 'w-1');
  });

  it('ClubsController delegates to ClubsService and SchedulesService', async () => {
    const svc = {
      list: jest.fn(),
      create: jest.fn(),
      getById: jest.fn(),
      update: jest.fn(),
      replace: jest.fn(),
      remove: jest.fn(),
      assignInstructor: jest.fn(),
      unassignInstructor: jest.fn(),
    };
    const schedulesSvc = {
      syncClubSchedules: jest.fn(),
    };
    const ctrl = new ClubsController(svc as never, schedulesSvc as never);
    await ctrl.list(caller as never, { page: 1, limit: 20 });
    await ctrl.create(caller as never, { wardId: 'w-1', name: 'CLB A', address: '123 Street' });
    await ctrl.getById(caller as never, 'c-1');
    await ctrl.update(caller as never, 'c-1', { name: 'CLB B' });
    await ctrl.replace(caller as never, 'c-1', {
      wardId: 'w-1',
      name: 'CLB C',
      address: '12 Võ Đạo',
    });
    expect(svc.replace).toHaveBeenCalledWith(caller, 'c-1', {
      wardId: 'w-1',
      name: 'CLB C',
      address: '12 Võ Đạo',
    });
    await ctrl.remove(caller as never, 'c-1');
    await ctrl.assignInstructor(caller as never, 'c-1', { instructorId: 'i-1' });
    await ctrl.unassignInstructor(caller as never, 'c-1', 'i-1');
    await ctrl.syncSchedules(caller as never, 'c-1', { weeks: 4, startDate: '2026-12-21' });
    expect(svc.assignInstructor).toHaveBeenCalledWith(caller, 'c-1', { instructorId: 'i-1' });
    expect(svc.unassignInstructor).toHaveBeenCalledWith(caller, 'c-1', 'i-1');
    expect(schedulesSvc.syncClubSchedules).toHaveBeenCalledWith(caller, 'c-1', {
      weeks: 4,
      startDate: '2026-12-21',
    });
  });

  it('Venues, Provinces, Organization, Lookups controllers and module delegate cleanly', async () => {
    const venuesSvc = {
      list: jest.fn(),
      create: jest.fn(),
      getById: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
    };
    const provincesSvc = { list: jest.fn() };
    const orgSvc = { getNavigation: jest.fn(), getLookups: jest.fn() };

    const venuesCtrl = new VenuesController(venuesSvc as never);
    const provincesCtrl = new ProvincesController(provincesSvc as never);
    const orgCtrl = new OrganizationController(orgSvc as never);
    const lookupsCtrl = new LookupsController(orgSvc as never);

    await venuesCtrl.list(caller as never, { page: 1, limit: 20 });
    await venuesCtrl.create(caller as never, { name: 'Sân 1' });
    await venuesCtrl.getById(caller as never, 'v-1');
    await venuesCtrl.update(caller as never, 'v-1', { name: 'Sân 2' });
    await venuesCtrl.remove(caller as never, 'v-1');
    await provincesCtrl.list(caller as never, { page: 1, limit: 20 });
    await orgCtrl.navigation(caller as never);
    await lookupsCtrl.getLookups(caller as never);

    expect(venuesSvc.remove).toHaveBeenCalledWith(caller, 'v-1');
    expect(provincesSvc.list).toHaveBeenCalledWith(caller, { page: 1, limit: 20 });
    expect(orgSvc.getNavigation).toHaveBeenCalledWith(caller);
    expect(orgSvc.getLookups).toHaveBeenCalledWith(caller);
    expect(new OrganizationModule()).toBeDefined();
  });
});
