import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  assertCanManageExam,
  assertFiniteNonNegativeScore,
  buildExamReadScopeWhere,
  computeTotalScore,
  isForeignKeyRestrictError,
  parseExamResultsCsv,
  parseExaminerIds,
  serializeExaminerIds,
} from './exams.helpers';

describe('exams.helpers', () => {
  it('detects PG16 and PG18 foreign key restrict errors', () => {
    expect(
      isForeignKeyRestrictError(
        new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: '6.12.0' }),
      ),
    ).toBe(true);
    expect(
      isForeignKeyRestrictError(
        new Prisma.PrismaClientUnknownRequestError('23001 restrict', { clientVersion: '6.12.0' }),
      ),
    ).toBe(true);
    expect(isForeignKeyRestrictError(new Error('other'))).toBe(false);
  });

  it('validates scores and computes totalScore', () => {
    expect(assertFiniteNonNegativeScore(8.555, 'quyenScore')).toBe(8.56);
    expect(() => assertFiniteNonNegativeScore(-1, 'quyenScore')).toThrow(BadRequestException);
    expect(() => assertFiniteNonNegativeScore(Number.POSITIVE_INFINITY, 'quyenScore')).toThrow(
      BadRequestException,
    );
    expect(computeTotalScore(8.5, 8, 8.5, 7.5)).toBe(32.5);
  });

  it('parses and serializes examinerIds in JSON and CSV formats', () => {
    expect(parseExaminerIds(null)).toEqual([]);
    expect(parseExaminerIds('["u-1","u-2"]')).toEqual(['u-1', 'u-2']);
    expect(parseExaminerIds('[bad-json')).toEqual([]);
    expect(parseExaminerIds('u-1, u-2')).toEqual(['u-1', 'u-2']);

    expect(serializeExaminerIds(undefined)).toBeUndefined();
    expect(serializeExaminerIds(['u-1', 'u-1', 'u-2'])).toBe('["u-1","u-2"]');
    expect(serializeExaminerIds('u-1,u-2')).toBe('u-1,u-2');
    expect(() => serializeExaminerIds(['  '])).toThrow(BadRequestException);
  });

  it('builds read scope filters across all CallerScope levels and enforces assertCanManageExam', () => {
    expect(buildExamReadScopeWhere({ level: 'PROVINCE', provinceId: 'p-1' })).toBeDefined();
    expect(buildExamReadScopeWhere({ level: 'WARD', provinceId: 'p-1', wardIds: [] })).toBeNull();
    const ward2Where = buildExamReadScopeWhere({
      level: 'WARD',
      provinceId: 'p-1',
      wardIds: ['ward-2'],
    });
    expect((ward2Where as { AND: Array<{ OR: unknown[] }> }).AND[0]?.OR).toContainEqual({
      approvalStatus: 'APPROVED',
    });

    expect(buildExamReadScopeWhere({ level: 'CLUB', provinceId: 'p-1', clubId: null })).toBeNull();
    expect(
      buildExamReadScopeWhere({ level: 'CLUB', provinceId: 'p-1', clubId: 'c-1' }),
    ).toBeDefined();
    expect(
      buildExamReadScopeWhere({
        level: 'ASSIGNED',
        provinceId: 'p-1',
        clubIds: ['c-1'],
        classIds: [],
      }),
    ).toBeDefined();
    expect(
      buildExamReadScopeWhere({
        level: 'SELF',
        provinceId: 'p-1',
        personId: null,
        studentIds: ['sp-1'],
      }),
    ).toBeDefined();

    expect(() =>
      assertCanManageExam(
        { level: 'WARD', provinceId: 'prov-1', wardIds: ['ward-2'] },
        { provinceId: 'prov-1', wardId: 'ward-1', hostClubId: null },
      ),
    ).toThrow(NotFoundException);
    expect(() =>
      assertCanManageExam(
        { level: 'PROVINCE', provinceId: 'prov-2' },
        { provinceId: 'prov-1', wardId: 'ward-1', hostClubId: null },
      ),
    ).toThrow(NotFoundException);
    expect(() =>
      assertCanManageExam(
        { level: 'CLUB', provinceId: 'prov-1', clubId: 'c-1' },
        { provinceId: 'prov-1', wardId: 'ward-1', hostClubId: 'c-1' },
      ),
    ).toThrow(NotFoundException);
    expect(() =>
      assertCanManageExam(
        { level: 'WARD', provinceId: 'prov-1', wardIds: ['ward-1'] },
        { provinceId: 'prov-1', wardId: 'ward-1', hostClubId: null },
      ),
    ).not.toThrow();
  });

  it('parses UTF-8 BOM CSV rows with quoted notes and validates headers', () => {
    expect(() => parseExamResultsCsv('onlyheader')).toThrow(BadRequestException);
    expect(() => parseExamResultsCsv('studentCode,other\nVS-1,2')).toThrow(BadRequestException);
    const rows = parseExamResultsCsv(
      '\uFEFFstudentCode,quyenScore,theoryFitnessScore,basicScore,sparringScore,note\r\nVS-1,8,8.5,9,7,"Good, ""solid"" form"\r\n',
    );
    expect(rows).toEqual([
      {
        rowNumber: 1,
        studentCode: 'VS-1',
        quyenScore: 8,
        theoryFitnessScore: 8.5,
        basicScore: 9,
        sparringScore: 7,
        note: 'Good, "solid" form',
      },
    ]);
  });
});
