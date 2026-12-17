import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  dateTimeToUtcMinutes,
  extractJsonSlots,
  generateEntityCode,
  hasSlotOverlap,
  isForeignKeyRestrictError,
  isUniqueConstraintError,
  normalizeLocationKey,
  parseTimeToMinutes,
  validateScheduleSlots,
} from './organization.helpers';

describe('organization.helpers', () => {
  it('generates server-side W- and C- codes using unambiguous alphabet', () => {
    expect(generateEntityCode('W')).toMatch(/^W-[A-HJ-NP-Z2-9]{8}$/);
    expect(generateEntityCode('C')).toMatch(/^C-[A-HJ-NP-Z2-9]{8}$/);
  });

  it('detects P2002 unique constraint errors', () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: '6.12.0',
    });
    const p2003 = new Prisma.PrismaClientKnownRequestError('fk', {
      code: 'P2003',
      clientVersion: '6.12.0',
    });
    expect(isUniqueConstraintError(p2002)).toBe(p2002);
    expect(isUniqueConstraintError(p2003)).toBeNull();
    expect(isUniqueConstraintError(new Error('other'))).toBeNull();
  });

  it('detects FK RESTRICT errors for both PostgreSQL <=17 and PostgreSQL 18', () => {
    const pg16 = new Prisma.PrismaClientKnownRequestError('fk', {
      code: 'P2003',
      clientVersion: '6.12.0',
    });
    const pg18 = new Prisma.PrismaClientUnknownRequestError('ERROR: SQLSTATE 23001 restrict', {
      clientVersion: '6.12.0',
    });
    const pg17Raw = new Prisma.PrismaClientUnknownRequestError('ERROR: 23503 fk', {
      clientVersion: '6.12.0',
    });
    expect(isForeignKeyRestrictError(pg16)).toBe(true);
    expect(isForeignKeyRestrictError(pg18)).toBe(true);
    expect(isForeignKeyRestrictError(pg17Raw)).toBe(true);
    expect(isForeignKeyRestrictError(new Error('boom'))).toBe(false);
  });

  it('normalizes Vietnamese venue names to uppercase locationKey slugs', () => {
    expect(normalizeLocationKey('Nhà thi đấu Quận 1 — Sân Đỏ')).toBe('NHA-THI-DAU-QUAN-1-SAN-DO');
    expect(normalizeLocationKey('   ')).toBe('');
  });

  it('parses and validates schedule slots and detects overlaps', () => {
    expect(parseTimeToMinutes('18:30')).toBe(1110);
    expect(() => parseTimeToMinutes('25:00')).toThrow(BadRequestException);
    expect(dateTimeToUtcMinutes(new Date('1970-01-01T18:30:00.000Z'))).toBe(1110);

    expect(validateScheduleSlots(undefined)).toBeUndefined();
    expect(validateScheduleSlots(null)).toBeNull();
    expect(validateScheduleSlots([{ weekday: 1, startTime: '18:00', endTime: '19:30' }])).toEqual([
      { weekday: 1, startTime: '18:00', endTime: '19:30' },
    ]);
    expect(() =>
      validateScheduleSlots([{ weekday: 1, startTime: '19:30', endTime: '18:00' }]),
    ).toThrow(BadRequestException);

    const parsed = extractJsonSlots([
      { weekday: 1, startTime: '18:00', endTime: '19:30' },
      { weekday: 9, startTime: '18:00', endTime: '19:30' },
      { weekday: 2, startTime: 'bad', endTime: '19:30' },
      null,
      'invalid',
    ]);
    expect(parsed).toEqual([{ weekday: 1, startMinutes: 1080, endMinutes: 1170 }]);
    expect(extractJsonSlots('not-an-array')).toEqual([]);

    expect(
      hasSlotOverlap(
        [{ weekday: 1, startMinutes: 1080, endMinutes: 1170 }],
        [{ weekday: 1, startMinutes: 1140, endMinutes: 1200 }],
      ),
    ).toBe(true);
    expect(
      hasSlotOverlap(
        [{ weekday: 1, startMinutes: 1080, endMinutes: 1170 }],
        [{ weekday: 1, startMinutes: 1170, endMinutes: 1260 }],
      ),
    ).toBe(false);
  });
});
