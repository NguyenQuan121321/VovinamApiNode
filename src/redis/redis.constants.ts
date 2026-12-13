/** DI token of the shared ioredis client (type `Redis` from 'ioredis'). */
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

/**
 * Key namespace of the Redis-backed auth surface (D1, UC-01.01). Both keys are
 * Redis-only: the in-memory SharedStore never backs them, and nothing falls back
 * to memory when Redis is down.
 */
export const REDIS_KEYS = {
  /** Login-failure counter of one login identifier. */
  authFail: (identifier: string): string => `auth:fail:${identifier}`,
  /** One-shot CAPTCHA answer of a challenge token (TTL 5 minutes). */
  authCaptcha: (token: string): string => `auth:captcha:${token}`,
} as const;
