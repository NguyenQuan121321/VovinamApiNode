import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ScopeService } from '../auth/scope/scope.service';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertReportFiltersInScope,
  buildScopedClassWhere,
  resolveReportMonth,
} from './reports.helpers';

describe('reports.helpers', () => {
  it('resolves explicit YYYY-MM month and Vietnam UTC window', () => {
    const res = resolveReportMonth('2026-12');
    expect(res.month).toBe('2026-12');
    expect(res.year).toBe(2026);
    expect(res.monthNum).toBe(12);
    expect(res.monthStartYmd).toBe('2026-12-01');
    expect(res.nextMonthStartYmd).toBe('2027-01-01');
    expect(res.vnStartUtc.toISOString()).toBe('2026-11-30T17:00:00.000Z');
    expect(res.vnEndUtc.toISOString()).toBe('2026-12-31T17:00:00.000Z');
  });

  it('rejects invalid month strings', () => {
    expect(() => resolveReportMonth('2026-13')).toThrow(BadRequestException);
    expect(() => resolveReportMonth('1999-01')).toThrow(BadRequestException);
  });

  it('returns null class where for 0-ward MASTER and empty SELF studentIds', () => {
    expect(
      buildScopedClassWhere('m-1', { level: 'WARD', provinceId: 'p-1', wardIds: [] }, {}),
    ).toBeNull();
    expect(
      buildScopedClassWhere(
        's-1',
        { level: 'SELF', provinceId: 'p-1', personId: null, studentIds: [] },
        {},
      ),
    ).toBeNull();
  });

  it('throws 404 for SELF caller probing foreign ward/club/class filters', async () => {
    const prisma = {
      enrollment: { count: jest.fn().mockResolvedValue(0) },
      club: { count: jest.fn().mockResolvedValue(0) },
      class: { count: jest.fn().mockResolvedValue(0) },
    } as unknown as PrismaService;
    const scope = {
      assertCanAccessWard: jest.fn(),
      assertCanAccessClub: jest.fn(),
      assertCanAccessClass: jest.fn(),
    } as unknown as ScopeService;
    const student: AuthenticatedUser = { id: 'u-1', role: 'STUDENT', sessionId: 's', jti: 'j' };
    const selfScope = {
      level: 'SELF' as const,
      provinceId: 'p-1',
      personId: 'per-1',
      studentIds: ['stu-1'],
    };

    await expect(
      assertReportFiltersInScope(prisma, scope, student, selfScope, { wardId: 'w-foreign' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      assertReportFiltersInScope(prisma, scope, student, selfScope, { clubId: 'c-foreign' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      assertReportFiltersInScope(prisma, scope, student, selfScope, { classId: 'cls-foreign' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('validates ward/club/class filters for PROVINCE, CLUB, and ASSIGNED scopes', async () => {
    const prisma = {
      enrollment: { count: jest.fn().mockResolvedValue(1) },
      club: { count: jest.fn().mockResolvedValue(0) },
      class: { count: jest.fn().mockResolvedValue(0) },
    } as unknown as PrismaService;
    const scope = {
      assertCanAccessWard: jest.fn().mockResolvedValue(undefined),
      assertCanAccessClub: jest.fn().mockResolvedValue(undefined),
      assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
    } as unknown as ScopeService;
    const caller: AuthenticatedUser = { id: 'u-1', role: 'MASTER', sessionId: 's', jti: 'j' };

    await expect(
      assertReportFiltersInScope(
        prisma,
        scope,
        caller,
        { level: 'PROVINCE', provinceId: 'p-1' },
        { wardId: 'w-1', clubId: 'c-1', classId: 'cls-1' },
      ),
    ).resolves.toBeUndefined();

    await expect(
      assertReportFiltersInScope(
        prisma,
        scope,
        caller,
        { level: 'CLUB', provinceId: 'p-1', clubId: null },
        { wardId: 'w-1' },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      assertReportFiltersInScope(
        prisma,
        scope,
        caller,
        { level: 'CLUB', provinceId: 'p-1', clubId: 'c-1' },
        { wardId: 'w-foreign' },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      assertReportFiltersInScope(
        prisma,
        scope,
        caller,
        { level: 'ASSIGNED', provinceId: 'p-1', clubIds: ['c-1'], classIds: ['cls-1'] },
        { wardId: 'w-foreign' },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(
      buildScopedClassWhere(
        'u-1',
        { level: 'PROVINCE', provinceId: null },
        { wardId: 'w-1', clubId: 'c-1', classId: 'cls-1' },
      ),
    ).toEqual({
      AND: [{ club: { wardId: 'w-1' } }, { clubId: 'c-1' }, { id: 'cls-1' }],
    });
  });
});
