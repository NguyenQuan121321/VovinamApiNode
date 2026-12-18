import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_CLIENT, REDIS_KEYS } from '../redis/redis.constants';

/**
 * Redis-backed login failure counter and 10-minute lock (D1, UC-01.01).
 *
 * Counter semantics (fixed window, same model as AuthIpThrottleGuard): the key
 * `auth:fail:<identifier>` is created on the first failure with a 10-minute TTL
 * and never refreshed; after 5 failures the same key IS the lock — its TTL is
 * the countdown the 423 answer reports. The identifier is the NORMALIZED login
 * identifier (lowercased email or 0-prefixed phone), applied regardless of
 * whether an account exists, so probing reveals nothing.
 *
 * Fail-closed: the Redis-backed surface has no in-memory fallback (D1/E14). A
 * Redis command that cannot answer within the deadline maps to 503 — an
 * uncounted attempt would silently bypass brute-force protection.
 */

/** Failures before the CAPTCHA is demanded (UC-01.01 A3). */
export const CAPTCHA_THRESHOLD = 3;
/** Failures that lock the identifier for LOCK_WINDOW_SECONDS (UC-01.01 A4). */
export const LOCK_THRESHOLD = 5;
/** TTL of the counter and of the lock it becomes (UC-01.01: 10 minutes). */
export const LOCK_WINDOW_SECONDS = 600;

/** Upper bound a Redis answer may take before login fails closed with 503. */
const REDIS_DEADLINE_MS = 3_000;

/**
 * Atomically increments the failure counter and guarantees the fixed-window TTL
 * is applied both on first failure and when reaching LOCK_THRESHOLD (so slow
 * trickles still get the full 10-minute lock and a crash never leaves TTL = -1).
 */
const RECORD_FAILURE_LUA = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('TTL', KEYS[1])
if count == 1 or count == tonumber(ARGV[1]) or ttl < 0 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end
return count
`;

const LOCK_REMAINING_LUA = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if count < tonumber(ARGV[1]) then
  return 0
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl == -2 then
  return 0
end
if pttl == -1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
  return tonumber(ARGV[2])
end
local secs = math.ceil(pttl / 1000)
if secs < 1 then
  return 1
end
return secs
`;

@Injectable()
export class LoginThrottleService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /** Remaining lock seconds, or 0 when the identifier is not locked. */
  async lockRemainingSeconds(identifier: string): Promise<number> {
    const key = REDIS_KEYS.authFail(identifier);
    const seconds = await this.answer(
      this.redis.eval(
        LOCK_REMAINING_LUA,
        1,
        key,
        String(LOCK_THRESHOLD),
        String(LOCK_WINDOW_SECONDS),
      ),
      'lock check',
    );
    return Math.max(0, Number(seconds ?? 0));
  }

  /** Current failure count of the identifier (0 when none is recorded). */
  async failCount(identifier: string): Promise<number> {
    const count = await this.answer(
      this.redis.get(REDIS_KEYS.authFail(identifier)),
      'failure read',
    );
    return Number(count ?? 0);
  }

  /** Records one failed attempt and returns the new count atomically. */
  async recordFailure(identifier: string): Promise<number> {
    const key = REDIS_KEYS.authFail(identifier);
    const count = await this.answer(
      this.redis.eval(
        RECORD_FAILURE_LUA,
        1,
        key,
        String(LOCK_THRESHOLD),
        String(LOCK_WINDOW_SECONDS),
      ),
      'failure increment',
    );
    return Number(count);
  }

  /** Clears the counter after a successful login (UC-01.01 postcondition). */
  async clearFailures(identifier: string): Promise<void> {
    await this.answer(this.redis.del(REDIS_KEYS.authFail(identifier)), 'failure clear');
  }

  private async answer<T>(command: Promise<T>, what: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        command,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`redis deadline exceeded: ${what}`)),
            REDIS_DEADLINE_MS,
          );
        }),
      ]);
    } catch {
      throw new ServiceUnavailableException('Service unavailable');
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
