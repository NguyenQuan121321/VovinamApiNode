import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { ExamResultState, Prisma, ProposalStatus, ReviewState } from '@prisma/client';
import {
  CreateExamResultDto,
  ImportExamResultRowDto,
  UpdateExamResultDto,
} from './dto/exam-results.dto';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import { ExamResultsService } from './exam-results.service';

const adminCaller: AuthenticatedUser = {
  id: 'admin-1',
  role: 'ADMIN',
  sessionId: 's',
  jti: 'j',
};

function makeExam(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ex-1',
    code: 'EXAM-2026-03',
    title: 'Test Exam',
    examDate: new Date('2026-06-15T00:00:00.000Z'),
    targetRankId: 4,
    targetRank: { id: 4, code: 'VANG_1', name: 'Yellow 1', orderIndex: 4 },
    provinceId: null,
    wardId: null,
    hostClubId: null,
    approvalStatus: ReviewState.APPROVED,
    status: 'COMPLETED',
    completedAt: new Date('2026-06-15T10:00:00.000Z'),
    resultsLocked: false,
    ...overrides,
  };
}

function makeResultRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'res-1',
    examId: 'ex-1',
    exam: makeExam(),
    studentId: 'sp-1',
    student: {
      id: 'sp-1',
      studentCode: 'VS-001',
      fullName: 'Student One',
      clubId: null,
      currentBeltRankId: 3,
    },
    classId: 'cls-1',
    class: { id: 'cls-1', name: 'Class 1', instructorId: 'inst-1', clubId: null, club: null },
    proposalId: null,
    proposal: null,
    quyenScore: new Prisma.Decimal(8.5),
    theoryFitnessScore: new Prisma.Decimal(8.0),
    basicScore: new Prisma.Decimal(8.5),
    sparringScore: new Prisma.Decimal(7.5),
    totalScore: new Prisma.Decimal(32.5),
    note: 'Good',
    enteredBy: 'admin-1',
    status: ExamResultState.PENDING,
    reviewedBy: null,
    reviewedName: null,
    reviewedRole: null,
    reviewedAt: null,
    reviewReason: null,
    beltHistory: null,
    version: 1,
    createdAt: new Date(),
    ...overrides,
  };
}

function makePrismaMock() {
  return {
    $queryRaw: jest.fn().mockResolvedValue([]),
    beltExam: { findFirst: jest.fn() },
    examCandidate: { findUnique: jest.fn().mockResolvedValue(null) },
    enrollment: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    promotionProposal: { findUnique: jest.fn() },
    examResult: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      delete: jest.fn(),
    },
    beltHistory: { create: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
    studentProfile: {
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
    },
    beltRank: { findUniqueOrThrow: jest.fn() },
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ email: 'admin@example.com', person: { fullName: 'Admin' } }),
    },
    $transaction: jest.fn(),
  };
}

describe('ExamResultsService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let service: ExamResultsService;
  let auditRecord: jest.Mock;
  let ownership: { assertCanAccess: jest.Mock };
  let scope: { resolve: jest.Mock; assertCanAccessClass: jest.Mock };

  beforeEach(() => {
    prisma = makePrismaMock();
    prisma.$transaction.mockImplementation(async (arg: unknown) =>
      Array.isArray(arg)
        ? Promise.all(arg as Promise<unknown>[])
        : (arg as (tx: unknown) => unknown)(prisma),
    );
    const audit = { record: jest.fn() };
    ownership = { assertCanAccess: jest.fn().mockResolvedValue(undefined) };
    scope = {
      resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: null }),
      assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
    };
    service = new ExamResultsService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      ownership as unknown as StudentOwnershipService,
      scope as unknown as ScopeService,
    );
    auditRecord = audit.record;
  });

  it('returns UTF-8 BOM CSV template', () => {
    const csv = service.getTemplateCsv();
    expect(
      csv.startsWith(
        '\uFEFFstudentCode,quyenScore,theoryFitnessScore,basicScore,sparringScore,note',
      ),
    ).toBe(true);
  });

  it('creates an exam result checking completed/unlocked exam, enrollment on examDate, proposal, and finite scores', async () => {
    await expect(
      service.create(adminCaller, {
        examId: 'ex-1',
        studentId: 'sp-1',
        classId: 'cls-1',
        quyenScore: Number.NaN,
        theoryFitnessScore: 8,
        basicScore: 8,
        sparringScore: 8,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Locked exam -> 409
    prisma.beltExam.findFirst.mockResolvedValueOnce(makeExam({ resultsLocked: true }));
    await expect(
      service.create(adminCaller, {
        examId: 'ex-1',
        studentId: 'sp-1',
        classId: 'cls-1',
        quyenScore: 8,
        theoryFitnessScore: 8,
        basicScore: 8,
        sparringScore: 8,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Proposal mismatch -> 409
    prisma.beltExam.findFirst.mockResolvedValueOnce(makeExam());
    prisma.examCandidate.findUnique.mockResolvedValueOnce({
      id: 'cand-1',
      approvalStatus: ReviewState.APPROVED,
      targetRankId: 4,
    });
    prisma.enrollment.findFirst.mockResolvedValueOnce({ id: 'enr-1' });
    prisma.promotionProposal.findUnique.mockResolvedValueOnce({
      id: 'prop-1',
      studentId: 'sp-1',
      classId: 'cls-1',
      proposedRankId: 99,
      status: ProposalStatus.APPROVED,
    });
    await expect(
      service.create(adminCaller, {
        examId: 'ex-1',
        studentId: 'sp-1',
        classId: 'cls-1',
        proposalId: 'prop-1',
        quyenScore: 8,
        theoryFitnessScore: 8,
        basicScore: 8,
        sparringScore: 8,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // REJECTED finality blocks re-entry -> 409
    prisma.beltExam.findFirst.mockResolvedValueOnce(makeExam());
    prisma.examCandidate.findUnique.mockResolvedValueOnce({
      id: 'cand-1',
      approvalStatus: ReviewState.APPROVED,
      targetRankId: 4,
    });
    prisma.enrollment.findFirst.mockResolvedValueOnce({ id: 'enr-1' });
    prisma.examResult.findUnique.mockResolvedValueOnce({
      id: 'old-res',
      status: ExamResultState.REJECTED,
    });
    await expect(
      service.create(adminCaller, {
        examId: 'ex-1',
        studentId: 'sp-1',
        classId: 'cls-1',
        quyenScore: 8,
        theoryFitnessScore: 8,
        basicScore: 8,
        sparringScore: 8,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Valid create computes totalScore
    prisma.beltExam.findFirst.mockResolvedValueOnce(makeExam());
    prisma.examCandidate.findUnique.mockResolvedValueOnce({
      id: 'cand-1',
      approvalStatus: ReviewState.APPROVED,
      targetRankId: 4,
    });
    prisma.enrollment.findFirst.mockResolvedValueOnce({ id: 'enr-1' });
    prisma.examResult.findUnique.mockResolvedValueOnce(null);
    prisma.examResult.create.mockResolvedValueOnce(makeResultRow());
    const created = await service.create(adminCaller, {
      examId: 'ex-1',
      studentId: 'sp-1',
      classId: 'cls-1',
      quyenScore: 8.5,
      theoryFitnessScore: 8.0,
      basicScore: 8.5,
      sparringScore: 7.5,
    });
    expect(created).toMatchObject({ totalScore: 32.5, status: 'PENDING' });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'exam_result_created' }),
    );
  });

  it('approves PASS writing belt_history & promoting rank, and guards stale PASS from downgrading', async () => {
    // FAIL requires reason
    await expect(
      service.approve(adminCaller, 'res-1', { outcome: 'FAIL', expectedVersion: 1, reason: ' ' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // PASS promotes when higher and no newer history
    prisma.examResult.findFirst.mockResolvedValueOnce(makeResultRow());
    prisma.examResult.findUnique.mockResolvedValueOnce(makeResultRow());
    prisma.studentProfile.findUniqueOrThrow.mockResolvedValueOnce({
      id: 'sp-1',
      currentBeltRank: { orderIndex: 3 },
    });
    prisma.beltRank.findUniqueOrThrow.mockResolvedValueOnce({ id: 4, orderIndex: 4 });
    prisma.beltHistory.findFirst.mockResolvedValueOnce(null);
    prisma.examResult.findUniqueOrThrow.mockResolvedValueOnce(
      makeResultRow({ status: ExamResultState.PASS, version: 2 }),
    );

    const passed = await service.approve(adminCaller, 'res-1', {
      outcome: 'PASS',
      expectedVersion: 1,
    });
    expect(passed).toMatchObject({ status: 'PASS', version: 2 });
    expect(prisma.beltHistory.create).toHaveBeenCalledTimes(1);
    expect(prisma.studentProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { currentBeltRankId: 4 } }),
    );

    // Stale PASS (newer belt_history exists or higher rank already held) creates history WITHOUT downgrading student rank
    prisma.studentProfile.update.mockClear();
    prisma.examResult.findFirst.mockResolvedValueOnce(makeResultRow());
    prisma.examResult.findUnique.mockResolvedValueOnce(makeResultRow());
    prisma.studentProfile.findUniqueOrThrow.mockResolvedValueOnce({
      id: 'sp-1',
      currentBeltRank: { orderIndex: 6 },
    });
    prisma.beltRank.findUniqueOrThrow.mockResolvedValueOnce({ id: 4, orderIndex: 4 });
    prisma.beltHistory.findFirst.mockResolvedValueOnce({ id: 'newer-bh' });
    prisma.examResult.findUniqueOrThrow.mockResolvedValueOnce(
      makeResultRow({ status: ExamResultState.PASS, version: 2 }),
    );

    await service.approve(adminCaller, 'res-1', { outcome: 'PASS', expectedVersion: 1 });
    expect(prisma.beltHistory.create).toHaveBeenCalledTimes(2);
    expect(prisma.studentProfile.update).not.toHaveBeenCalled();
  });

  it('rejects results permanently with expectedVersion and blocks edits/deletes after decision', async () => {
    await expect(
      service.reject(adminCaller, 'res-1', { expectedVersion: 1, reason: '  ' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.examResult.findFirst.mockResolvedValueOnce(makeResultRow());
    prisma.examResult.findUnique.mockResolvedValueOnce(makeResultRow());
    prisma.examResult.findUniqueOrThrow.mockResolvedValueOnce(
      makeResultRow({ status: ExamResultState.REJECTED, reviewReason: 'Invalid', version: 2 }),
    );
    const rejected = await service.reject(adminCaller, 'res-1', {
      expectedVersion: 1,
      reason: 'Invalid',
    });
    expect(rejected).toMatchObject({ status: 'REJECTED', reviewReason: 'Invalid' });

    prisma.examResult.findFirst.mockResolvedValueOnce(
      makeResultRow({ status: ExamResultState.REJECTED }),
    );
    await expect(service.update(adminCaller, 'res-1', { sparringScore: 9 })).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.examResult.findFirst.mockResolvedValueOnce(
      makeResultRow({ status: ExamResultState.REJECTED }),
    );
    await expect(service.remove(adminCaller, 'res-1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('imports CSV/rows and reports per-row validation errors without aborting valid rows', async () => {
    prisma.beltExam.findFirst.mockResolvedValueOnce(makeExam());
    prisma.studentProfile.findFirst
      .mockResolvedValueOnce({ id: 'sp-1', status: 'ACTIVE' })
      .mockResolvedValueOnce(null);
    prisma.examCandidate.findUnique.mockResolvedValueOnce({
      approvalStatus: ReviewState.APPROVED,
      targetRankId: 4,
    });
    prisma.examResult.findUnique.mockResolvedValueOnce(null);
    prisma.enrollment.findMany.mockResolvedValueOnce([{ classId: 'cls-1' }]);
    prisma.enrollment.findFirst.mockResolvedValueOnce({ id: 'enr-1' });
    prisma.examResult.create.mockResolvedValueOnce({ id: 'res-imported-1' });

    const summary = await service.importResults(adminCaller, {
      examId: 'ex-1',
      csv: '\uFEFFstudentCode,quyenScore,theoryFitnessScore,basicScore,sparringScore,note\r\nVS-001,8,8,8,8,OK\r\nVS-MISSING,7,7,7,7,Missing\r\n',
    });
    expect(summary).toEqual({
      examId: 'ex-1',
      totalRows: 2,
      createdCount: 1,
      failedCount: 1,
      createdIds: ['res-imported-1'],
      errors: [{ rowNumber: 2, studentCode: 'VS-MISSING', message: 'Student not found' }],
    });

    // Organizing WARD master can import approved cross-ward guest candidates without failing ownership check
    scope.resolve.mockResolvedValueOnce({
      level: 'WARD',
      provinceId: 'prov-1',
      wardIds: ['ward-1'],
    });
    ownership.assertCanAccess.mockRejectedValueOnce(new NotFoundException('Not found'));
    prisma.beltExam.findFirst.mockResolvedValueOnce(
      makeExam({ provinceId: 'prov-1', wardId: 'ward-1' }),
    );
    prisma.studentProfile.findFirst.mockResolvedValueOnce({
      id: 'sp-guest',
      status: 'ACTIVE',
      provinceId: 'prov-1',
    });
    prisma.examCandidate.findUnique.mockResolvedValueOnce({
      approvalStatus: ReviewState.APPROVED,
      targetRankId: 4,
    });
    prisma.examResult.findUnique.mockResolvedValueOnce(null);
    prisma.enrollment.findFirst.mockResolvedValueOnce({ id: 'enr-guest' });
    prisma.examResult.create.mockResolvedValueOnce({ id: 'res-guest-1' });
    const guestImport = await service.importResults(
      { id: 'master-1', role: 'MASTER', sessionId: 's', jti: 'j' } as AuthenticatedUser,
      {
        examId: 'ex-1',
        rows: [
          {
            studentCode: 'VS-GUEST',
            classId: 'cls-ward-2',
            quyenScore: 8,
            theoryFitnessScore: 8,
            basicScore: 8,
            sparringScore: 8,
          },
        ],
      },
    );
    expect(guestImport).toMatchObject({ createdCount: 1, failedCount: 0 });
    expect(ownership.assertCanAccess).not.toHaveBeenCalled();

    // Import validates empty/too-many rows and both/neither rows+csv
    await expect(service.importResults(adminCaller, { examId: 'ex-1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.importResults(adminCaller, { examId: 'ex-1', rows: [] }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Import reports per-row errors for missing candidate, duplicate/rejected result, no enrollment, multiple enrollments
    prisma.beltExam.findFirst.mockResolvedValueOnce(makeExam());
    prisma.studentProfile.findFirst.mockResolvedValue({
      id: 'sp-1',
      status: 'ACTIVE',
      provinceId: null,
    });
    prisma.examCandidate.findUnique
      .mockResolvedValueOnce(null) // row 1: not an approved candidate
      .mockResolvedValueOnce({ approvalStatus: ReviewState.APPROVED, targetRankId: 4 }) // row 2: already rejected
      .mockResolvedValueOnce({ approvalStatus: ReviewState.APPROVED, targetRankId: 4 }) // row 3: no enrollment
      .mockResolvedValueOnce({ approvalStatus: ReviewState.APPROVED, targetRankId: 4 }); // row 4: multiple enrollments
    prisma.examResult.findUnique
      .mockResolvedValueOnce({ id: 'old', status: ExamResultState.REJECTED })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    prisma.enrollment.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ classId: 'c1' }, { classId: 'c2' }]);

    const multiErr = await service.importResults(adminCaller, {
      examId: 'ex-1',
      rows: [
        {
          studentCode: 'VS-1',
          quyenScore: 8,
          theoryFitnessScore: 8,
          basicScore: 8,
          sparringScore: 8,
        },
        {
          studentCode: 'VS-1',
          quyenScore: 8,
          theoryFitnessScore: 8,
          basicScore: 8,
          sparringScore: 8,
        },
        {
          studentCode: 'VS-1',
          quyenScore: 8,
          theoryFitnessScore: 8,
          basicScore: 8,
          sparringScore: 8,
        },
        {
          studentCode: 'VS-1',
          quyenScore: 8,
          theoryFitnessScore: 8,
          basicScore: 8,
          sparringScore: 8,
        },
      ],
    });
    expect(multiErr).toMatchObject({ createdCount: 0, failedCount: 4 });

    prisma.beltExam.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.importResults(adminCaller, {
        examId: 'missing',
        rows: [
          {
            studentCode: 'VS-001',
            quyenScore: 8,
            theoryFitnessScore: 8,
            basicScore: 8,
            sparringScore: 8,
          },
        ],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists across scope levels, gets detail, updates scores, removes PENDING, and approves FAIL', async () => {
    for (const resolvedScope of [
      { level: 'PROVINCE', provinceId: 'p-1' },
      { level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] },
      { level: 'CLUB', provinceId: 'p-1', clubId: 'c-1' },
      { level: 'ASSIGNED', provinceId: null, clubIds: [], classIds: ['cls-1'] },
      { level: 'SELF', provinceId: null, personId: null, studentIds: ['sp-1'] },
    ]) {
      scope.resolve.mockResolvedValueOnce(resolvedScope);
      prisma.examResult.count.mockResolvedValueOnce(0);
      prisma.examResult.findMany.mockResolvedValueOnce([]);
      await service.list(adminCaller, {
        page: 1,
        limit: 20,
        examId: 'ex-1',
        studentId: 'sp-1',
        classId: 'cls-1',
        status: 'PENDING',
        search: 'One',
      });
    }

    for (const emptyScope of [
      { level: 'WARD', provinceId: null, wardIds: [] },
      { level: 'CLUB', provinceId: null, clubId: null },
      { level: 'SELF', provinceId: null, personId: null, studentIds: [] },
    ]) {
      scope.resolve.mockResolvedValueOnce(emptyScope);
      await expect(service.list(adminCaller, { page: 1, limit: 20 })).resolves.toMatchObject({
        total: 0,
      });
    }

    prisma.examResult.findFirst.mockResolvedValueOnce(null);
    await expect(service.getById(adminCaller, 'missing')).rejects.toBeInstanceOf(NotFoundException);

    prisma.examResult.findFirst.mockResolvedValueOnce(makeResultRow());
    await expect(service.getById(adminCaller, 'res-1')).resolves.toMatchObject({ id: 'res-1' });

    // Create rejects non-APPROVED candidate and non-enrolled student
    prisma.beltExam.findFirst.mockResolvedValueOnce(makeExam());
    prisma.examCandidate.findUnique.mockResolvedValueOnce({
      id: 'c-1',
      approvalStatus: ReviewState.PENDING,
      targetRankId: 4,
    });
    await expect(
      service.create(adminCaller, {
        examId: 'ex-1',
        studentId: 'sp-1',
        classId: 'cls-1',
        quyenScore: 8,
        theoryFitnessScore: 8,
        basicScore: 8,
        sparringScore: 8,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.beltExam.findFirst.mockResolvedValueOnce(makeExam());
    prisma.examCandidate.findUnique.mockResolvedValueOnce({
      id: 'c-1',
      approvalStatus: ReviewState.APPROVED,
      targetRankId: 4,
    });
    prisma.enrollment.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.create(adminCaller, {
        examId: 'ex-1',
        studentId: 'sp-1',
        classId: 'cls-1',
        quyenScore: 8,
        theoryFitnessScore: 8,
        basicScore: 8,
        sparringScore: 8,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Update valid PENDING result recomputes totalScore, and blocks locked exam
    prisma.examResult.findFirst.mockResolvedValueOnce(
      makeResultRow({ exam: makeExam({ resultsLocked: true }) }),
    );
    await expect(service.update(adminCaller, 'res-1', { sparringScore: 9 })).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.examResult.findFirst.mockResolvedValueOnce(makeResultRow());
    prisma.enrollment.findFirst.mockResolvedValueOnce({ id: 'enr-2' });
    prisma.examResult.update.mockResolvedValueOnce(
      makeResultRow({ sparringScore: new Prisma.Decimal(9), totalScore: new Prisma.Decimal(34) }),
    );
    await expect(
      service.update(adminCaller, 'res-1', {
        classId: 'cls-2',
        quyenScore: 8.5,
        theoryFitnessScore: 8.0,
        basicScore: 8.5,
        sparringScore: 9,
        note: 'Better',
      }),
    ).resolves.toMatchObject({ sparringScore: 9, totalScore: 34 });

    // Delete blocks locked or beltHistory-linked results, succeeds on clean PENDING
    prisma.examResult.findFirst.mockResolvedValueOnce(
      makeResultRow({ exam: makeExam({ resultsLocked: true }) }),
    );
    await expect(service.remove(adminCaller, 'res-1')).rejects.toBeInstanceOf(ConflictException);

    prisma.examResult.findFirst.mockResolvedValueOnce(
      makeResultRow({ beltHistory: { id: 'bh-1' } }),
    );
    await expect(service.remove(adminCaller, 'res-1')).rejects.toBeInstanceOf(ConflictException);

    prisma.examResult.findFirst.mockResolvedValueOnce(makeResultRow());
    prisma.examResult.delete.mockResolvedValueOnce({ id: 'res-1' });
    await expect(service.remove(adminCaller, 'res-1')).resolves.toEqual({
      id: 'res-1',
      deleted: true,
    });

    // Approve & reject conflict guards (locked, non-PENDING, stale expectedVersion)
    prisma.examResult.findFirst.mockResolvedValueOnce(makeResultRow());
    prisma.examResult.findUnique.mockResolvedValueOnce(
      makeResultRow({ exam: makeExam({ resultsLocked: true }) }),
    );
    await expect(
      service.approve(adminCaller, 'res-1', { outcome: 'PASS', expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.examResult.findFirst.mockResolvedValueOnce(makeResultRow());
    prisma.examResult.findUnique.mockResolvedValueOnce(makeResultRow({ version: 2 }));
    await expect(
      service.approve(adminCaller, 'res-1', { outcome: 'PASS', expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.examResult.findFirst.mockResolvedValueOnce(makeResultRow());
    prisma.examResult.findUnique.mockResolvedValueOnce(
      makeResultRow({ status: ExamResultState.PASS }),
    );
    await expect(
      service.reject(adminCaller, 'res-1', { expectedVersion: 1, reason: 'Late' }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.examResult.findFirst.mockResolvedValueOnce(makeResultRow());
    prisma.examResult.findUnique.mockResolvedValueOnce(makeResultRow({ version: 2 }));
    await expect(
      service.reject(adminCaller, 'res-1', { expectedVersion: 1, reason: 'Stale' }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Approve FAIL with reason does not create beltHistory
    prisma.beltHistory.create.mockClear();
    prisma.examResult.findFirst.mockResolvedValueOnce(makeResultRow());
    prisma.examResult.findUnique.mockResolvedValueOnce(makeResultRow());
    prisma.examResult.findUniqueOrThrow.mockResolvedValueOnce(
      makeResultRow({ status: ExamResultState.FAIL, reviewReason: 'Sparring low', version: 2 }),
    );
    await expect(
      service.approve(adminCaller, 'res-1', {
        outcome: 'FAIL',
        expectedVersion: 1,
        reason: 'Sparring low',
      }),
    ).resolves.toMatchObject({ status: 'FAIL' });
    expect(prisma.beltHistory.create).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected DB errors and hides cross-province student existence in importResults', async () => {
    prisma.beltExam.findFirst.mockResolvedValueOnce(makeExam({ provinceId: 'prov-1' }));
    scope.resolve.mockResolvedValueOnce({ level: 'PROVINCE', provinceId: 'prov-1' });
    prisma.studentProfile.findFirst
      .mockResolvedValueOnce({ id: 'sp-foreign', status: 'ACTIVE', provinceId: 'prov-other' })
      .mockResolvedValueOnce({ id: 'sp-ok', status: 'ACTIVE', provinceId: 'prov-1' });
    prisma.examCandidate.findUnique.mockResolvedValueOnce({
      approvalStatus: ReviewState.APPROVED,
      targetRankId: 4,
    });
    prisma.examResult.findUnique.mockResolvedValueOnce(null);
    prisma.enrollment.findFirst.mockResolvedValueOnce({ id: 'enr-1' });
    prisma.examResult.create.mockRejectedValueOnce(new Error('raw prisma SQL constraint leak'));

    const res = await service.importResults(adminCaller, {
      examId: 'ex-1',
      rows: [
        {
          studentCode: 'VS-FOREIGN',
          quyenScore: 8,
          theoryFitnessScore: 8,
          basicScore: 8,
          sparringScore: 8,
        },
        {
          studentCode: 'VS-OK',
          classId: 'cls-1',
          quyenScore: 8,
          theoryFitnessScore: 8,
          basicScore: 8,
          sparringScore: 8,
        },
      ],
    });
    expect(res.errors).toEqual([
      { rowNumber: 1, studentCode: 'VS-FOREIGN', message: 'Student not found' },
      { rowNumber: 2, studentCode: 'VS-OK', message: 'Failed to import exam result row' },
    ]);
  });

  it('parses strict numeric score fields and rejects booleans/nulls/blanks', () => {
    const createOk = plainToInstance(CreateExamResultDto, {
      quyenScore: '8.5',
      theoryFitnessScore: 7,
      basicScore: '9',
      sparringScore: 8,
    });
    expect(createOk.quyenScore).toBe(8.5);

    const bad = plainToInstance(CreateExamResultDto, {
      quyenScore: true,
      theoryFitnessScore: '',
      basicScore: null,
      sparringScore: 'abc',
    });
    expect(Number.isNaN(bad.quyenScore)).toBe(true);
    expect(Number.isNaN(bad.theoryFitnessScore)).toBe(true);
    expect(Number.isNaN(bad.basicScore)).toBe(true);
    expect(Number.isNaN(bad.sparringScore)).toBe(true);

    const updateDto = plainToInstance(UpdateExamResultDto, { quyenScore: '9.5' });
    expect(updateDto.quyenScore).toBe(9.5);
    expect(updateDto.sparringScore).toBeUndefined();

    const rowDto = plainToInstance(ImportExamResultRowDto, { sparringScore: '7.5' });
    expect(rowDto.sparringScore).toBe(7.5);
  });
});
