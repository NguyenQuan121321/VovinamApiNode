import 'reflect-metadata';

// createApp() reads the environment when the AppModule decorator is evaluated at
// import time (ConfigModule.forRoot validate), i.e. BEFORE any test hook runs —
// so e2e environment defaults must live in this setupFiles script, never inside
// beforeAll. DATABASE_URL is intentionally not defaulted: e2e needs a real Postgres.
process.env.NODE_ENV ??= 'test';
process.env.SWAGGER_ENABLED = 'true';
// e2e also needs a real Redis: the API refuses to boot while it cannot be pinged
// (fail-fast REDIS_URL), so this only names the default local instance.
process.env.REDIS_URL ??= 'redis://127.0.0.1:6379';
process.env.METRICS_TOKEN ??= 'e2e-metrics-token-0123456789';
process.env.JWT_SECRET ??= 'e2e-jwt-secret-0123456789abcdef0123456789abcdef';
process.env.APP_ENCRYPTION_KEY ??= 'ab'.repeat(32);
// Billing (P4): the simulated gateway signs webhooks with this shared secret so
// tests can post fully verifiable webhook payloads without provider credentials.
process.env.PAYMENTS_GATEWAY ??= 'simulated';
process.env.PAYMENTS_WEBHOOK_SECRET ??= 'e2e-payments-webhook-secret-0123456789';
// Suites fire hundreds of rapid same-IP requests; effectively disable the
// global per-IP throttler (plan 4.1) here — its behavior is unit-tested.
process.env.RATE_LIMIT_MAX_REQUESTS ??= '1000000';
// Same for the strict auth-surface limiter (unit-tested in auth-ip-throttle.guard.spec.ts).
process.env.AUTH_IP_LIMIT_MAX ??= '1000000';
