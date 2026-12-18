import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CallerScope } from '../auth/scope/scope.service';

export function isForeignKeyRestrictError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
    return true;
  }
  if (error instanceof Prisma.PrismaClientUnknownRequestError) {
    return error.message.includes('23001') || error.message.includes('23503');
  }
  return false;
}

export function roundScore(value: number): number {
  return Math.round(value * 100) / 100;
}

export function assertFiniteNonNegativeScore(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000) {
    throw new BadRequestException(`${fieldName} must be a finite non-negative number`);
  }
  return roundScore(value);
}

export function computeTotalScore(
  quyen: number,
  theoryFitness: number,
  basic: number,
  sparring: number,
): number {
  return roundScore(quyen + theoryFitness + basic + sparring);
}

export function parseExaminerIds(raw: string | null | undefined): string[] {
  if (raw === null || raw === undefined || raw.trim() === '') {
    return [];
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((v): v is string => typeof v === 'string' && v.trim() !== '');
      }
    } catch {
      return [];
    }
  }
  return trimmed
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

export function serializeExaminerIds(input: string | string[] | undefined): string | undefined {
  if (input === undefined) {
    return undefined;
  }
  if (Array.isArray(input)) {
    const cleaned = input.map((item) => {
      if (typeof item !== 'string' || item.trim() === '') {
        throw new BadRequestException('examinerIds entries must be non-empty strings');
      }
      return item.trim();
    });
    return JSON.stringify([...new Set(cleaned)]);
  }
  if (typeof input !== 'string') {
    throw new BadRequestException('examinerIds must be a string or array of strings');
  }
  return input.trim();
}

export interface ScopedExamTarget {
  provinceId: string | null;
  wardId: string | null;
  hostClubId: string | null;
  hostClub?: { wardId: string; ward?: { provinceId: string } } | null;
}

export function resolveExamWardId(exam: ScopedExamTarget): string | null {
  return exam.wardId ?? exam.hostClub?.wardId ?? null;
}

export function resolveExamProvinceId(exam: ScopedExamTarget): string | null {
  return exam.provinceId ?? exam.hostClub?.ward?.provinceId ?? null;
}

export function buildExamReadScopeWhere(scope: CallerScope): Prisma.BeltExamWhereInput | null {
  const provinceFilter = (provinceId: string | null): Prisma.BeltExamWhereInput =>
    provinceId === null ? {} : { OR: [{ provinceId }, { provinceId: null }] };

  if (scope.level === 'PROVINCE') {
    return provinceFilter(scope.provinceId);
  }
  if (scope.level === 'WARD') {
    if (scope.wardIds.length === 0) {
      return null;
    }
    return {
      ...provinceFilter(scope.provinceId),
      AND: [
        {
          OR: [
            { wardId: { in: scope.wardIds } },
            { hostClub: { wardId: { in: scope.wardIds } } },
            { approvalStatus: 'APPROVED' },
            { examScope: 'PROVINCE', wardId: null, hostClubId: null },
            { wardId: null, hostClubId: null },
            { candidates: { some: { sourceWardId: { in: scope.wardIds } } } },
            { candidates: { some: { club: { wardId: { in: scope.wardIds } } } } },
          ],
        },
      ],
    };
  }
  if (scope.level === 'CLUB') {
    if (scope.clubId === null) {
      return null;
    }
    return {
      ...provinceFilter(scope.provinceId),
      AND: [
        {
          OR: [
            { hostClubId: scope.clubId },
            { wardId: null, hostClubId: null },
            { candidates: { some: { clubId: scope.clubId } } },
          ],
        },
      ],
    };
  }
  if (scope.level === 'ASSIGNED') {
    return provinceFilter(scope.provinceId);
  }
  return {
    ...provinceFilter(scope.provinceId),
    AND: [
      {
        OR: [
          { status: { in: ['OPEN', 'CLOSED', 'COMPLETED'] } },
          { approvalStatus: 'APPROVED' },
          ...(scope.studentIds.length > 0
            ? [{ candidates: { some: { studentId: { in: scope.studentIds } } } }]
            : []),
        ],
      },
    ],
  };
}

/**
 * Checks whether the caller belongs to the exam's organizing unit (province admin
 * or organizing ward master). Foreign units receive uniform 404.
 */
export function assertCanManageExam(scope: CallerScope, exam: ScopedExamTarget): void {
  const examProvinceId = resolveExamProvinceId(exam);
  const examWardId = resolveExamWardId(exam);

  if (scope.level === 'PROVINCE') {
    if (
      scope.provinceId !== null &&
      examProvinceId !== null &&
      examProvinceId !== scope.provinceId
    ) {
      throw new NotFoundException('Not found');
    }
    return;
  }
  if (scope.level === 'WARD') {
    if (
      (scope.provinceId !== null &&
        examProvinceId !== null &&
        examProvinceId !== scope.provinceId) ||
      examWardId === null ||
      !scope.wardIds.includes(examWardId)
    ) {
      throw new NotFoundException('Not found');
    }
    return;
  }
  throw new NotFoundException('Not found');
}

export interface ParsedCsvResultRow {
  rowNumber: number;
  studentCode: string;
  quyenScore: unknown;
  theoryFitnessScore: unknown;
  basicScore: unknown;
  sparringScore: unknown;
  note?: string;
  classId?: string;
  proposalId?: string;
}

function splitCsvRecords(csv: string): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < csv.length; i += 1) {
    const ch = csv[i] as string;
    if (inQuotes) {
      if (ch === '"' && csv[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(current.trim());
      current = '';
    } else if (ch === '\r') {
      if (csv[i + 1] === '\n') {
        i += 1;
      }
      row.push(current.trim());
      if (row.some((c) => c !== '')) {
        records.push(row);
      }
      row = [];
      current = '';
    } else if (ch === '\n') {
      row.push(current.trim());
      if (row.some((c) => c !== '')) {
        records.push(row);
      }
      row = [];
      current = '';
    } else {
      current += ch;
    }
  }
  if (inQuotes) {
    throw new BadRequestException('Malformed CSV: unterminated quoted string');
  }
  if (current !== '' || row.length > 0) {
    row.push(current.trim());
    if (row.some((c) => c !== '')) {
      records.push(row);
    }
  }
  return records;
}

function sanitizeCsvTextCell(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  return /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
}

function parseOptionalNumber(raw: string | undefined): unknown {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  return Number(raw);
}

export function parseExamResultsCsv(csv: string): ParsedCsvResultRow[] {
  const cleaned = csv.replace(/^\uFEFF/, '');
  const records = splitCsvRecords(cleaned);
  if (records.length < 2) {
    throw new BadRequestException('CSV must contain a header row and at least one data row');
  }
  if (records.length - 1 > 500) {
    throw new BadRequestException('Import payload must contain between 1 and 500 rows');
  }
  const headers = records[0] as string[];
  const idxOf = (name: string) => headers.indexOf(name);
  const studentCodeIdx = idxOf('studentCode');
  const quyenIdx = idxOf('quyenScore');
  const theoryIdx = idxOf('theoryFitnessScore');
  const basicIdx = idxOf('basicScore');
  const sparringIdx = idxOf('sparringScore');
  const noteIdx = idxOf('note');
  const classIdIdx = idxOf('classId');
  const proposalIdIdx = idxOf('proposalId');

  if (
    studentCodeIdx === -1 ||
    quyenIdx === -1 ||
    theoryIdx === -1 ||
    basicIdx === -1 ||
    sparringIdx === -1
  ) {
    throw new BadRequestException(
      'CSV header must include studentCode, quyenScore, theoryFitnessScore, basicScore, sparringScore',
    );
  }

  return records.slice(1).map((cells, index) => {
    const rawCode = cells[studentCodeIdx] ?? '';
    const note = noteIdx >= 0 ? sanitizeCsvTextCell(cells[noteIdx]) : undefined;
    const classId = classIdIdx >= 0 && cells[classIdIdx] ? cells[classIdIdx] : undefined;
    const proposalId =
      proposalIdIdx >= 0 && cells[proposalIdIdx] ? cells[proposalIdIdx] : undefined;
    return {
      rowNumber: index + 1,
      studentCode: rawCode,
      quyenScore: parseOptionalNumber(cells[quyenIdx]),
      theoryFitnessScore: parseOptionalNumber(cells[theoryIdx]),
      basicScore: parseOptionalNumber(cells[basicIdx]),
      sparringScore: parseOptionalNumber(cells[sparringIdx]),
      ...(note !== undefined ? { note } : {}),
      ...(classId !== undefined ? { classId } : {}),
      ...(proposalId !== undefined ? { proposalId } : {}),
    };
  });
}
