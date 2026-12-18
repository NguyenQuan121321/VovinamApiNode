import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { NotificationsController } from './notifications.controller';

describe('NotificationsController', () => {
  const notifications = {
    listMine: jest.fn().mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
      unreadCount: 0,
    }),
    markRead: jest.fn().mockResolvedValue({ id: 'n-1', readAt: new Date() }),
    markAllRead: jest.fn().mockResolvedValue({ updated: 2, readAt: new Date() }),
  };
  const outbox = { runOnce: jest.fn().mockResolvedValue(undefined) };
  const controller = new NotificationsController(notifications as never, outbox as never);
  const user = { id: 'u-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;
  const uuid = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates canonical list and legacy /me feed to the service', async () => {
    await controller.list(user, { page: 1, limit: 20, unreadOnly: true });
    expect(notifications.listMine).toHaveBeenCalledWith(user, {
      page: 1,
      limit: 20,
      unreadOnly: true,
    });

    await controller.feed(user, { page: 2, limit: 10 });
    expect(notifications.listMine).toHaveBeenCalledWith(user, { page: 2, limit: 10 });
  });

  it('delegates read-one, read-all, and legacy mark-read', async () => {
    await controller.readOne(user, { id: uuid });
    expect(notifications.markRead).toHaveBeenCalledWith(user, uuid);

    await controller.readAll(user);
    expect(notifications.markAllRead).toHaveBeenCalledWith(user);

    await controller.markRead(user, uuid);
    expect(notifications.markRead).toHaveBeenCalledWith(user, uuid);
  });

  it('delegates the admin worker flush', async () => {
    await expect(controller.flush()).resolves.toEqual({ flushed: true });
    expect(outbox.runOnce).toHaveBeenCalledTimes(1);
  });
});
