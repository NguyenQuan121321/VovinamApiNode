import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController, type ReadinessRedis } from './health.controller';
import { HealthModule } from './health.module';
import type { PrismaService } from '../prisma/prisma.service';

describe('HealthController', () => {
  const prisma = { $queryRaw: jest.fn() };
  const redis = { ping: jest.fn() };
  const controller = new HealthController(
    prisma as unknown as PrismaService,
    redis as unknown as ReadinessRedis,
  );

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('healthz reports ok without touching the database or Redis', () => {
    expect(controller.getLiveness()).toEqual({ status: 'ok' });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(redis.ping).not.toHaveBeenCalled();
  });

  it('readyz reports database and redis up when both succeed', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([]);
    redis.ping.mockResolvedValueOnce('PONG');
    await expect(controller.getReadiness()).resolves.toEqual({
      status: 'ok',
      database: 'up',
      redis: 'up',
    });
  });

  it('readyz throws 503 when the database or Redis is unreachable', async () => {
    prisma.$queryRaw.mockRejectedValueOnce(new Error('connection refused'));
    redis.ping.mockResolvedValueOnce('PONG');
    await expect(controller.getReadiness()).rejects.toBeInstanceOf(ServiceUnavailableException);

    prisma.$queryRaw.mockResolvedValueOnce([]);
    redis.ping.mockRejectedValueOnce(new Error('redis down'));
    await expect(controller.getReadiness()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('readyz throws 503 when database or Redis exceeds the 5s probe timeout', async () => {
    jest.useFakeTimers();
    try {
      prisma.$queryRaw.mockImplementation(() => new Promise(() => undefined));
      redis.ping.mockResolvedValueOnce('PONG');
      const pending = controller.getReadiness();
      const expectation = expect(pending).rejects.toBeInstanceOf(ServiceUnavailableException);
      await jest.advanceTimersByTimeAsync(5_000);
      await expectation;
    } finally {
      jest.useRealTimers();
    }
  });

  it('health module stays loadable', () => {
    expect(new HealthModule()).toBeDefined();
  });
});
