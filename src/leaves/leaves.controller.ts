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
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import {
  ApproveLeaveRequestDto,
  CreateLeaveRequestDto,
  ListLeaveRequestsQueryDto,
  RejectLeaveRequestDto,
  UpdateLeaveRequestDto,
} from './dto/leaves.dto';
import { LeavesService } from './leaves.service';

@ApiTags('Leaves')
@Controller('leaves')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class LeavesController {
  constructor(private readonly leaves: LeavesService) {}

  @Get()
  @RequirePermission('leaves', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListLeaveRequestsQueryDto) {
    return this.leaves.list(caller, query);
  }

  @Get(':id')
  @RequirePermission('leaves', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.leaves.getById(caller, id);
  }

  @Post()
  @RequirePermission('leaves', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateLeaveRequestDto) {
    return this.leaves.create(caller, dto);
  }

  @Patch(':id')
  @RequirePermission('leaves', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateLeaveRequestDto,
  ) {
    return this.leaves.update(caller, id, dto);
  }

  @Delete(':id')
  @RequirePermission('leaves', 'D')
  delete(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.leaves.delete(caller, id);
  }

  @Post(':id/actions/approve')
  @HttpCode(200)
  @RequirePermission('leaves', 'A')
  approve(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: ApproveLeaveRequestDto,
  ) {
    return this.leaves.approve(caller, id, dto);
  }

  @Post(':id/actions/reject')
  @HttpCode(200)
  @RequirePermission('leaves', 'A')
  reject(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: RejectLeaveRequestDto,
  ) {
    return this.leaves.reject(caller, id, dto);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('leaves', 'C')
  cancel(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.leaves.cancel(caller, id);
  }
}
