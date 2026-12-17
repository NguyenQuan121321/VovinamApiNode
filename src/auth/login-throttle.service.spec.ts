import { ServiceUnavailableException } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_KEYS } from '../redis/redis.constants';
import {
  CAPTCHA_THRESHOLD,
  LOCK_THRESHOLD,
  LOCK_WINDOW_SECONDS,
  LoginThrottleService,
} from './login-throttle.service';

function makeRedis(): jest.Mocked<Redis> {
  return {
    get: jest.fn(),
    ttl: jest.fn(),
    eval: jest.fn(),
    expire: jest.fn(),
    del: jest.fn(),
  } as unknown as jest.Mocked<Redis>;
}

describe('LoginThrottleService (D1: Redis-only counter and lock)', () => {
  let redis: jest.Mocked<Redis>;
  let service: LoginThrottleService;

  beforeEach(() => {
    redis = makeRedis();
    service = new LoginThrottleService(redis);
  });

  it('reports no lock while the counter is below the threshold', async () => {
    redis.get.mockResolvedValue('4');
    redis.ttl.mockResolvedValue(123);
    expect(await service.lockRemainingSeconds('0901234567')).toBe(0);
  });

  it('reports the TTL as the countdown once the identifier is locked and heals negative TTL', async () => {
    redis.get.mockResolvedValue(String(LOCK_THRESHOLD));
    redis.ttl.mockResolvedValue(540);
    expect(await service.lockRemainingSeconds('0901234567')).toBe(540);

    redis.get.mockResolvedValue(String(LOCK_THRESHOLD));
    redis.ttl.mockResolvedValue(-1);
    redis.expire.mockResolvedValue(1);
    expect(await service.lockRemainingSeconds('0901234567')).toBe(LOCK_WINDOW_SECONDS);
    expect(redis.expire).toHaveBeenCalledWith(
      REDIS_KEYS.authFail('0901234567'),
      LOCK_WINDOW_SECONDS,
    );
  });

  it('treats a missing or expired key as unlocked', async () => {
    redis.get.mockResolvedValue(null);
    redis.ttl.mockResolvedValue(-2);
    expect(await service.lockRemainingSeconds('ghost@example.com')).toBe(0);
  });

  it('reads the failure count', async () => {
    redis.get.mockResolvedValue(String(CAPTCHA_THRESHOLD));
    expect(await service.failCount('user@example.com')).toBe(3);
    redis.get.mockResolvedValue(null);
    expect(await service.failCount('user@example.com')).toBe(0);
  });

  it('atomically increments and manages TTL via Lua eval', async () => {
    redis.eval.mockResolvedValue(1);
    expect(await service.recordFailure('user@example.com')).toBe(1);
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('INCR'"),
      1,
      REDIS_KEYS.authFail('user@example.com'),
      String(LOCK_THRESHOLD),
      String(LOCK_WINDOW_SECONDS),
    );
  });

  it('clears the counter after a successful login', async () => {
    redis.del.mockResolvedValue(1);
    await service.clearFailures('user@example.com');
    expect(redis.del).toHaveBeenCalledWith(REDIS_KEYS.authFail('user@example.com'));
  });

  it('fails closed with 503 when Redis does not answer within the deadline', async () => {
    redis.eval.mockImplementation(
      () => new Promise<number>((_, reject) => setTimeout(() => reject(new Error('down')), 50)),
    );
    await expect(service.recordFailure('user@example.com')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  }, 10_000);

  it('fails closed with 503 on immediate Redis rejections (no uncounted attempts)', async () => {
    redis.get.mockRejectedValue(new Error('connection closed'));
    await expect(service.failCount('user@example.com')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(service.lockRemainingSeconds('user@example.com')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    redis.del.mockRejectedValue(new Error('connection closed'));
    await expect(service.clearFailures('user@example.com')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
