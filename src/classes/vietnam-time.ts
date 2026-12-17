import { BadRequestException } from '@nestjs/common';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;

export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const YYYY_MM_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface CalendarDateParts {
  year: number;
  month: number;
  day: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function getVietnamDateParts(now: Date = new Date()): CalendarDateParts {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  return {
    year: vn.getUTCFullYear(),
    month: vn.getUTCMonth() + 1,
    day: vn.getUTCDate(),
  };
}

export function getVietnamTodayDateString(now: Date = new Date()): string {
  const parts = getVietnamDateParts(now);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

export function parseIsoDateParts(ymd: string): CalendarDateParts {
  const match = ISO_DATE_PATTERN.exec(ymd);
  if (match === null) {
    throw new BadRequestException(`Invalid date "${ymd}"; expected YYYY-MM-DD`);
  }
  const [yearStr, monthStr, dayStr] = ymd.split('-') as [string, string, string];
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new BadRequestException(`Invalid calendar date "${ymd}"`);
  }
  return { year, month, day };
}

export function parseIsoDateToUtcMidnight(ymd: string): Date {
  const { year, month, day } = parseIsoDateParts(ymd);
  return new Date(Date.UTC(year, month - 1, day));
}

export function formatUtcDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

export function vietnamDateTimeToUtc(ymd: string, hhmm: string): Date {
  const { year, month, day } = parseIsoDateParts(ymd);
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (match === null) {
    throw new BadRequestException(`Invalid time "${hhmm}"; expected HH:mm`);
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return new Date(Date.UTC(year, month - 1, day, hours, minutes) - VN_OFFSET_MS);
}

export function formatVietnamTime(date: Date): string {
  const vn = new Date(date.getTime() + VN_OFFSET_MS);
  return `${pad2(vn.getUTCHours())}:${pad2(vn.getUTCMinutes())}`;
}

export function getVietnamWeekday(ymd: string): number {
  return parseIsoDateToUtcMidnight(ymd).getUTCDay();
}

export function addDaysToYmd(ymd: string, days: number): string {
  const base = parseIsoDateToUtcMidnight(ymd);
  return formatUtcDate(new Date(base.getTime() + days * DAY_MS));
}

export function calculateAgeYears(dob: Date, now: Date = new Date()): number {
  if (Number.isNaN(dob.getTime())) {
    throw new BadRequestException('Invalid date of birth');
  }
  const today = getVietnamDateParts(now);
  const birthYear = dob.getUTCFullYear();
  const birthMonth = dob.getUTCMonth() + 1;
  const birthDay = dob.getUTCDate();

  if (
    birthYear > today.year ||
    (birthYear === today.year &&
      (birthMonth > today.month || (birthMonth === today.month && birthDay > today.day)))
  ) {
    throw new BadRequestException('Date of birth cannot be in the future');
  }

  let age = today.year - birthYear;
  if (today.month < birthMonth || (today.month === birthMonth && today.day < birthDay)) {
    age -= 1;
  }
  return age;
}
