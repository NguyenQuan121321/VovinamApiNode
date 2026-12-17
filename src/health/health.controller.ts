import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import type Redis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.constants';

export type ReadinessRedis = Pick<Redis, 'ping'>;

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

  /** Readiness: both PostgreSQL (SELECT 1) and Redis (PING, V20-02 login dependency) answer. */
  @Get('readyz')
  async getReadiness(): Promise<{ status: 'ok'; database: 'up'; redis: 'up' }> {
    try {
      await Promise.all([this.prisma.$queryRaw`SELECT 1`, this.redis.ping()]);
    } catch {
      throw new ServiceUnavailableException('Service unavailable');
    }
    return { status: 'ok', database: 'up', redis: 'up' };
  }
}
