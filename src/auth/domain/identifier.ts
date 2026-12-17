/**
 * Login identifier handling (UC-01.01 v20): one credential field may carry an
 * email or a Vietnamese phone number. Normalization is pure and shared by the
 * login flow, the profile flow and the R8 phone cap so every path compares the
 * same canonical value.
 */

export type IdentifierKind = 'email' | 'phone';

/** A parsed identifier: the canonical value plus how it was classified. */
export interface Identifier {
  kind: IdentifierKind;
  /** Email (lowercased) or normalized phone (0-prefixed, digits only). */
  value: string;
}

/** Characters commonly inserted into phone numbers when typed or copied. */
const PHONE_NOISE = /[\s\-().]/g;
/** Vietnamese mobile numbers: 0 + 9 digits (03/05/07/08/09 prefixes included). */
const VN_PHONE = /^0\d{9}$/;
/** Landlines (0 + 9..10 digits) stay acceptable: legacy contacts may hold them. */
const VN_PHONE_LEGACY = /^0\d{8,10}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Normalizes a Vietnamese phone to the canonical 0-prefixed form: +84 / 84
 * country forms map to 0 (UC-01.01: "normalize +84/84 prefix to 0"). Noise characters
 * are stripped first. Values that are not recognizable Vietnamese numbers come
 * back unchanged — the caller decides whether that is an error.
 */
export function normalizePhone(raw: string): string {
  const cleaned = raw.replace(PHONE_NOISE, '');
  if (cleaned.startsWith('+84')) {
    return `0${cleaned.slice(3)}`;
  }
  if (cleaned.startsWith('84') && cleaned.length >= 11 && cleaned.length <= 12) {
    return `0${cleaned.slice(2)}`;
  }
  return cleaned;
}

/** True when the value is a plausible stored/contact phone number. */
export function isValidPhone(value: string): boolean {
  return VN_PHONE.test(value) || VN_PHONE_LEGACY.test(value);
}

/**
 * Classifies and canonicalizes a login identifier. Anything containing `@` is an
 * email (case-insensitive); everything else is treated as a phone. `null` when
 * the input is empty or — for phones — not a plausible number after cleanup,
 * so malformed input is rejected before any lookup or counter touches Redis.
 */
export function parseIdentifier(raw: string): Identifier | null {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return null;
  }
  if (trimmed.includes('@')) {
    const value = trimmed.toLowerCase();
    return EMAIL.test(value) ? { kind: 'email', value } : null;
  }
  const value = normalizePhone(trimmed);
  return isValidPhone(value) ? { kind: 'phone', value } : null;
}
