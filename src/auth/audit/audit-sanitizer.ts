import type { Prisma } from '@prisma/client';

/**
 * Security/auth/global-admin events that must NEVER leak into non-PROVINCE
 * scoped `/audit` reads (V20-08 unit isolation).
 */
export const SECURITY_AUTH_EVENT_LIST = [
  'register',
  'register_duplicate',
  'login',
  'login_failed',
  'login_locked',
  'login_new_ip',
  'login_account_selection',
  'logout',
  'logout_all',
  'session_revoked',
  'token_reuse_detected',
  'email_verified',
  'email_verification_resent',
  'password_reset_requested',
  'password_reset',
  'password_changed',
  'email_change_requested',
  'email_changed',
  'account_deactivated',
  'account_locked',
  'role_created',
  'role_updated',
  'role_deleted',
  'permissions_updated',
  'user_created',
  'user_updated',
  'user_deactivated',
  'settings_updated',
  'system_setting_created',
  'system_setting_updated',
  'system_setting_deleted',
  'system_exported',
] as const;

const SECRET_KEY_PATTERN =
  /(secret|password|passwd|token|api[_-]?key|private[_-]?key|credential|encryption[_-]?key|jwt|webhook[_-]?secret|auth[_-]?key|access[_-]?key|client[_-]?secret|bearer|cert|pem|cccd|id[_-]?number|captcha|passcode|otp|cookie)/i;

const SECRET_VALUE_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i,
  /\b(?:sk_live|pk_live|ghp|xoxb|xoxp)_[A-Za-z0-9_-]{10,}/,
  /\b(?:rediss?|postgres(?:ql)?):\/\/[^:\s]+:[^@\s]+@/i,
];

const AUDIT_FIELD_ALLOWLIST = new Set<string>([
  'id',
  'name',
  'code',
  'status',
  'version',
  'action',
  'roleId',
  'moduleCode',
  'scopeLevel',
  'rankId',
  'targetRankId',
  'proposedRankId',
  'studentId',
  'parentUserId',
  'verified',
  'scheduleId',
  'classId',
  'clubId',
  'wardId',
  'provinceId',
  'venueId',
  'invoiceId',
  'amount',
  'total',
  'subtotal',
  'discount',
  'method',
  'baseAmount',
  'adjustedBaseAmount',
  'reliefPercent',
  'percent',
  'enrolledAt',
  'leftAt',
  'cancelledAt',
  'audience',
  'totalScore',
  'pwdVersion',
  'period',
  'capacity',
  'instructorId',
  'defaultTuition',
  'startsAt',
  'endsAt',
  'managesGlobalRoles',
  'title',
  'type',
  'approvalStatus',
  'resultsLocked',
  'recipientCount',
  'description',
  'value',
]);

export function isSecretKeyName(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

export function containsSecretValue(value: unknown, depth = 0): boolean {
  if (depth > 8) {
    // Fail closed on deeply nested objects so attackers cannot hide secrets beyond depth 8.
    return true;
  }
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value === 'string') {
    return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(value));
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsSecretValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSecretKeyName(k) || containsSecretValue(v, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Keeps only allowlisted non-PII, non-secret domain attributes for structured
 * audit `beforeData`/`afterData` snapshots (`03_vovinam_security_workflow_reports.sql`
 * `audit_fields`).
 */
export function sanitizeAuditSnapshot(
  data: Record<string, unknown> | null | undefined,
): Prisma.InputJsonValue | undefined {
  if (data === null || data === undefined) {
    return undefined;
  }
  const clean: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(data)) {
    if (!AUDIT_FIELD_ALLOWLIST.has(key) || raw === undefined) {
      continue;
    }
    if (isSecretKeyName(key) || containsSecretValue(raw)) {
      continue;
    }
    if (raw instanceof Date) {
      clean[key] = raw.toISOString();
    } else if (
      raw === null ||
      typeof raw === 'string' ||
      typeof raw === 'number' ||
      typeof raw === 'boolean' ||
      Array.isArray(raw) ||
      typeof raw === 'object'
    ) {
      clean[key] = raw;
    }
  }
  return Object.keys(clean).length > 0 ? (clean as Prisma.InputJsonValue) : undefined;
}
