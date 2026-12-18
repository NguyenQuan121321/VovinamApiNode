import Joi from 'joi';

export type NodeEnv = 'local' | 'test' | 'staging' | 'production';

export interface Env {
  NODE_ENV: NodeEnv;
  PORT: number;
  BUILD_SHA?: string;
  RENDER_GIT_COMMIT?: string;
  TRUST_PROXY_HOPS: number;
  DATABASE_URL: string;
  /** Connection string of the Redis instance behind the login counter and CAPTCHA (D1). */
  REDIS_URL: string;
  JWT_SECRET: string;
  JWT_SECRET_PREVIOUS?: string;
  JWT_ISSUER: string;
  ACCESS_TOKEN_TTL: string;
  REFRESH_TOKEN_TTL: string;
  /** 32-byte hex key sealing identity data such as people.cccd (AES-256-GCM); required in production. */
  APP_ENCRYPTION_KEY?: string;
  MAX_LOGIN_ATTEMPTS: number;
  LOGIN_LOCKOUT_DURATION: string;
  /** R8 (UC-01.01): cap on active accounts sharing one phone number. */
  AUTH_MAX_ACCOUNTS_PER_PHONE: number;
  RATE_LIMIT_TTL_SECONDS: number;
  RATE_LIMIT_MAX_REQUESTS: number;
  /** Strict per-IP window for the /auth surface only (login, register, tokens). */
  AUTH_IP_LIMIT_MAX: number;
  AUTH_IP_LIMIT_TTL_SECONDS: number;
  /** Parsed from a comma-separated env value into an origin allowlist. */
  CORS_ALLOWED_ORIGINS: string[];
  SWAGGER_ENABLED: boolean;
  METRICS_TOKEN?: string;
  /** logging records template metadata only; smtp delivers via nodemailer. */
  MAIL_DRIVER: 'logging' | 'smtp';
  /**
   * Test-only capture file for LoggingMailSender (writes full messages incl.
   * single-use tokens to disk); forbidden in production.
   */
  MAIL_LOG_FILE?: string;
  SMTP_HOST?: string;
  SMTP_PORT: number;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
  SMTP_FROM?: string;

  PAYOS_CLIENT_ID?: string;
  PAYOS_API_KEY?: string;
  PAYOS_CHECKSUM_KEY?: string;
  /** Frontend redirects after the payOS checkout succeeds or is cancelled. */
  PAYOS_RETURN_URL?: string;
  PAYOS_CANCEL_URL?: string;
  /** Which gateway adapter serves QR payments: payos | sepay | simulated. */
  PAYMENTS_GATEWAY?: string;
  /** HMAC-SHA256 secret verifying gateway webhooks (simulated adapter). */
  PAYMENTS_WEBHOOK_SECRET?: string;
  ZALO_OA_ACCESS_TOKEN?: string;
  ZALO_OA_APP_ID?: string;
  ZALO_OA_SECRET_KEY?: string;
  ESMS_API_KEY?: string;
  ESMS_SECRET_KEY?: string;
  ESMS_BRANDNAME?: string;
}

const optionalString = Joi.string().allow('').optional();
const durationPattern = /^\d+[smhd]?$/;

/**
 * Fail-fast boot contract (plan 11.1): a missing or malformed required variable blocks
 * startup. Optional integration credentials (SMTP, payOS, Zalo, eSMS) stay optional —
 * an absent key means the feature is disabled, never a fabricated default.
 */
export const envSchema = Joi.object({
  NODE_ENV: Joi.string().valid('local', 'test', 'staging', 'production').default('local'),
  PORT: Joi.number().integer().port().default(3000),
  BUILD_SHA: Joi.string()
    .pattern(/^[a-f0-9]{40}$/i)
    .allow('')
    .optional(),
  RENDER_GIT_COMMIT: Joi.string()
    .pattern(/^[a-f0-9]{40}$/i)
    .allow('')
    .optional(),
  DATABASE_URL: Joi.string().uri().required(),
  // Stricter than .uri(), which accepts "localhost:6379" as a URI (scheme "localhost").
  // The message is custom because Joi's default echoes the value, which may hold credentials.
  REDIS_URL: Joi.string()
    .pattern(/^rediss?:\/\/\S+$/i)
    .messages({ 'string.pattern.base': '"{#label}" must start with redis:// or rediss://' })
    .required(),
  TRUST_PROXY_HOPS: Joi.number().integer().min(0).max(5).default(1),
  JWT_SECRET: Joi.string().min(32).max(256).required(),
  JWT_SECRET_PREVIOUS: Joi.string().min(32).max(256).allow('').optional(),
  JWT_ISSUER: Joi.string().default('vovinam-api'),
  ACCESS_TOKEN_TTL: Joi.string().trim().pattern(durationPattern).default('15m'),
  REFRESH_TOKEN_TTL: Joi.string().trim().pattern(durationPattern).default('30d'),
  APP_ENCRYPTION_KEY: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.string().hex().length(64).required(),
    otherwise: Joi.string().hex().length(64).allow('').optional(),
  }),
  MAX_LOGIN_ATTEMPTS: Joi.number().integer().min(1).max(20).default(5),
  LOGIN_LOCKOUT_DURATION: Joi.string().trim().pattern(durationPattern).default('15m'),
  // R8 (audit): bounds the bcrypt fan-out of multi-account phone logins. New
  // accounts are refused beyond the cap and the login selection list is capped.
  AUTH_MAX_ACCOUNTS_PER_PHONE: Joi.number().integer().min(1).max(50).default(10),
  RATE_LIMIT_TTL_SECONDS: Joi.number().integer().min(1).default(60),
  RATE_LIMIT_MAX_REQUESTS: Joi.number().integer().min(1).default(100),
  AUTH_IP_LIMIT_MAX: Joi.number().integer().min(1).default(30),
  AUTH_IP_LIMIT_TTL_SECONDS: Joi.number().integer().min(1).default(60),
  CORS_ALLOWED_ORIGINS: Joi.string().allow('').default(''),
  SWAGGER_ENABLED: Joi.boolean().default(false),
  METRICS_TOKEN: Joi.string()
    .min(16)
    .when('NODE_ENV', { is: 'production', then: Joi.required(), otherwise: optionalString }),
  MAIL_DRIVER: Joi.string().valid('logging', 'smtp').default('logging'),
  SMTP_HOST: Joi.string().when('MAIL_DRIVER', {
    is: 'smtp',
    then: Joi.required(),
    otherwise: optionalString,
  }),
  SMTP_PORT: Joi.number().integer().port().default(587),
  SMTP_USER: optionalString,
  SMTP_PASSWORD: optionalString,
  SMTP_FROM: Joi.string().when('MAIL_DRIVER', {
    is: 'smtp',
    then: Joi.required(),
    otherwise: optionalString,
  }),
  // Test-only mail capture; writing full messages (incl. single-use tokens) to
  // disk must never be possible in production (audit P3-4).
  MAIL_LOG_FILE: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.forbidden(),
    otherwise: optionalString,
  }),
  PAYOS_CLIENT_ID: Joi.string().when('PAYMENTS_GATEWAY', {
    is: 'payos',
    then: Joi.required(),
    otherwise: optionalString,
  }),
  PAYOS_API_KEY: Joi.string().when('PAYMENTS_GATEWAY', {
    is: 'payos',
    then: Joi.required(),
    otherwise: optionalString,
  }),
  PAYOS_CHECKSUM_KEY: Joi.string().when('PAYMENTS_GATEWAY', {
    is: 'payos',
    then: Joi.required(),
    otherwise: optionalString,
  }),
  PAYOS_RETURN_URL: Joi.string().uri().when('PAYMENTS_GATEWAY', {
    is: 'payos',
    then: Joi.required(),
    otherwise: optionalString,
  }),
  PAYOS_CANCEL_URL: Joi.string().uri().when('PAYMENTS_GATEWAY', {
    is: 'payos',
    then: Joi.required(),
    otherwise: optionalString,
  }),
  // The simulated gateway must never reach production (audit I-3/J-3): a
  // fake checkout must not be able to settle in a live deployment.
  PAYMENTS_GATEWAY: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.string().valid('payos', 'sepay').required(),
    otherwise: Joi.string().valid('payos', 'sepay', 'simulated').default('simulated'),
  }),
  // Without this secret the simulated adapter rejects every webhook and
  // payments silently never settle — fail fast instead (audit I-3).
  PAYMENTS_WEBHOOK_SECRET: Joi.string()
    .min(16)
    .when('PAYMENTS_GATEWAY', {
      is: 'simulated',
      then: Joi.required(),
      otherwise: Joi.string().min(16).allow('').optional(),
    }),
  ZALO_OA_ACCESS_TOKEN: optionalString,
  ZALO_OA_APP_ID: optionalString,
  ZALO_OA_SECRET_KEY: optionalString,
  ESMS_API_KEY: optionalString,
  ESMS_SECRET_KEY: optionalString,
  ESMS_BRANDNAME: optionalString,
}).unknown(true);

export function validateEnv(raw: Record<string, unknown>): Env {
  const { error, value } = envSchema.validate(raw, { abortEarly: false, convert: true });
  if (error) {
    const details = error.details.map((detail) => detail.message).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  const parsed = value as Omit<Env, 'CORS_ALLOWED_ORIGINS'> & { CORS_ALLOWED_ORIGINS: string };
  const isProduction = parsed.NODE_ENV === 'production';
  const rawCorsOrigins = parsed.CORS_ALLOWED_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  const corsOrigins: string[] = [];
  for (const origin of rawCorsOrigins) {
    if (origin.includes('*')) {
      if (isProduction) {
        throw new Error(
          'Invalid environment configuration: CORS_ALLOWED_ORIGINS must not contain wildcards (*)',
        );
      }
      continue;
    }
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      if (isProduction) {
        throw new Error(
          `Invalid environment configuration: CORS_ALLOWED_ORIGINS contains invalid URL "${origin}"`,
        );
      }
      continue;
    }
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username !== '' ||
      url.password !== ''
    ) {
      if (isProduction) {
        throw new Error(
          `Invalid environment configuration: CORS_ALLOWED_ORIGINS entry "${origin}" must be a bare http(s) origin`,
        );
      }
      continue;
    }
    if (isProduction && (url.pathname !== '/' || url.search !== '' || url.hash !== '')) {
      throw new Error(
        `Invalid environment configuration: CORS_ALLOWED_ORIGINS entry "${origin}" must be a bare http(s) origin`,
      );
    }
    if (!corsOrigins.includes(url.origin)) {
      corsOrigins.push(url.origin);
    }
  }
  return {
    ...parsed,
    CORS_ALLOWED_ORIGINS: corsOrigins,
  };
}
