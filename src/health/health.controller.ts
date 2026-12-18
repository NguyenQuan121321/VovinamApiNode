import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type Redis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.constants';

export type ReadinessRedis = Pick<Redis, 'ping'>;

const READINESS_TIMEOUT_MS = 3_000;

@SkipThrottle()
@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: ReadinessRedis,
  ) {}

  /** Liveness: process is up; must not touch the database (plan 4.1). */
  @Get('healthz')
  getLiveness(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Readiness: both PostgreSQL (SELECT 1) and Redis (PING, V20-02 login dependency) answer within 3s. */
  @Get('readyz')
  async getReadiness(): Promise<{ status: 'ok'; database: 'up'; redis: 'up' }> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Readiness timeout')), READINESS_TIMEOUT_MS);
        timer.unref();
      });
      await Promise.race([
        Promise.all([this.prisma.$queryRaw`SELECT 1`, this.redis.ping()]),
        timeoutPromise,
      ]);
    } catch {
      throw new ServiceUnavailableException('Service unavailable');
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
    return { status: 'ok', database: 'up', redis: 'up' };
  }
}
