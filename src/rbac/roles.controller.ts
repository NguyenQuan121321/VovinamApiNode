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
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequireGlobalRoleAdmin, RequirePermission } from '../auth/guards/permissions.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { RolesService } from './roles.service';
import { CreateRoleDto, ListRolesQueryDto, UpdateRoleDto } from './dto/rbac.dto';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequirePermission('roles', 'V')
  list(@Query() query: ListRolesQueryDto) {
    return this.roles.list(query);
  }

  @Get(':id')
  @RequirePermission('roles', 'V')
  getById(@Param('id', ParseUuidPipe) id: string) {
    return this.roles.getById(id);
  }

  @Post()
  @RequirePermission('roles', 'C')
  @RequireGlobalRoleAdmin()
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateRoleDto) {
    return this.roles.create(caller, dto);
  }

  @Patch(':id')
  @RequirePermission('roles', 'E')
  @RequireGlobalRoleAdmin()
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateRoleDto,
  ) {
    return this.roles.update(caller, id, dto);
  }

  @Delete(':id')
  @RequirePermission('roles', 'D')
  @RequireGlobalRoleAdmin()
  remove(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.roles.remove(caller, id);
  }
}
