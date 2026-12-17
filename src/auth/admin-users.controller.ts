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
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { PermissionsGuard } from './guards/permissions.guard';
import { RequirePermission } from './guards/permissions.decorator';
import { Roles } from './guards/roles.decorator';
import { CurrentUser } from './guards/current-user.decorator';
import type { AuthenticatedUser } from './guards/authenticated-request';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { AdminUsersService } from './admin-users.service';
import {
  CreateUserDto,
  ListAuditLogQueryDto,
  ListUsersQueryDto,
  UpdateUserDto,
} from './dto/users.dto';

/**
 * Admin backoffice for user accounts (UC-09.01..UC-09.16) and the system-wide
 * audit trail. User routes enforce DB role_permissions via PermissionsGuard and
 * hierarchical scoping via ScopeService; audit-log stays ADMIN-gated until
 * V20-08 builds /audit.
 */
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Controller()
export class AdminUsersController {
  constructor(private readonly adminUsers: AdminUsersService) {}

  @Get('users')
  @RequirePermission('users', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListUsersQueryDto) {
    return this.adminUsers.list(caller, query);
  }

  @Get('users/:id')
  @RequirePermission('users', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.adminUsers.getById(caller, id);
  }

  @Post('users')
  @RequirePermission('users', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateUserDto) {
    return this.adminUsers.create(caller, dto);
  }

  @Patch('users/:id')
  @RequirePermission('users', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateUserDto,
  ) {
    return this.adminUsers.update(caller, id, dto);
  }

  @Delete('users/:id')
  @RequirePermission('users', 'D')
  deactivate(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.adminUsers.deactivate(caller, id);
  }

  @Get('admin/audit-log')
  @Roles('ADMIN')
  auditLog(@Query() query: ListAuditLogQueryDto) {
    return this.adminUsers.listAuditLog(query);
  }
}
