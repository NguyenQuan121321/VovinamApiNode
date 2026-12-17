import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequireGlobalRoleAdmin, RequirePermission } from '../auth/guards/permissions.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { PermissionsService } from './permissions.service';
import { UpdatePermissionsDto } from './dto/rbac.dto';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('permissions')
export class PermissionsController {
  constructor(private readonly permissions: PermissionsService) {}

  @Get()
  getMatrix(@CurrentUser() caller: AuthenticatedUser) {
    return this.permissions.getForCaller(caller);
  }

  @Patch()
  @RequirePermission('roles', 'E')
  @RequireGlobalRoleAdmin()
  updateMatrix(@CurrentUser() caller: AuthenticatedUser, @Body() dto: UpdatePermissionsDto) {
    return this.permissions.updateMatrix(caller, dto.matrix);
  }
}
