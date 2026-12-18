import {
  Body,
  Controller,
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
import { Roles } from '../auth/guards/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { ListNotificationsQueryDto, MarkNotificationReadDto } from './dto/notifications.dto';
import { NotificationOutboxService } from './notification-outbox.service';
import { NotificationsService } from './notifications.service';

@ApiTags('Notifications')
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly outbox: NotificationOutboxService,
  ) {}

  /** Canonical v20 feed (`API-149`): caller's direct + fanned-out notifications. */
  @Get('notifications')
  @HttpCode(200)
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListNotificationsQueryDto) {
    return this.notifications.listMine(user, query);
  }

  /** Legacy alias for own feed (plan 8). */
  @Get('notifications/me')
  @HttpCode(200)
  feed(@CurrentUser() user: AuthenticatedUser, @Query() query: ListNotificationsQueryDto) {
    return this.notifications.listMine(user, query);
  }

  /** Canonical v20 mark-one-read (`API-150`, `UC-04.08`). */
  @Post('notifications/read-one')
  @HttpCode(200)
  readOne(@CurrentUser() user: AuthenticatedUser, @Body() dto: MarkNotificationReadDto) {
    return this.notifications.markRead(user, dto.id);
  }

  /** Canonical v20 mark-all-read (`API-151`, `UC-04.09`). */
  @Post('notifications/read-all')
  @HttpCode(200)
  readAll(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.markAllRead(user);
  }

  /** Triggers one worker pass; ops/diagnostics helper for the in-process worker. */
  @Post('admin/notifications/flush')
  @Roles('ADMIN')
  @HttpCode(200)
  async flush() {
    await this.outbox.runOnce();
    return { flushed: true };
  }

  /** Mark one own notification read (legacy route); foreign ids answer the uniform 404. */
  @Patch('notifications/:id/read')
  @HttpCode(200)
  markRead(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.notifications.markRead(user, id);
  }
}
