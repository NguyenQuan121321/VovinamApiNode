import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import {
  ApproveTuitionReliefDto,
  CreateTuitionReliefDto,
  ListTuitionReliefsQueryDto,
  RejectTuitionReliefDto,
} from './dto/tuition-relief.dto';
import { TuitionReliefService } from './tuition-relief.service';

@ApiTags('Tuition Relief')
@Controller('tuition-relief')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class TuitionReliefController {
  constructor(private readonly reliefs: TuitionReliefService) {}

  @Get()
  @RequirePermission('discounts', 'V')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListTuitionReliefsQueryDto) {
    return this.reliefs.list(user, query);
  }

  @Post()
  @RequirePermission('discounts', 'C')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTuitionReliefDto) {
    return this.reliefs.create(user, dto);
  }

  @Get(':id')
  @RequirePermission('discounts', 'V')
  getById(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.reliefs.getById(user, id);
  }

  @Post(':id/actions/approve')
  @RequirePermission('discounts', 'A')
  @HttpCode(200)
  approve(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: ApproveTuitionReliefDto,
  ) {
    return this.reliefs.approve(user, id, dto);
  }

  @Post(':id/actions/reject')
  @RequirePermission('discounts', 'A')
  @HttpCode(200)
  reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: RejectTuitionReliefDto,
  ) {
    return this.reliefs.reject(user, id, dto);
  }
}
