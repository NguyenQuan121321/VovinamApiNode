import { isValidPhone, normalizePhone, parseIdentifier } from './identifier';

describe('normalizePhone (UC-01.01 +84/84 -> 0)', () => {
  it('maps +84 and 84 country forms to the 0 prefix', () => {
    expect(normalizePhone('+84901234567')).toBe('0901234567');
    expect(normalizePhone('84901234567')).toBe('0901234567');
    expect(normalizePhone('+849012345678')).toBe('09012345678');
    expect(normalizePhone('849012345678')).toBe('09012345678');
  });

  it('strips spacing and punctuation noise before normalizing', () => {
    expect(normalizePhone('+84 90-123.4567')).toBe('0901234567');
    expect(normalizePhone('(84) 901 234 567')).toBe('0901234567');
    expect(normalizePhone('0901-234-567')).toBe('0901234567');
  });

  it('leaves 0-prefixed numbers and unrecognized values unchanged', () => {
    expect(normalizePhone('0901234567')).toBe('0901234567');
    // Too short to be "84 + 9 digits": treated as an unknown value, not mangled.
    expect(normalizePhone('8412345')).toBe('8412345');
    expect(normalizePhone('12345')).toBe('12345');
  });
});

describe('isValidPhone', () => {
  it('accepts 10-digit mobile and 9/11-digit legacy numbers', () => {
    expect(isValidPhone('0901234567')).toBe(true);
    expect(isValidPhone('02438291305')).toBe(true);
    expect(isValidPhone('098765432')).toBe(true);
  });

  it('rejects non-VN shapes', () => {
    expect(isValidPhone('901234567')).toBe(false);
    expect(isValidPhone('+84901234567')).toBe(false); // normalize first
    expect(isValidPhone('1234567890')).toBe(false);
    expect(isValidPhone('')).toBe(false);
  });
});

describe('parseIdentifier', () => {
  it('classifies emails case-insensitively', () => {
    expect(parseIdentifier('User@Example.com')).toEqual({
      kind: 'email',
      value: 'user@example.com',
    });
    expect(parseIdentifier('  user@example.com  ')).toEqual({
      kind: 'email',
      value: 'user@example.com',
    });
  });

  it('classifies phones through normalization', () => {
    expect(parseIdentifier('+84 901 234 567')).toEqual({ kind: 'phone', value: '0901234567' });
    expect(parseIdentifier('0923344556')).toEqual({ kind: 'phone', value: '0923344556' });
  });

  it('returns null for empty, malformed or implausible input', () => {
    expect(parseIdentifier('')).toBeNull();
    expect(parseIdentifier('   ')).toBeNull();
    expect(parseIdentifier('not-an-identifier')).toBeNull();
    expect(parseIdentifier('user@no-tld')).toBeNull();
    expect(parseIdentifier('12345')).toBeNull();
  });
});
