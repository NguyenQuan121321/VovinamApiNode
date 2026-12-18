import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import {
  CreateSystemSettingDto,
  ListSettingsQueryDto,
  UpdateSystemSettingDto,
} from './dto/settings.dto';
import { SettingsService } from './settings.service';

@ApiTags('Settings')
@Controller('settings')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles('ADMIN')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @RequirePermission('settings', 'V')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListSettingsQueryDto) {
    return this.settings.list(user, query);
  }

  @Post()
  @RequirePermission('settings', 'C')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateSystemSettingDto) {
    return this.settings.create(user, dto);
  }

  @Get(':id')
  @RequirePermission('settings', 'V')
  getById(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.settings.getById(user, id);
  }

  @Patch(':id')
  @RequirePermission('settings', 'E')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateSystemSettingDto,
  ) {
    return this.settings.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermission('settings', 'D')
  @HttpCode(200)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.settings.remove(user, id);
  }
}
