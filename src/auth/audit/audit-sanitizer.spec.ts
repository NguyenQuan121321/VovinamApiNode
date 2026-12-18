import {
  containsSecretValue,
  isSecretKeyName,
  sanitizeAuditSnapshot,
  SECURITY_AUTH_EVENT_LIST,
} from './audit-sanitizer';

describe('audit-sanitizer', () => {
  it('detects secret key names case-insensitively', () => {
    expect(isSecretKeyName('passwordHash')).toBe(true);
    expect(isSecretKeyName('JWT_SECRET')).toBe(true);
    expect(isSecretKeyName('api_key')).toBe(true);
    expect(isSecretKeyName('tuition_exempt_min_level')).toBe(false);
  });

  it('detects secret values in strings, arrays, and nested objects', () => {
    expect(containsSecretValue('-----BEGIN RSA PRIVATE KEY-----\nabc')).toBe(true);
    expect(containsSecretValue('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc12345')).toBe(
      true,
    );
    expect(containsSecretValue('Bearer supersecrettoken123456')).toBe(true);
    expect(containsSecretValue('redis://default:pass123@localhost:6379')).toBe(true);
    expect(containsSecretValue({ nested: [{ apiKey: '123' }] })).toBe(true);
    expect(containsSecretValue({ minLevel: 7, enabled: true })).toBe(false);
    expect(
      containsSecretValue({
        a: { b: { c: { d: { e: { f: { g: { h: { i: { j: 'deep' } } } } } } } } },
      }),
    ).toBe(true);
    expect(isSecretKeyName('cccd')).toBe(true);
    expect(isSecretKeyName('captchaAnswer')).toBe(true);
  });

  it('keeps only allowlisted domain fields and drops PII/secrets', () => {
    const now = new Date('2026-12-18T00:00:00.000Z');
    const result = sanitizeAuditSnapshot({
      id: 'id-1',
      status: 'PUBLISHED',
      version: 2,
      audience: 'ALL',
      publishedAt: now,
      createdAt: now,
      email: 'secret@example.com',
      phone: '0901234567',
      passwordHash: 'hash',
      value: { api_key: 'leak' },
      title: 'Valid Title',
    });
    expect(result).toEqual({
      id: 'id-1',
      status: 'PUBLISHED',
      version: 2,
      audience: 'ALL',
      title: 'Valid Title',
    });
  });

  it('returns undefined when no allowlisted fields remain', () => {
    expect(sanitizeAuditSnapshot(null)).toBeUndefined();
    expect(sanitizeAuditSnapshot({ email: 'a@b.c', phone: '0901' })).toBeUndefined();
  });

  it('exports security/auth events for scoped audit filtering', () => {
    expect(SECURITY_AUTH_EVENT_LIST).toContain('login');
    expect(SECURITY_AUTH_EVENT_LIST).toContain('token_reuse_detected');
    expect(SECURITY_AUTH_EVENT_LIST).toContain('system_setting_updated');
  });
});
