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
import { SchedulesService } from './schedules.service';
import {
  CreateTrainingScheduleDto,
  ListSchedulesQueryDto,
  UpdateTrainingScheduleDto,
} from './dto/schedules.dto';

@ApiTags('Schedules')
@Controller('schedules')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class SchedulesController {
  constructor(private readonly schedules: SchedulesService) {}

  @Get()
  @RequirePermission('schedules', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListSchedulesQueryDto) {
    return this.schedules.list(caller, query);
  }

  @Post()
  @RequirePermission('schedules', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateTrainingScheduleDto) {
    return this.schedules.create(caller, dto);
  }

  @Get(':id')
  @RequirePermission('schedules', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.schedules.getById(caller, id);
  }

  @Patch(':id')
  @RequirePermission('schedules', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateTrainingScheduleDto,
  ) {
    return this.schedules.update(caller, id, dto);
  }

  @Delete(':id')
  @RequirePermission('schedules', 'D')
  remove(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.schedules.remove(caller, id);
  }
}
