import { BadRequestException } from '@nestjs/common';
import { AccountScope, Prisma } from '@prisma/client';
import type { CallerScope } from '../auth/scope/scope.service';
import {
  formatUtcDate,
  ISO_DATE_PATTERN,
  parseIsoDateParts,
  parseIsoDateToUtcMidnight,
  YYYY_MM_PATTERN,
} from '../classes/vietnam-time';
import { assertMoneyAmount } from './money';

export interface NormalizedBillingPeriod {
  periodDate: Date;
  nextMonthDate: Date;
  periodYmd: string;
  nextMonthYmd: string;
  month: number;
  year: number;
}

export interface TuitionPricingInput {
  baseAmount: number;
  adjustedBaseAmount?: number | null;
  reliefPercent?: number | null;
}

export interface TuitionPricingResult {
  baseAmount: number;
  adjustedBaseAmount: number | null;
  effectiveBase: number;
  reliefPercent: number;
  subtotal: number;
  discount: number;
  total: number;
}

/**
 * Normalizes `YYYY-MM` or `YYYY-MM-DD` billing periods into the UTC month-start
 * bucket (`YYYY-MM-01`) and exclusive upper bound (`nextMonthDate`).
 */
export function normalizeBillingPeriod(raw: string): NormalizedBillingPeriod {
  const trimmed = raw.trim();
  let year: number;
  let month: number;

  if (YYYY_MM_PATTERN.test(trimmed)) {
    const [yearStr, monthStr] = trimmed.split('-') as [string, string];
    year = Number(yearStr);
    month = Number(monthStr);
  } else {
    const parts = parseIsoDateParts(trimmed);
    year = parts.year;
    month = parts.month;
  }

  if (year < 2000 || year > 2100) {
    throw new BadRequestException('Billing period year must be between 2000 and 2100');
  }

  const periodDate = new Date(Date.UTC(year, month - 1, 1));
  const nextMonthDate = new Date(Date.UTC(year, month, 1));
  return {
    periodDate,
    nextMonthDate,
    periodYmd: formatUtcDate(periodDate),
    nextMonthYmd: formatUtcDate(nextMonthDate),
    month,
    year,
  };
}

/**
 * Matches BA `enrolled(student, class, period, true)`: non-cancelled enrollment
 * overlapping `[monthStartYmd, nextMonthStartYmd)` by at least one calendar day.
 */
export function isEnrollmentCoveringMonth(
  enrollment: { enrolledAt: Date; leftAt: Date | null; cancelledAt: Date | null },
  monthStartYmd: string,
  nextMonthStartYmd: string,
): boolean {
  if (enrollment.cancelledAt !== null) {
    return false;
  }
  const joinedOn = formatUtcDate(enrollment.enrolledAt);
  if (joinedOn >= nextMonthStartYmd) {
    return false;
  }
  if (enrollment.leftAt === null) {
    return true;
  }
  const leftOn = formatUtcDate(enrollment.leftAt);
  if (leftOn <= joinedOn) {
    return false;
  }
  return leftOn > monthStartYmd;
}

/**
 * Server-side tuition pricing: takes `adjustedBaseAmount ?? baseAmount`,
 * subtracts `reliefPercent` (0..100, up to 2 decimal places) using integer
 * basis-point arithmetic, and rounds once (half-away-from-zero) to integer VND.
 */
export function computeTuitionPricing(input: TuitionPricingInput): TuitionPricingResult {
  const baseAmount = assertMoneyAmount(input.baseAmount);
  const adjustedBaseAmount =
    input.adjustedBaseAmount === undefined || input.adjustedBaseAmount === null
      ? null
      : assertMoneyAmount(input.adjustedBaseAmount);
  const reliefPercent = input.reliefPercent ?? 0;

  if (!Number.isFinite(reliefPercent) || reliefPercent < 0 || reliefPercent > 100) {
    throw new BadRequestException('Relief percent must be between 0 and 100');
  }

  const effectiveBase = adjustedBaseAmount ?? baseAmount;
  const bps = Math.round(reliefPercent * 100);
  const total = Math.floor((effectiveBase * (10_000 - bps) + 5_000) / 10_000);

  return {
    baseAmount,
    adjustedBaseAmount,
    effectiveBase,
    reliefPercent,
    subtotal: effectiveBase,
    discount: effectiveBase - total,
    total,
  };
}

/**
 * Authority ranking for hierarchical relief approvals (`03_vovinam_security_workflow_reports.sql`):
 * ADMIN = 5, PROVINCE = 4, WARD = 3, CLUB = 2, ASSIGNED = 1, else 0.
 */
export function computeAuthorityLevel(roleCode: string, scopeLevel: AccountScope | null): number {
  if (roleCode === 'ADMIN') {
    return 5;
  }
  switch (scopeLevel) {
    case 'PROVINCE':
      return 4;
    case 'WARD':
      return 3;
    case 'CLUB':
      return 2;
    case 'ASSIGNED':
      return 1;
    default:
      return 0;
  }
}

export function isForeignKeyRestrictError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
    return true;
  }
  if (error instanceof Prisma.PrismaClientUnknownRequestError) {
    return error.message.includes('23001') || error.message.includes('23503');
  }
  return false;
}

export function isInvoiceNoUniqueError(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
    return false;
  }
  const target = error.meta?.target;
  if (Array.isArray(target)) {
    return target.some((entry) => entry === 'invoice_no' || entry === 'invoiceNo');
  }
  if (typeof target === 'string') {
    return target.includes('invoice_no') || target.includes('invoiceNo');
  }
  return error.message.includes('invoice_no') || error.message.includes('invoiceNo');
}

export function parseInvoiceDueDate(raw: string): Date {
  const trimmed = raw.trim();
  if (ISO_DATE_PATTERN.test(trimmed)) {
    return parseIsoDateToUtcMidnight(trimmed);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(`Invalid dueDate "${raw}"`);
  }
  return parsed;
}

/**
 * Builds a Prisma `ClassWhereInput` for staff scopes (`PROVINCE`/`WARD`/`CLUB`/`ASSIGNED`).
 * Returns `null` when the caller's unit set is empty (e.g. a 0-ward MASTER).
 */
export function buildStaffClassScopeWhere(
  callerId: string,
  scope: Exclude<CallerScope, { level: 'SELF' }>,
): Prisma.ClassWhereInput | null {
  if (scope.level === 'PROVINCE') {
    if (scope.provinceId === null) {
      return {};
    }
    return {
      OR: [{ clubId: null }, { club: { ward: { provinceId: scope.provinceId } } }],
    };
  }
  if (scope.level === 'WARD') {
    if (scope.wardIds.length === 0) {
      return null;
    }
    return {
      club: {
        wardId: { in: scope.wardIds },
        ...(scope.provinceId !== null ? { ward: { provinceId: scope.provinceId } } : {}),
      },
    };
  }
  if (scope.level === 'CLUB') {
    if (scope.clubId === null) {
      return null;
    }
    return { clubId: scope.clubId };
  }
  return {
    OR: [
      { instructorId: callerId },
      ...(scope.clubIds.length > 0 ? [{ clubId: { in: scope.clubIds } }] : []),
    ],
  };
}
