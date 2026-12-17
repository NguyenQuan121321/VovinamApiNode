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
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { ClassesService } from './classes.service';
import {
  CreateClassDto,
  CreateScheduleDto,
  ListClassesQueryDto,
  UpdateClassDto,
} from './dto/classes.dto';

@Controller('classes')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ClassesController {
  constructor(private readonly classes: ClassesService) {}

  @Get()
  @RequirePermission('classes', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListClassesQueryDto) {
    return this.classes.list(caller, query);
  }

  @Get(':id')
  @RequirePermission('classes', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.classes.getById(caller, id);
  }

  @Post()
  @RequirePermission('classes', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateClassDto) {
    return this.classes.create(caller, dto);
  }

  @Patch(':id')
  @RequirePermission('classes', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateClassDto,
  ) {
    return this.classes.update(caller, id, dto);
  }

  @Delete(':id')
  @RequirePermission('classes', 'D')
  remove(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.classes.remove(caller, id);
  }

  @Post(':id/schedules')
  @RequirePermission('classes', 'E')
  addSchedule(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: CreateScheduleDto,
  ) {
    return this.classes.addSchedule(caller, id, dto);
  }

  @Delete(':id/schedules/:scheduleId')
  @RequirePermission('classes', 'E')
  @HttpCode(200)
  async removeSchedule(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Param('scheduleId', ParseUuidPipe) scheduleId: string,
  ): Promise<{ removed: boolean }> {
    return this.classes.removeSchedule(caller, id, scheduleId);
  }
}
