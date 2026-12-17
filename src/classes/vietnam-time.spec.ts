import { BadRequestException } from '@nestjs/common';
import {
  addDaysToYmd,
  calculateAgeYears,
  formatUtcDate,
  formatVietnamTime,
  getVietnamTodayDateString,
  getVietnamWeekday,
  parseIsoDateParts,
  parseIsoDateToUtcMidnight,
  vietnamDateTimeToUtc,
} from './vietnam-time';

describe('vietnam-time helpers', () => {
  it('converts Vietnam local date+time to UTC and back across midnight boundary', () => {
    // 2026-12-21 05:30 ICT (UTC+7) === 2026-12-20 22:30 UTC
    const utc = vietnamDateTimeToUtc('2026-12-21', '05:30');
    expect(utc.toISOString()).toBe('2026-12-20T22:30:00.000Z');
    expect(formatVietnamTime(utc)).toBe('05:30');
    expect(getVietnamTodayDateString(utc)).toBe('2026-12-21');
  });

  it('rejects invalid calendar dates and malformed times', () => {
    expect(() => parseIsoDateParts('2026-02-30')).toThrow(BadRequestException);
    expect(() => parseIsoDateParts('2026/12/21')).toThrow(BadRequestException);
    expect(() => vietnamDateTimeToUtc('2026-12-21', '25:00')).toThrow(BadRequestException);
  });

  it('adds days, computes Vietnam weekday, and formats UTC dates', () => {
    expect(addDaysToYmd('2026-12-28', 7)).toBe('2027-01-04');
    // 2026-12-21 is Monday (1)
    expect(getVietnamWeekday('2026-12-21')).toBe(1);
    expect(formatUtcDate(parseIsoDateToUtcMidnight('2026-12-21'))).toBe('2026-12-21');
  });

  it('calculates exact calendar age on Vietnam today and rejects future DOB', () => {
    const now = vietnamDateTimeToUtc('2026-12-17', '10:00');
    expect(calculateAgeYears(parseIsoDateToUtcMidnight('2008-12-17'), now)).toBe(18);
    expect(calculateAgeYears(parseIsoDateToUtcMidnight('2008-12-18'), now)).toBe(17);
    expect(() => calculateAgeYears(parseIsoDateToUtcMidnight('2026-12-18'), now)).toThrow(
      BadRequestException,
    );
    expect(() => calculateAgeYears(new Date('invalid'), now)).toThrow(BadRequestException);
  });
});
