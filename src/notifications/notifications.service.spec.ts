import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { PrismaService } from '../prisma/prisma.service';
import { ListNotificationsQueryDto } from './dto/notifications.dto';
import { NotificationsService } from './notifications.service';

const user = { id: 'u-1', role: 'STUDENT', sessionId: 's', jti: 'j' } as AuthenticatedUser;

function makePrismaMock() {
  return {
    notification: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    notificationRecipient: {
      findUnique: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: jest.fn(async (arg: unknown) => Promise.all(arg as Promise<unknown>[])),
  };
}

describe('NotificationsService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let service: NotificationsService;

  beforeEach(() => {
    prisma = makePrismaMock();
    service = new NotificationsService(prisma as unknown as PrismaService);
  });

  it('lists direct and fanned-out recipient notifications with workflow links and unreadCount', async () => {
    const recipientReadAt = new Date('2026-12-18T00:00:00Z');
    prisma.notification.findMany.mockResolvedValue([
      {
        id: 'n-1',
        userId: null,
        channel: 'INAPP',
        templateCode: 'ANNOUNCEMENT',
        payload: {
          eventCode: 'ANNOUNCEMENT',
          announcementId: 'ann-1',
          title: 'Club Holiday',
          body: 'Closed tomorrow',
        },
        status: 'SENT',
        readAt: null,
        sentAt: new Date('2026-12-17T00:00:00Z'),
        createdAt: new Date('2026-12-17T00:00:00Z'),
        workflowModule: 'announcements',
        workflowRecordId: 'ann-1',
        recipients: [{ readAt: recipientReadAt }],
      },
    ]);
    prisma.notification.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    const result = await service.listMine(user, { page: 2, limit: 10 });
    expect(prisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          channel: 'INAPP',
          OR: [{ userId: user.id }, { recipients: { some: { userId: user.id } } }],
        },
        skip: 10,
        take: 10,
      }),
    );
    expect(result).toMatchObject({
      total: 1,
      page: 2,
      limit: 10,
      unreadCount: 0,
      items: [
        expect.objectContaining({
          id: 'n-1',
          eventCode: 'ANNOUNCEMENT',
          title: 'Club Holiday',
          body: 'Closed tomorrow',
          announcementId: 'ann-1',
          workflowModule: 'announcements',
          workflowRecordId: 'ann-1',
          readAt: recipientReadAt,
          isRead: true,
        }),
      ],
    });
  });

  it('filters unreadOnly when requested', async () => {
    prisma.notification.findMany.mockResolvedValue([]);
    prisma.notification.count.mockResolvedValue(0);
    await service.listMine(user, { page: 1, limit: 20, unreadOnly: true });
    expect(prisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          channel: 'INAPP',
          OR: [
            { userId: user.id, readAt: null },
            { recipients: { some: { userId: user.id, readAt: null } } },
          ],
        },
      }),
    );
  });

  it('marks a fanned-out recipient notification read and is idempotent', async () => {
    prisma.notificationRecipient.updateMany.mockResolvedValueOnce({ count: 1 });
    const first = await service.markRead(user, 'n-fan');
    expect(first.id).toBe('n-fan');
    expect(first.readAt).toBeInstanceOf(Date);

    const existingRead = new Date('2026-09-18T01:00:00Z');
    prisma.notificationRecipient.updateMany.mockResolvedValueOnce({ count: 0 });
    prisma.notificationRecipient.findUnique.mockResolvedValueOnce({
      readAt: existingRead,
      notification: { channel: 'INAPP' },
    });
    const second = await service.markRead(user, 'n-fan');
    expect(second).toEqual({ id: 'n-fan', readAt: existingRead });
  });

  it('marks an own direct row read and handles idempotency', async () => {
    prisma.notification.updateMany.mockResolvedValue({ count: 1 });
    const result = await service.markRead(user, 'n-1');
    expect(prisma.notification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'n-1', userId: user.id, channel: 'INAPP', readAt: null },
      }),
    );
    expect(result.id).toBe('n-1');
    expect(result.readAt).toBeInstanceOf(Date);

    const readAt = new Date('2026-09-10T00:00:00Z');
    prisma.notification.updateMany.mockResolvedValue({ count: 0 });
    prisma.notification.findFirst.mockResolvedValue({ id: 'n-1', readAt });
    const second = await service.markRead(user, 'n-1');
    expect(second).toEqual({ id: 'n-1', readAt });
  });

  it('throws the uniform 404 for a foreign or unknown notification id', async () => {
    prisma.notificationRecipient.updateMany.mockResolvedValue({ count: 0 });
    prisma.notificationRecipient.findUnique.mockResolvedValue(null);
    prisma.notification.updateMany.mockResolvedValue({ count: 0 });
    prisma.notification.findFirst.mockResolvedValue(null);
    await expect(service.markRead(user, 'n-foreign')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.notification.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'n-foreign', userId: user.id, channel: 'INAPP' } }),
    );
  });

  it('rejects EMAIL outbox recipient rows from markRead', async () => {
    prisma.notificationRecipient.updateMany.mockResolvedValue({ count: 0 });
    prisma.notificationRecipient.findUnique.mockResolvedValueOnce({
      readAt: new Date('2026-09-18T01:00:00Z'),
      notification: { channel: 'EMAIL' },
    });
    prisma.notification.updateMany.mockResolvedValue({ count: 0 });
    prisma.notification.findFirst.mockResolvedValue(null);
    await expect(service.markRead(user, 'n-email')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('marks all unread recipient and direct notifications read in one transaction', async () => {
    prisma.notificationRecipient.updateMany.mockResolvedValue({ count: 3 });
    prisma.notification.updateMany.mockResolvedValue({ count: 2 });
    const res = await service.markAllRead(user);
    expect(res.updated).toBe(5);
    expect(res.readAt).toBeInstanceOf(Date);
  });

  it('transforms unreadOnly query boolean values cleanly', () => {
    expect(plainToInstance(ListNotificationsQueryDto, { unreadOnly: 'true' }).unreadOnly).toBe(
      true,
    );
    expect(plainToInstance(ListNotificationsQueryDto, { unreadOnly: 'false' }).unreadOnly).toBe(
      false,
    );
    expect(
      plainToInstance(ListNotificationsQueryDto, { unreadOnly: '' }).unreadOnly,
    ).toBeUndefined();
    expect(plainToInstance(ListNotificationsQueryDto, { unreadOnly: true }).unreadOnly).toBe(true);
  });
});
