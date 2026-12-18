import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { PrismaService } from '../prisma/prisma.service';
import type { ListNotificationsQueryDto } from './dto/notifications.dto';

/**
 * In-app notification feed (`UC-04.07`..`UC-04.09`, `API-149`..`API-151`):
 * serves both direct outbox notifications (`userId = caller.id`) and fanned-out
 * announcement notifications (`notification_recipients.userId = caller.id`).
 * Foreign/unknown ids answer the uniform 404 (no existence disclosure).
 */
@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async listMine(
    caller: AuthenticatedUser,
    query: ListNotificationsQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
    unreadCount: number;
  }> {
    const ownershipWhere: Prisma.NotificationWhereInput = {
      channel: 'INAPP',
      OR: [{ userId: caller.id }, { recipients: { some: { userId: caller.id } } }],
    };
    const unreadWhere: Prisma.NotificationWhereInput = {
      channel: 'INAPP',
      OR: [
        { userId: caller.id, readAt: null },
        { recipients: { some: { userId: caller.id, readAt: null } } },
      ],
    };
    const where = query.unreadOnly === true ? unreadWhere : ownershipWhere;

    const [rows, total, unreadCount] = await this.prisma.$transaction([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        select: {
          id: true,
          userId: true,
          channel: true,
          templateCode: true,
          payload: true,
          status: true,
          readAt: true,
          sentAt: true,
          createdAt: true,
          workflowModule: true,
          workflowRecordId: true,
          recipients: {
            where: { userId: caller.id },
            select: { readAt: true },
          },
        },
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: unreadWhere }),
    ]);

    return {
      items: rows.map((row) => this.serialize(caller.id, row)),
      total,
      page: query.page,
      limit: query.limit,
      unreadCount,
    };
  }

  async markRead(caller: AuthenticatedUser, id: string): Promise<{ id: string; readAt: Date }> {
    const now = new Date();

    const recipientUpdated = await this.prisma.notificationRecipient.updateMany({
      where: {
        notificationId: id,
        userId: caller.id,
        readAt: null,
        notification: { channel: 'INAPP' },
      },
      data: { readAt: now },
    });
    if (recipientUpdated.count > 0) {
      return { id, readAt: now };
    }
    const existingRecipient = await this.prisma.notificationRecipient.findUnique({
      where: { notificationId_userId: { notificationId: id, userId: caller.id } },
      select: { readAt: true, notification: { select: { channel: true } } },
    });
    if (existingRecipient !== null && existingRecipient.notification?.channel === 'INAPP') {
      return { id, readAt: existingRecipient.readAt as Date };
    }

    const updated = await this.prisma.notification.updateMany({
      where: { id, userId: caller.id, channel: 'INAPP', readAt: null },
      data: { readAt: now },
    });
    if (updated.count === 0) {
      // Either not owned, unknown, or already read: unknown/not-owned must not
      // be distinguishable, so a second read of the same row is a no-op 200.
      const own = await this.prisma.notification.findFirst({
        where: { id, userId: caller.id, channel: 'INAPP' },
        select: { id: true, readAt: true },
      });
      if (own === null) {
        throw new NotFoundException('Not found');
      }
      return { id: own.id, readAt: own.readAt as Date };
    }
    return { id, readAt: now };
  }

  async markAllRead(caller: AuthenticatedUser): Promise<{ updated: number; readAt: Date }> {
    const now = new Date();
    const [recipientRes, directRes] = await this.prisma.$transaction([
      this.prisma.notificationRecipient.updateMany({
        where: { userId: caller.id, readAt: null, notification: { channel: 'INAPP' } },
        data: { readAt: now },
      }),
      this.prisma.notification.updateMany({
        where: { userId: caller.id, channel: 'INAPP', readAt: null },
        data: { readAt: now },
      }),
    ]);
    return {
      updated: recipientRes.count + directRes.count,
      readAt: now,
    };
  }

  private serialize(
    callerId: string,
    row: {
      id: string;
      userId: string | null;
      channel: string;
      templateCode: string;
      payload: Prisma.JsonValue;
      status: string;
      readAt: Date | null;
      sentAt: Date | null;
      createdAt: Date;
      workflowModule: string | null;
      workflowRecordId: string | null;
      recipients?: Array<{ readAt: Date | null }>;
    },
  ): Record<string, unknown> {
    const payload =
      row.payload !== null && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? (row.payload as Record<string, unknown>)
        : {};
    const effectiveReadAt =
      row.userId === callerId ? row.readAt : (row.recipients?.[0]?.readAt ?? null);
    const eventCode = typeof payload.eventCode === 'string' ? payload.eventCode : row.templateCode;
    const title = typeof payload.title === 'string' ? payload.title : null;
    const body =
      typeof payload.body === 'string'
        ? payload.body
        : typeof payload.message === 'string'
          ? payload.message
          : null;
    const announcementId =
      typeof payload.announcementId === 'string'
        ? payload.announcementId
        : row.workflowModule === 'announcements'
          ? row.workflowRecordId
          : null;

    return {
      id: row.id,
      channel: row.channel,
      templateCode: row.templateCode,
      eventCode,
      title,
      body,
      announcementId,
      workflowModule: row.workflowModule ?? null,
      workflowRecordId: row.workflowRecordId ?? null,
      payload: row.payload,
      status: row.status,
      readAt: effectiveReadAt,
      isRead: effectiveReadAt !== null,
      sentAt: row.sentAt,
      createdAt: row.createdAt,
    };
  }
}
