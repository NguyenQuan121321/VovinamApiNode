import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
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
import { SchedulesService } from '../classes/schedules.service';
import { SyncClubSchedulesDto } from '../classes/dto/schedules.dto';
import { ClubsService } from './clubs.service';
import {
  AssignClubInstructorDto,
  CreateClubDto,
  ListClubsQueryDto,
  ReplaceClubDto,
  UpdateClubDto,
} from './dto/organization.dto';

@ApiTags('Clubs')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('clubs')
export class ClubsController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly schedules: SchedulesService,
  ) {}

  @Get()
  @RequirePermission('clubs', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListClubsQueryDto) {
    return this.clubs.list(caller, query);
  }

  @Post()
  @RequirePermission('clubs', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateClubDto) {
    return this.clubs.create(caller, dto);
  }

  @Get(':id')
  @RequirePermission('clubs', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.clubs.getById(caller, id);
  }

  @Patch(':id')
  @RequirePermission('clubs', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateClubDto,
  ) {
    return this.clubs.update(caller, id, dto);
  }

  @Put(':id')
  @RequirePermission('clubs', 'E')
  replace(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: ReplaceClubDto,
  ) {
    return this.clubs.replace(caller, id, dto);
  }

  @Delete(':id')
  @RequirePermission('clubs', 'D')
  remove(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.clubs.remove(caller, id);
  }

  @Post(':id/instructors')
  @RequirePermission('clubs', 'E')
  assignInstructor(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: AssignClubInstructorDto,
  ) {
    return this.clubs.assignInstructor(caller, id, dto);
  }

  @Delete(':id/instructors/:instructorId')
  @RequirePermission('clubs', 'E')
  unassignInstructor(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Param('instructorId', ParseUuidPipe) instructorId: string,
  ) {
    return this.clubs.unassignInstructor(caller, id, instructorId);
  }

  @Post(':id/sync-schedules')
  @HttpCode(200)
  @RequirePermission('schedules', 'C')
  syncSchedules(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: SyncClubSchedulesDto,
  ) {
    return this.schedules.syncClubSchedules(caller, id, dto);
  }
}
