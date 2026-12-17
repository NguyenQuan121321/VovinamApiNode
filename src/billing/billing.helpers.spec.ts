import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  buildStaffClassScopeWhere,
  computeAuthorityLevel,
  computeTuitionPricing,
  isEnrollmentCoveringMonth,
  isForeignKeyRestrictError,
  isInvoiceNoUniqueError,
  normalizeBillingPeriod,
  parseInvoiceDueDate,
} from './billing.helpers';

describe('billing.helpers', () => {
  describe('normalizeBillingPeriod', () => {
    it('normalizes YYYY-MM and YYYY-MM-DD to month-start UTC bounds', () => {
      const a = normalizeBillingPeriod('2026-10');
      expect(a.periodYmd).toBe('2026-10-01');
      expect(a.nextMonthYmd).toBe('2026-11-01');
      expect(a.month).toBe(10);
      expect(a.year).toBe(2026);

      const b = normalizeBillingPeriod(' 2026-10-18 ');
      expect(b.periodYmd).toBe('2026-10-01');
      expect(b.nextMonthYmd).toBe('2026-11-01');
    });

    it('rejects out-of-range years and invalid dates', () => {
      expect(() => normalizeBillingPeriod('1999-12')).toThrow(BadRequestException);
      expect(() => normalizeBillingPeriod('2101-01-01')).toThrow(BadRequestException);
      expect(() => normalizeBillingPeriod('2026-02-30')).toThrow(BadRequestException);
      expect(() => normalizeBillingPeriod('invalid')).toThrow(BadRequestException);
    });
  });

  describe('isEnrollmentCoveringMonth', () => {
    it('matches half-open [joinedOn, leftOn) overlap with month [start, nextStart)', () => {
      expect(
        isEnrollmentCoveringMonth(
          { enrolledAt: new Date('2026-10-31T00:00:00Z'), leftAt: null, cancelledAt: null },
          '2026-10-01',
          '2026-11-01',
        ),
      ).toBe(true);
      expect(
        isEnrollmentCoveringMonth(
          { enrolledAt: new Date('2026-11-01T00:00:00Z'), leftAt: null, cancelledAt: null },
          '2026-10-01',
          '2026-11-01',
        ),
      ).toBe(false);
      expect(
        isEnrollmentCoveringMonth(
          {
            enrolledAt: new Date('2026-09-01T00:00:00Z'),
            leftAt: new Date('2026-10-01T00:00:00Z'),
            cancelledAt: null,
          },
          '2026-10-01',
          '2026-11-01',
        ),
      ).toBe(false);
      expect(
        isEnrollmentCoveringMonth(
          {
            enrolledAt: new Date('2026-09-01T00:00:00Z'),
            leftAt: new Date('2026-10-02T00:00:00Z'),
            cancelledAt: null,
          },
          '2026-10-01',
          '2026-11-01',
        ),
      ).toBe(true);
      expect(
        isEnrollmentCoveringMonth(
          {
            enrolledAt: new Date('2026-10-10T00:00:00Z'),
            leftAt: new Date('2026-10-10T00:00:00Z'),
            cancelledAt: null,
          },
          '2026-10-01',
          '2026-11-01',
        ),
      ).toBe(false);
      expect(
        isEnrollmentCoveringMonth(
          {
            enrolledAt: new Date('2026-10-01T00:00:00Z'),
            leftAt: null,
            cancelledAt: new Date('2026-10-02T00:00:00Z'),
          },
          '2026-10-01',
          '2026-11-01',
        ),
      ).toBe(false);
    });
  });

  describe('computeTuitionPricing', () => {
    it('computes single-rounded integer VND using adjustedBaseAmount ?? baseAmount', () => {
      expect(
        computeTuitionPricing({ baseAmount: 400_000, adjustedBaseAmount: null, reliefPercent: 25 }),
      ).toEqual({
        baseAmount: 400_000,
        adjustedBaseAmount: null,
        effectiveBase: 400_000,
        reliefPercent: 25,
        subtotal: 400_000,
        discount: 100_000,
        total: 300_000,
      });

      expect(
        computeTuitionPricing({ baseAmount: 400_000, adjustedBaseAmount: 105, reliefPercent: 50 }),
      ).toMatchObject({ subtotal: 105, discount: 52, total: 53 });

      expect(computeTuitionPricing({ baseAmount: 400_000, reliefPercent: 100 })).toMatchObject({
        subtotal: 400_000,
        discount: 400_000,
        total: 0,
      });
    });

    it('rejects invalid relief percents', () => {
      expect(() => computeTuitionPricing({ baseAmount: 400_000, reliefPercent: -1 })).toThrow(
        BadRequestException,
      );
      expect(() => computeTuitionPricing({ baseAmount: 400_000, reliefPercent: 101 })).toThrow(
        BadRequestException,
      );
    });
  });

  describe('authority, error matchers, dueDate & class scope helpers', () => {
    it('orders authority levels ADMIN > PROVINCE > WARD > CLUB > ASSIGNED > SELF', () => {
      expect(computeAuthorityLevel('ADMIN', 'PROVINCE')).toBe(5);
      expect(computeAuthorityLevel('CUSTOM_PROV', 'PROVINCE')).toBe(4);
      expect(computeAuthorityLevel('MASTER', 'WARD')).toBe(3);
      expect(computeAuthorityLevel('CLUB_LEAD', 'CLUB')).toBe(2);
      expect(computeAuthorityLevel('INSTRUCTOR', 'ASSIGNED')).toBe(1);
      expect(computeAuthorityLevel('STUDENT', 'SELF')).toBe(0);
      expect(computeAuthorityLevel('UNKNOWN', null)).toBe(0);
    });

    it('detects PG16 P2003 and PG18 23001 FK restrict errors', () => {
      const p2003 = new Prisma.PrismaClientKnownRequestError('fk', {
        code: 'P2003',
        clientVersion: '6.12.0',
      });
      expect(isForeignKeyRestrictError(p2003)).toBe(true);
      const pg18 = new Prisma.PrismaClientUnknownRequestError('SQLSTATE 23001 restrict', {
        clientVersion: '6.12.0',
      });
      expect(isForeignKeyRestrictError(pg18)).toBe(true);
      expect(isForeignKeyRestrictError(new Error('other'))).toBe(false);
    });

    it('identifies invoice_no unique violations specifically', () => {
      const invNoErr = new Prisma.PrismaClientKnownRequestError('uq', {
        code: 'P2002',
        clientVersion: '6.12.0',
        meta: { target: ['invoice_no'] },
      });
      const periodErr = new Prisma.PrismaClientKnownRequestError('uq', {
        code: 'P2002',
        clientVersion: '6.12.0',
        meta: { target: ['student_id', 'class_id', 'period'] },
      });
      expect(isInvoiceNoUniqueError(invNoErr)).toBe(true);
      expect(isInvoiceNoUniqueError(periodErr)).toBe(false);
    });

    it('parses ISO dates and datetimes for dueDate', () => {
      expect(parseInvoiceDueDate('2026-10-15').toISOString()).toBe('2026-10-15T00:00:00.000Z');
      expect(parseInvoiceDueDate('2026-10-15T12:30:00.000Z').toISOString()).toBe(
        '2026-10-15T12:30:00.000Z',
      );
      expect(() => parseInvoiceDueDate('not-a-date')).toThrow(BadRequestException);
    });

    it('builds staff class scope filters for all non-SELF levels', () => {
      expect(buildStaffClassScopeWhere('u-1', { level: 'PROVINCE', provinceId: null })).toEqual({});
      expect(
        buildStaffClassScopeWhere('u-1', { level: 'WARD', provinceId: 'p-1', wardIds: [] }),
      ).toBeNull();
      expect(
        buildStaffClassScopeWhere('u-1', { level: 'CLUB', provinceId: 'p-1', clubId: null }),
      ).toBeNull();
      expect(
        buildStaffClassScopeWhere('u-1', {
          level: 'ASSIGNED',
          provinceId: 'p-1',
          clubIds: ['c-1'],
          classIds: [],
        }),
      ).toEqual({ OR: [{ instructorId: 'u-1' }, { clubId: { in: ['c-1'] } }] });
    });
  });
});
