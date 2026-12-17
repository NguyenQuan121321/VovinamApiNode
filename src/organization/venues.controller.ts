import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { VenuesService } from './venues.service';
import { CreateVenueDto, ListVenuesQueryDto, UpdateVenueDto } from './dto/organization.dto';

@ApiTags('Venues')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('venues')
export class VenuesController {
  constructor(private readonly venues: VenuesService) {}

  @Get()
  @RequirePermission('venues', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListVenuesQueryDto) {
    return this.venues.list(caller, query);
  }

  @Post()
  @RequirePermission('venues', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateVenueDto) {
    return this.venues.create(caller, dto);
  }

  @Get(':id')
  @RequirePermission('venues', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.venues.getById(caller, id);
  }

  @Patch(':id')
  @RequirePermission('venues', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateVenueDto,
  ) {
    return this.venues.update(caller, id, dto);
  }

  @Delete(':id')
  @RequirePermission('venues', 'D')
  remove(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.venues.remove(caller, id);
  }
}
