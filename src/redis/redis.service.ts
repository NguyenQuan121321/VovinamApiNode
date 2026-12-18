import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';
import { EnvService } from '../config/env.service';

/**
 * Strips `user:password@` userinfo from URL-like text. Connection errors carry
 * only host:port, but REDIS_URL is the one secret that could reach a log line,
 * so every message is redacted before it is logged or rethrown. The match is
 * greedy: userinfo runs to the LAST `@` of the authority, so a password that
 * itself contains `@` is removed whole.
 */
export function redactUrl(text: string): string {
  return text.replace(/:\/\/[^\s/]*@/g, '://***@');
}

function describe(error: unknown): string {
  return redactUrl(error instanceof Error ? error.message : String(error));
}

/**
 * Owns the single ioredis connection (D1). Deliberately thin: lifecycle only —
 * counters, TTLs and atomic scripts belong to the services that use them
 * (V20-02 builds the login counter and CAPTCHA on REDIS_CLIENT).
 *
 * Startup is fail-fast: the API refuses to boot while Redis cannot answer a PING,
 * because the Redis-backed auth surface has no in-memory fallback.
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  /** Cause of the latest connection error, so that a failed boot can name it. */
  private lastConnectionError: string | undefined;
  readonly client: Redis;

  constructor(env: EnvService) {
    // lazyConnect: nothing is attempted until onModuleInit decides to, so an
    // unreachable Redis fails the boot at once instead of after a retry loop.
    // maxRetriesPerRequest/connectTimeout (V20-02) bound runtime Redis outages
    // so login and /readyz fail closed with 503 promptly instead of stalling.
    this.client = new Redis(env.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      connectTimeout: 5_000,
      commandTimeout: 10_000,
    });
    // Without a listener ioredis prints every connection problem as an unhandled event.
    this.client.on('error', (error: Error) => {
      this.lastConnectionError = describe(error);
      this.logger.error(`Redis connection error: ${this.lastConnectionError}`);
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.client.connect();
      await this.client.ping();
    } catch (error) {
      // Left alone, ioredis retries the connection forever and holds the process open.
      this.client.disconnect();
      // connect() rejects with a bare "Connection is closed."; the actual cause
      // (ECONNREFUSED, WRONGPASS, ...) has already arrived on the 'error' event.
      throw new Error(
        `Redis is unreachable at startup: ${this.lastConnectionError ?? describe(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    // Never connected (lazyConnect): sending QUIT would first try to connect.
    if (this.client.status === 'wait') {
      return;
    }
    try {
      // QUIT flushes commands still in flight and resolves at once when the
      // connection is already down.
      await this.client.quit();
    } catch (error) {
      // Shutdown must not fail on Redis: drop the socket and carry on.
      this.client.disconnect();
      this.logger.warn(`Redis did not accept QUIT during shutdown: ${describe(error)}`);
    }
  }
}
