import { randomInt } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface WeeklySlot {
  weekday: number;
  startMinutes: number;
  endMinutes: number;
}

export interface RawScheduleSlot {
  weekday: number;
  startTime: string;
  endTime: string;
}

/** Generates an unambiguous 8-char read-only business code (W-xxxxxxxx or C-xxxxxxxx). */
export function generateEntityCode(prefix: 'W' | 'C'): string {
  let suffix = '';
  for (let i = 0; i < 8; i += 1) {
    suffix += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)] as string;
  }
  return `${prefix}-${suffix}`;
}

export function isUniqueConstraintError(
  error: unknown,
): Prisma.PrismaClientKnownRequestError | null {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return error;
  }
  return null;
}

/**
 * Handles FK RESTRICT violations across PostgreSQL <=17 (`P2003` / SQLSTATE 23503)
 * and PostgreSQL 18 (`PrismaClientUnknownRequestError` / SQLSTATE 23001).
 */
export function isForeignKeyRestrictError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
    return true;
  }
  if (
    error instanceof Prisma.PrismaClientUnknownRequestError &&
    (error.message.includes('23001') || error.message.includes('23503'))
  ) {
    return true;
  }
  return false;
}

/** Normalizes a venue name or key into a stable uppercase ASCII slug (max 150 chars). */
export function normalizeLocationKey(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 150);
}

export function parseTimeToMinutes(hhmm: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (match === null) {
    throw new BadRequestException(`Invalid time format "${hhmm}"; expected HH:mm`);
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours * 60 + minutes;
}

export function dateTimeToUtcMinutes(date: Date): number {
  return date.getUTCHours() * 60 + date.getUTCMinutes();
}

export function validateScheduleSlots(
  slots: readonly RawScheduleSlot[] | null | undefined,
): RawScheduleSlot[] | null | undefined {
  if (slots === undefined || slots === null) {
    return slots;
  }
  return slots.map((slot) => {
    const start = parseTimeToMinutes(slot.startTime);
    const end = parseTimeToMinutes(slot.endTime);
    if (start >= end) {
      throw new BadRequestException('Schedule slot startTime must be before endTime');
    }
    return { weekday: slot.weekday, startTime: slot.startTime, endTime: slot.endTime };
  });
}

export function extractJsonSlots(raw: unknown): WeeklySlot[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: WeeklySlot[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') {
      continue;
    }
    const candidate = item as Record<string, unknown>;
    const weekday = candidate['weekday'];
    const startTime = candidate['startTime'];
    const endTime = candidate['endTime'];
    if (
      typeof weekday !== 'number' ||
      !Number.isInteger(weekday) ||
      weekday < 0 ||
      weekday > 6 ||
      typeof startTime !== 'string' ||
      typeof endTime !== 'string'
    ) {
      continue;
    }
    try {
      const startMinutes = parseTimeToMinutes(startTime);
      const endMinutes = parseTimeToMinutes(endTime);
      if (startMinutes < endMinutes) {
        result.push({ weekday, startMinutes, endMinutes });
      }
    } catch {
      continue;
    }
  }
  return result;
}

export function hasSlotOverlap(a: readonly WeeklySlot[], b: readonly WeeklySlot[]): boolean {
  for (const slotA of a) {
    for (const slotB of b) {
      if (
        slotA.weekday === slotB.weekday &&
        slotA.startMinutes < slotB.endMinutes &&
        slotB.startMinutes < slotA.endMinutes
      ) {
        return true;
      }
    }
  }
  return false;
}
