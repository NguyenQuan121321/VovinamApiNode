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
import { RolesGuard } from '../auth/guards/roles.guard';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { AnnouncementsService } from './announcements.service';
import {
  CreateAnnouncementDto,
  ListAnnouncementsQueryDto,
  PublishAnnouncementDto,
  UpdateAnnouncementDto,
} from './dto/announcements.dto';

@ApiTags('Announcements')
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class AnnouncementsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  /** Audience- and scope-filtered announcements feed (DRAFT visible to author/ADMIN only). */
  @Get('announcements')
  @RequirePermission('announcements', 'V')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListAnnouncementsQueryDto) {
    return this.announcements.list(user, query);
  }

  /** Creates a DRAFT announcement; requires process action to publish and fan out. */
  @Post('announcements')
  @RequirePermission('announcements', 'C')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateAnnouncementDto) {
    return this.announcements.create(user, dto);
  }

  @Get('announcements/:id')
  @RequirePermission('announcements', 'V')
  getById(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.announcements.getById(user, id);
  }

  @Patch('announcements/:id')
  @RequirePermission('announcements', 'E')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateAnnouncementDto,
  ) {
    return this.announcements.update(user, id, dto);
  }

  @Delete('announcements/:id')
  @RequirePermission('announcements', 'D')
  @HttpCode(200)
  async remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
  ): Promise<{ deleted: boolean }> {
    return this.announcements.remove(user, id);
  }

  /** Transitions DRAFT -> PUBLISHED with optimistic lock and atomic notification fan-out. */
  @Post('announcements/:id/actions/process')
  @RequirePermission('announcements', 'P')
  @HttpCode(200)
  process(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: PublishAnnouncementDto,
  ) {
    return this.announcements.process(user, id, dto);
  }
}
