import { NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import { BeltHistoryService } from './belt-history.service';

const studentCaller: AuthenticatedUser = {
  id: 'u-stu',
  role: 'STUDENT',
  sessionId: 's',
  jti: 'j',
};

function makeHistoryRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bh-1',
    studentId: 'sp-1',
    student: { id: 'sp-1', studentCode: 'VS-001', fullName: 'Student One' },
    rankId: 4,
    rank: { id: 4, code: 'VANG_1', name: 'Yellow 1', rankGroup: 'VANG', orderIndex: 4 },
    examResultId: 'res-1',
    examResult: {
      id: 'res-1',
      examId: 'ex-1',
      classId: 'cls-1',
      exam: {
        id: 'ex-1',
        code: 'EXAM-2026-03',
        title: 'Midterm',
        examDate: new Date('2026-06-15'),
      },
      class: { id: 'cls-1', name: 'Class 1' },
    },
    awardedOn: new Date('2026-06-15'),
    awardedBy: 'admin-1',
    awardedByUser: { id: 'admin-1', email: 'admin@example.com', person: { fullName: 'Admin' } },
    note: 'Promoted',
    createdAt: new Date(),
    ...overrides,
  };
}

describe('BeltHistoryService', () => {
  let prisma: {
    beltHistory: { count: jest.Mock; findMany: jest.Mock; findFirst: jest.Mock };
    $transaction: jest.Mock;
  };
  let ownership: { assertCanAccess: jest.Mock };
  let scope: { resolve: jest.Mock; buildStudentWhere: jest.Mock };
  let service: BeltHistoryService;

  beforeEach(() => {
    prisma = {
      beltHistory: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    };
    ownership = { assertCanAccess: jest.fn().mockResolvedValue(undefined) };
    scope = {
      resolve: jest.fn().mockResolvedValue({
        level: 'SELF',
        provinceId: null,
        personId: null,
        studentIds: ['sp-1'],
      }),
      buildStudentWhere: jest.fn().mockReturnValue({ id: { in: ['sp-1'] } }),
    };
    service = new BeltHistoryService(
      prisma as unknown as PrismaService,
      ownership as unknown as StudentOwnershipService,
      scope as unknown as ScopeService,
    );
  });

  it('lists role-scoped belt history with filters', async () => {
    prisma.beltHistory.count.mockResolvedValueOnce(1);
    prisma.beltHistory.findMany.mockResolvedValueOnce([makeHistoryRow()]);

    const res = await service.list(studentCaller, {
      page: 1,
      limit: 20,
      studentId: 'sp-1',
      classId: 'cls-1',
      rankId: 4,
      search: 'Yellow',
    });
    expect(ownership.assertCanAccess).toHaveBeenCalledWith(studentCaller, 'sp-1');
    expect(res.total).toBe(1);
    expect(res.items[0]).toMatchObject({
      id: 'bh-1',
      studentCode: 'VS-001',
      className: 'Class 1',
      awardedByName: 'Admin',
    });

    // Empty filters branch
    prisma.beltHistory.count.mockResolvedValueOnce(0);
    prisma.beltHistory.findMany.mockResolvedValueOnce([]);
    await expect(service.list(studentCaller, { page: 1, limit: 20 })).resolves.toMatchObject({
      total: 0,
    });
  });

  it('returns detail for accessible history row and 404 for foreign/missing rows', async () => {
    prisma.beltHistory.findFirst.mockResolvedValueOnce(null);
    await expect(service.getById(studentCaller, 'foreign')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.beltHistory.findFirst.mockResolvedValueOnce(makeHistoryRow());
    await expect(service.getById(studentCaller, 'bh-1')).resolves.toMatchObject({
      id: 'bh-1',
      rankId: 4,
    });
  });
});
