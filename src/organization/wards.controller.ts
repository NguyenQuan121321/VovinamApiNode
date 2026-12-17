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
import { RolesGuard } from '../auth/guards/roles.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { WardsService } from './wards.service';
import { CreateWardDto, ListWardsQueryDto, UpdateWardDto } from './dto/organization.dto';

@ApiTags('Wards')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Controller('wards')
export class WardsController {
  constructor(private readonly wards: WardsService) {}

  @Get()
  @RequirePermission('wards', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListWardsQueryDto) {
    return this.wards.list(caller, query);
  }

  @Post()
  @Roles('ADMIN')
  @RequirePermission('wards', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateWardDto) {
    return this.wards.create(caller, dto);
  }

  @Get(':id')
  @RequirePermission('wards', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.wards.getById(caller, id);
  }

  @Patch(':id')
  @Roles('ADMIN')
  @RequirePermission('wards', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateWardDto,
  ) {
    return this.wards.update(caller, id, dto);
  }

  @Delete(':id')
  @Roles('ADMIN')
  @RequirePermission('wards', 'D')
  remove(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.wards.remove(caller, id);
  }
}
