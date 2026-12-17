import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ClassesModule } from '../classes/classes.module';
import { WardsController } from './wards.controller';
import { ClubsController } from './clubs.controller';
import { VenuesController } from './venues.controller';
import { ProvincesController } from './provinces.controller';
import { OrganizationController } from './organization.controller';
import { LookupsController } from './lookups.controller';
import { WardsService } from './wards.service';
import { ClubsService } from './clubs.service';
import { VenuesService } from './venues.service';
import { ProvincesService } from './provinces.service';
import { OrganizationService } from './organization.service';

@Module({
  imports: [AuthModule, ClassesModule],
  controllers: [
    WardsController,
    ClubsController,
    VenuesController,
    ProvincesController,
    OrganizationController,
    LookupsController,
  ],
  providers: [WardsService, ClubsService, VenuesService, ProvincesService, OrganizationService],
  exports: [WardsService, ClubsService, VenuesService, ProvincesService, OrganizationService],
})
export class OrganizationModule {}
