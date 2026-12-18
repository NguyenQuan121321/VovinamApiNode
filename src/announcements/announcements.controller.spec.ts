import { AnnouncementsController } from './announcements.controller';

describe('AnnouncementsController', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 }),
    getById: jest.fn().mockResolvedValue({ id: 'a1' }),
    create: jest.fn().mockResolvedValue({ id: 'a1', status: 'DRAFT' }),
    update: jest.fn().mockResolvedValue({ id: 'a1', status: 'DRAFT' }),
    remove: jest.fn().mockResolvedValue({ deleted: true }),
    process: jest.fn().mockResolvedValue({ id: 'a1', status: 'PUBLISHED', recipientCount: 3 }),
  };
  const controller = new AnnouncementsController(service as never);
  const admin = { id: 'admin-1', role: 'ADMIN' as const, sessionId: 's', jti: 'j' };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates the audience-scoped feed, detail, draft writes, and publish process', async () => {
    await controller.list(admin, { page: 1, limit: 20 });
    expect(service.list).toHaveBeenCalledWith(admin, { page: 1, limit: 20 });

    await controller.getById(admin, 'a1');
    expect(service.getById).toHaveBeenCalledWith(admin, 'a1');

    await controller.create(admin, { title: 'T', body: 'B', audience: 'ALL' });
    expect(service.create).toHaveBeenCalledWith(admin, { title: 'T', body: 'B', audience: 'ALL' });

    await controller.update(admin, 'a1', { title: 'T2' });
    expect(service.update).toHaveBeenCalledWith(admin, 'a1', { title: 'T2' });

    await controller.remove(admin, 'a1');
    expect(service.remove).toHaveBeenCalledWith(admin, 'a1');

    await controller.process(admin, 'a1', { expectedVersion: 1 });
    expect(service.process).toHaveBeenCalledWith(admin, 'a1', { expectedVersion: 1 });
  });
});
