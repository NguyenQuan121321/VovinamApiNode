import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ReviewState } from '@prisma/client';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ScopeService } from '../auth/scope/scope.service';
import { BillingService } from '../billing/billing.service';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import { ExamsService } from './exams.service';

const student = {
  id: 'sp-1',
  userId: 'u-student',
  studentCode: 'VS-001',
  fullName: 'Nguyen Van A',
  currentBeltRankId: null as number | null,
  currentBeltRank: null as { orderIndex: number } | null,
  clubId: 'club-1',
  club: { id: 'club-1', wardId: 'ward-1' },
  enrollments: [],
  status: 'ACTIVE',
  deletedAt: null as Date | null,
};

function makeExamRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'exam-1',
    code: 'EXAM-2026-03',
    title: 'Mid-term grading',
    examDate: new Date(Date.now() + 14 * 86_400_000),
    startTime: '08:00',
    location: 'Main hall',
    targetRankId: 4,
    targetRank: { id: 4, code: 'VANG_1', name: 'Yellow 1', orderIndex: 4 },
    feeAmount: 300000,
    capacity: 30,
    registrationDeadline: new Date(Date.now() + 7 * 86_400_000),
    status: 'OPEN',
    approvalStatus: ReviewState.APPROVED,
    provinceId: 'prov-1',
    province: { id: 'prov-1', code: 'HCM', name: 'HCM' },
    wardId: 'ward-1',
    ward: { id: 'ward-1', code: 'W1', name: 'Ward 1' },
    hostClubId: null,
    hostClub: null,
    examScope: 'WARD',
    rankRange: null,
    examinerIds: '["u-inst"]',
    createdBy: 'u-admin',
    reviewedBy: null,
    reviewedName: null,
    reviewedRole: null,
    reviewedAt: null,
    reviewReason: null,
    completedAt: null,
    completedBy: null,
    resultsLocked: false,
    resultsLockedAt: null,
    resultsLockedBy: null,
    resultsUnlockedAt: null,
    resultsUnlockedBy: null,
    resultsUnlockReason: null,
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

const createdRegistration = {
  id: 'reg-1',
  examId: 'exam-1',
  studentId: 'sp-1',
  status: 'PENDING_PAYMENT',
  currentRankId: null,
  targetRankId: 4,
  exam: {
    code: 'EXAM-2026-03',
    title: 'Mid-term grading',
    feeAmount: 300000,
    examDate: new Date('2026-03-20'),
  },
  student,
};

function makePrismaMock() {
  return {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    beltExam: {
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      delete: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    beltRank: { findUnique: jest.fn(), findMany: jest.fn() },
    province: { findUnique: jest.fn().mockResolvedValue({ id: 'prov-1' }) },
    ward: { findUnique: jest.fn().mockResolvedValue({ id: 'ward-1', provinceId: 'prov-1' }) },
    club: { findUnique: jest.fn() },
    studentProfile: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
    },
    examRegistration: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      update: jest.fn(),
    },
    examCandidate: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    examResult: { count: jest.fn().mockResolvedValue(0) },
    invoice: { create: jest.fn() },
    invoiceItem: { create: jest.fn() },
    user: {
      findFirst: jest.fn(),
      findUnique: jest
        .fn()
        .mockResolvedValue({ email: 'admin@example.com', person: { fullName: 'Admin' } }),
    },
    $transaction: jest.fn(),
  };
}

type PrismaMock = ReturnType<typeof makePrismaMock>;

function makeService(prisma: PrismaMock) {
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg as Promise<unknown>[])
      : (arg as (tx: unknown) => unknown)(prisma),
  );
  const audit = { record: jest.fn() };
  const ownership = { assertCanAccess: jest.fn().mockResolvedValue(undefined) };
  const billing = {
    createExamFeeInvoice: jest.fn().mockResolvedValue({
      id: 'inv-1',
      invoiceNo: 'INV-2026-0001',
      total: 300000,
      status: 'UNPAID',
    }),
    nextInvoiceNo: jest.fn().mockResolvedValue('INV-2026-0001'),
  };
  const scope = {
    resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: null }),
  };
  const service = new ExamsService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    ownership as unknown as StudentOwnershipService,
    billing as unknown as BillingService,
    scope as unknown as ScopeService,
  );
  return {
    service,
    auditRecord: audit.record as jest.Mock,
    ownership,
    billing,
    scope,
  };
}

const adminCaller = { id: 'u-admin', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;
const masterCaller = {
  id: 'u-master',
  role: 'MASTER',
  sessionId: 's',
  jti: 'j',
} as AuthenticatedUser;
const studentCaller = {
  id: 'u-student',
  role: 'STUDENT',
  sessionId: 's',
  jti: 'j',
} as AuthenticatedUser;
const instructorCaller = {
  id: 'u-inst',
  role: 'INSTRUCTOR',
  sessionId: 's',
  jti: 'j',
} as AuthenticatedUser;

describe('ExamsService', () => {
  let prisma: PrismaMock;
  let service: ExamsService;
  let auditRecord: jest.Mock;
  let ownership: { assertCanAccess: jest.Mock };
  let billing: { createExamFeeInvoice: jest.Mock; nextInvoiceNo: jest.Mock };
  let scope: { resolve: jest.Mock };

  beforeEach(() => {
    prisma = makePrismaMock();
    ({ service, auditRecord, ownership, billing, scope } = makeService(prisma));
    prisma.beltExam.findUnique.mockResolvedValue(makeExamRow());
    prisma.beltExam.findFirst.mockResolvedValue(makeExamRow());
    prisma.studentProfile.findFirst.mockResolvedValue(student);
    prisma.examRegistration.count.mockResolvedValue(0);
    prisma.examRegistration.findUnique.mockResolvedValue(null);
    prisma.examRegistration.create.mockResolvedValue(createdRegistration);
  });

  describe('v20 exam CRUD & approval workflow', () => {
    it('lists and gets exams with scope filtering and counts', async () => {
      scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: [] });
      await expect(service.list(masterCaller, { page: 1, limit: 20 })).resolves.toEqual({
        items: [],
        total: 0,
        page: 1,
        limit: 20,
      });

      prisma.beltExam.findMany.mockResolvedValueOnce([makeExamRow()]);
      prisma.beltExam.count.mockResolvedValueOnce(1);
      const list = await service.list(adminCaller, {
        page: 1,
        limit: 20,
        status: 'APPROVED',
        approvalStatus: 'APPROVED',
        provinceId: 'prov-1',
        wardId: 'ward-1',
        hostClubId: 'club-1',
        examScope: 'WARD',
        search: 'Mid',
      });
      expect(list.items).toHaveLength(1);

      prisma.beltExam.findMany.mockResolvedValueOnce([makeExamRow()]);
      prisma.beltExam.count.mockResolvedValueOnce(1);
      await service.list(adminCaller, { page: 1, limit: 20, status: 'OPEN' });

      prisma.beltExam.findFirst.mockResolvedValueOnce(null);
      await expect(service.getById(adminCaller, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );

      prisma.beltExam.findFirst.mockResolvedValueOnce(makeExamRow());
      prisma.examRegistration.count.mockResolvedValueOnce(2);
      prisma.examCandidate.count.mockResolvedValueOnce(5);
      await expect(service.getById(adminCaller, 'exam-1')).resolves.toMatchObject({
        registeredCount: 2,
        candidateCount: 5,
      });
    });

    it('updates, rejects, and enforces WARD org-unit rules on exam create/update/remove', async () => {
      scope.resolve.mockResolvedValue({
        level: 'WARD',
        provinceId: 'prov-1',
        wardIds: ['ward-1'],
      });
      prisma.beltRank.findUnique.mockResolvedValue({ id: 4, isActive: true });
      prisma.club.findUnique.mockResolvedValueOnce({
        id: 'club-1',
        wardId: 'ward-1',
        ward: { provinceId: 'prov-1' },
      });
      prisma.beltExam.findUnique.mockResolvedValueOnce(null);
      prisma.beltExam.create.mockResolvedValueOnce(makeExamRow({ hostClubId: 'club-1' }));
      await expect(
        service.create(masterCaller, {
          title: 'Ward Exam',
          examDate: '2026-06-01',
          targetRankId: 4,
          hostClubId: 'club-1',
        }),
      ).resolves.toMatchObject({ hostClubId: 'club-1' });

      prisma.beltExam.findUnique.mockResolvedValueOnce(
        makeExamRow({ approvalStatus: ReviewState.REJECTED }),
      );
      await expect(service.update(masterCaller, 'exam-1', { title: 'New' })).rejects.toBeInstanceOf(
        ConflictException,
      );

      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow({ completedAt: new Date() }));
      await expect(service.update(masterCaller, 'exam-1', { title: 'New' })).rejects.toBeInstanceOf(
        ConflictException,
      );

      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow());
      prisma.ward.findUnique.mockResolvedValueOnce({ id: 'ward-1', provinceId: 'prov-1' });
      prisma.beltExam.update.mockResolvedValueOnce(makeExamRow({ title: 'Updated' }));
      await expect(
        service.update(masterCaller, 'exam-1', {
          title: 'Updated',
          startTime: '09:00',
          wardId: 'ward-1',
          capacity: 50,
          examScope: 'WARD',
          rankRange: 'LAM_1..VANG_1',
          examinerIds: ['u-1'],
        }),
      ).resolves.toMatchObject({ title: 'Updated' });

      // Org unit validation errors
      prisma.club.findUnique.mockResolvedValueOnce({
        id: 'club-1',
        wardId: 'ward-other',
        ward: { provinceId: 'prov-1' },
      });
      await expect(
        service.create(masterCaller, {
          title: 'Bad',
          examDate: '2026-06-01',
          targetRankId: 4,
          wardId: 'ward-1',
          hostClubId: 'club-1',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.ward.findUnique.mockResolvedValueOnce({ id: 'ward-1', provinceId: 'prov-other' });
      await expect(
        service.create(masterCaller, {
          title: 'Bad',
          examDate: '2026-06-01',
          targetRankId: 4,
          provinceId: 'prov-1',
          wardId: 'ward-1',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Remove on completed exam or FK error
      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow({ completedAt: new Date() }));
      await expect(service.remove(masterCaller, 'exam-1')).rejects.toBeInstanceOf(
        ConflictException,
      );

      // Complete / lock / unlock conflict guards
      prisma.beltExam.findUnique.mockResolvedValueOnce(
        makeExamRow({ approvalStatus: ReviewState.PENDING }),
      );
      await expect(service.complete(masterCaller, 'exam-1')).rejects.toBeInstanceOf(
        ConflictException,
      );

      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow({ completedAt: new Date() }));
      await expect(service.complete(masterCaller, 'exam-1')).rejects.toBeInstanceOf(
        ConflictException,
      );

      prisma.beltExam.findUnique.mockResolvedValueOnce(
        makeExamRow({ completedAt: new Date(), resultsLocked: true }),
      );
      await expect(service.lockResults(masterCaller, 'exam-1')).rejects.toBeInstanceOf(
        ConflictException,
      );

      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow({ resultsLocked: false }));
      await expect(
        service.unlockResults(masterCaller, 'exam-1', { reason: 'Why' }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.beltExam.findUnique
        .mockResolvedValueOnce(makeExamRow({ approvalStatus: ReviewState.PENDING, version: 1 }))
        .mockResolvedValueOnce(makeExamRow({ approvalStatus: ReviewState.PENDING, version: 1 }));
      prisma.beltExam.findUniqueOrThrow.mockResolvedValueOnce(
        makeExamRow({ approvalStatus: ReviewState.REJECTED, status: 'CANCELLED', version: 2 }),
      );
      await expect(
        service.rejectExam(masterCaller, 'exam-1', { expectedVersion: 1, reason: 'No examiners' }),
      ).resolves.toMatchObject({ approvalStatus: 'REJECTED', status: 'CANCELLED' });

      scope.resolve.mockResolvedValue({ level: 'PROVINCE', provinceId: null });
    });

    it('lists candidates across WARD/CLUB/ASSIGNED/SELF scopes and validates add/review edge cases', async () => {
      prisma.beltExam.findFirst.mockResolvedValue(makeExamRow({ wardId: 'ward-1' }));
      for (const s of [
        { level: 'WARD', provinceId: 'prov-1', wardIds: ['ward-2'] },
        { level: 'CLUB', provinceId: 'prov-1', clubId: 'club-1' },
        { level: 'ASSIGNED', provinceId: 'prov-1', clubIds: [], classIds: ['cls-1'] },
        { level: 'SELF', provinceId: 'prov-1', personId: null, studentIds: ['sp-1'] },
      ]) {
        scope.resolve.mockResolvedValueOnce(s).mockResolvedValueOnce(s);
        prisma.examCandidate.count.mockResolvedValueOnce(0);
        prisma.examCandidate.findMany.mockResolvedValueOnce([]);
        await service.listCandidates(adminCaller, 'exam-1', {
          page: 1,
          limit: 20,
          approvalStatus: 'APPROVED',
          clubId: 'club-1',
          sourceWardId: 'ward-2',
          search: 'A',
        });
      }

      await expect(
        service.addCandidates(adminCaller, 'exam-1', { studentIds: ['sp-1', 'sp-1'] }),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow({ capacity: 1 }));
      prisma.beltRank.findUnique.mockResolvedValueOnce({ id: 4, orderIndex: 4, isActive: true });
      prisma.examCandidate.count.mockResolvedValueOnce(1);
      await expect(
        service.addCandidates(adminCaller, 'exam-1', { studentIds: ['sp-1'] }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow());
      prisma.beltRank.findUnique.mockResolvedValueOnce({ id: 4, orderIndex: 4, isActive: true });
      prisma.examCandidate.count.mockResolvedValueOnce(0);
      prisma.examCandidate.findMany.mockResolvedValueOnce([]);
      prisma.studentProfile.findMany.mockResolvedValueOnce([{ ...student, status: 'PAUSED' }]);
      await expect(
        service.addCandidates(adminCaller, 'exam-1', { studentIds: ['sp-1'] }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.beltExam.findUnique.mockResolvedValue(makeExamRow({ capacity: 1 }));
      prisma.examCandidate.findMany.mockResolvedValueOnce([
        { id: 'c1', approvalStatus: ReviewState.PENDING },
      ]);
      prisma.examCandidate.count.mockResolvedValueOnce(1);
      await expect(
        service.reviewCandidates(adminCaller, 'exam-1', {
          candidateIds: ['c1'],
          decision: 'APPROVED',
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.beltExam.findUnique.mockResolvedValue(makeExamRow({ feeAmount: 200000 }));
      prisma.examCandidate.findMany.mockResolvedValueOnce([
        { id: 'c1', studentId: 'sp-1', fee: 200000, invoiceId: null },
        { id: 'c2', studentId: 'sp-2', fee: 200000, invoiceId: null },
      ]);
      prisma.invoice.create
        .mockResolvedValueOnce({ id: 'inv-1' })
        .mockResolvedValueOnce({ id: 'inv-2' });
      const batchFees = await service.sendFees(adminCaller, 'exam-1');
      expect(batchFees).toMatchObject({ createdCount: 2, invoiceIds: ['inv-1', 'inv-2'] });
    });

    it('lists legacy student exam registrations via ownership guard', async () => {
      prisma.examRegistration.count.mockResolvedValueOnce(1);
      prisma.examRegistration.findMany.mockResolvedValueOnce([
        {
          id: 'reg-1',
          studentId: 'sp-1',
          status: 'RESULT_PASS',
          resultNote: 'Well done',
          updatedAt: new Date(),
          exam: { id: 'e-1', code: 'EXAM-2026-01', title: 'Dot 1', examDate: new Date() },
          targetRank: { code: 'VANG_1', name: 'Yellow 1', orderIndex: 4 },
          currentRank: { code: 'LAM_1', name: 'Blue 1', orderIndex: 1 },
        },
      ]);
      const hist = await service.listStudentRegistrations(studentCaller, 'sp-1', {
        studentId: 'sp-1',
        page: 1,
        limit: 20,
      });
      expect(hist).toMatchObject({ total: 1 });

      // Legacy register error branches: not OPEN, past deadline, capacity full, duplicate
      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow({ status: 'DRAFT' }));
      await expect(
        service.register(studentCaller, 'exam-1', { studentId: 'sp-1' }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.beltExam.findUnique.mockResolvedValueOnce(
        makeExamRow({ registrationDeadline: new Date(Date.now() - 86_400_000) }),
      );
      await expect(
        service.register(studentCaller, 'exam-1', { studentId: 'sp-1' }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow({ capacity: 1 }));
      prisma.examRegistration.count.mockResolvedValueOnce(1);
      await expect(
        service.register(studentCaller, 'exam-1', { studentId: 'sp-1' }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow());
      prisma.examRegistration.count.mockResolvedValueOnce(0);
      prisma.examRegistration.findUnique.mockResolvedValueOnce({ id: 'existing' });
      await expect(
        service.register(studentCaller, 'exam-1', { studentId: 'sp-1' }),
      ).rejects.toBeInstanceOf(ConflictException);

      // Legacy recordResult examiner attribution & FAIL
      await expect(
        service.recordResult(instructorCaller, 'reg-1', {
          status: 'RESULT_FAIL',
          examinerId: 'u-other',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.examRegistration.findUnique.mockResolvedValueOnce({
        id: 'reg-1',
        examId: 'exam-1',
        studentId: 'sp-1',
        status: 'PENDING_PAYMENT',
        exam: { targetRankId: 4 },
      });
      prisma.user.findFirst.mockResolvedValueOnce({ id: 'u-other' });
      prisma.examRegistration.update.mockResolvedValueOnce({
        id: 'reg-1',
        examId: 'exam-1',
        studentId: 'sp-1',
        status: 'RESULT_FAIL',
        resultNote: 'Retry',
        examinerId: 'u-other',
      });
      await expect(
        service.recordResult(adminCaller, 'reg-1', {
          status: 'RESULT_FAIL',
          resultNote: 'Retry',
          examinerId: 'u-other',
        }),
      ).resolves.toMatchObject({ status: 'RESULT_FAIL', examinerId: 'u-other' });
    });

    it('creates, updates, approves, rejects, and deletes exams with version & dependency guards', async () => {
      prisma.beltRank.findUnique.mockResolvedValueOnce(null);
      await expect(
        service.create(adminCaller, {
          title: 'Grading',
          examDate: '2026-03-20',
          targetRankId: 99,
          feeAmount: 1,
          registrationDeadline: '2026-03-01',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);

      prisma.beltRank.findUnique.mockResolvedValueOnce({ id: 4, isActive: false });
      await expect(
        service.create(adminCaller, {
          title: 'Grading',
          examDate: '2026-03-20',
          targetRankId: 4,
          feeAmount: 1,
          registrationDeadline: '2026-03-01',
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.beltRank.findUnique.mockResolvedValue({ id: 4, isActive: true });
      await expect(
        service.create(adminCaller, {
          title: 'Grading',
          examDate: '2026-03-20',
          targetRankId: 4,
          feeAmount: 1,
          registrationDeadline: '2026-03-25',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.beltExam.findUnique.mockResolvedValueOnce(null);
      prisma.beltExam.create.mockResolvedValueOnce(
        makeExamRow({ status: 'DRAFT', approvalStatus: 'PENDING' }),
      );
      await expect(
        service.create(adminCaller, {
          title: 'Grading',
          examDate: '2026-03-20',
          rankId: 4,
          fee: 100000,
          examinerIds: ['u-inst'],
        }),
      ).resolves.toMatchObject({ code: 'EXAM-2026-03', approvalStatus: 'PENDING' });

      // Approve exam with version check
      prisma.beltExam.findUnique
        .mockResolvedValueOnce(
          makeExamRow({ status: 'DRAFT', approvalStatus: 'PENDING', version: 1 }),
        )
        .mockResolvedValueOnce(
          makeExamRow({ status: 'DRAFT', approvalStatus: 'PENDING', version: 2 }),
        );
      await expect(
        service.approveExam(adminCaller, 'exam-1', { expectedVersion: 1 }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.beltExam.findUnique
        .mockResolvedValueOnce(
          makeExamRow({ status: 'DRAFT', approvalStatus: 'PENDING', version: 1 }),
        )
        .mockResolvedValueOnce(
          makeExamRow({ status: 'DRAFT', approvalStatus: 'PENDING', version: 1 }),
        );
      prisma.beltExam.findUniqueOrThrow.mockResolvedValueOnce(
        makeExamRow({ status: 'OPEN', approvalStatus: 'APPROVED', version: 2 }),
      );
      await expect(
        service.approveExam(adminCaller, 'exam-1', { expectedVersion: 1 }),
      ).resolves.toMatchObject({ approvalStatus: 'APPROVED', status: 'OPEN', version: 2 });

      // Reject requires reason
      await expect(
        service.rejectExam(adminCaller, 'exam-1', { expectedVersion: 1, reason: '  ' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Delete blocked when candidates/registrations/results exist
      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow());
      prisma.examCandidate.count.mockResolvedValueOnce(1);
      await expect(service.remove(adminCaller, 'exam-1')).rejects.toBeInstanceOf(ConflictException);

      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow());
      prisma.examCandidate.count.mockResolvedValueOnce(0);
      prisma.beltExam.delete.mockResolvedValueOnce({ id: 'exam-1' });
      await expect(service.remove(adminCaller, 'exam-1')).resolves.toEqual({
        id: 'exam-1',
        deleted: true,
      });
    });

    it('handles candidate addition (internal auto-APPROVED vs guest PENDING) and review', async () => {
      // Exam must be APPROVED
      prisma.beltExam.findFirst.mockResolvedValueOnce(makeExamRow());
      prisma.beltExam.findUnique.mockResolvedValueOnce(
        makeExamRow({ approvalStatus: ReviewState.PENDING }),
      );
      await expect(
        service.addCandidates(adminCaller, 'exam-1', { studentIds: ['sp-1'] }),
      ).rejects.toBeInstanceOf(ConflictException);

      // Internal vs guest candidates
      prisma.beltExam.findFirst.mockResolvedValueOnce(makeExamRow({ wardId: 'ward-1' }));
      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow({ wardId: 'ward-1' }));
      prisma.beltRank.findUnique.mockResolvedValueOnce({ id: 4, orderIndex: 4, isActive: true });
      prisma.studentProfile.findMany.mockResolvedValueOnce([
        { ...student, id: 'sp-internal', club: { id: 'c1', wardId: 'ward-1' } },
        { ...student, id: 'sp-guest', club: { id: 'c2', wardId: 'ward-2' } },
      ]);
      prisma.examCandidate.create
        .mockResolvedValueOnce({
          id: 'cand-1',
          examId: 'exam-1',
          studentId: 'sp-internal',
          student: {
            id: 'sp-internal',
            studentCode: 'VS-1',
            fullName: 'Internal',
            currentBeltRankId: null,
            currentBeltRank: null,
          },
          clubId: 'c1',
          club: { id: 'c1', code: 'C1', name: 'Club 1', wardId: 'ward-1' },
          sourceWardId: 'ward-1',
          sourceWard: { id: 'ward-1', code: 'W1', name: 'Ward 1' },
          targetRankId: 4,
          targetRank: { id: 4, code: 'VANG_1', name: 'Yellow 1', orderIndex: 4 },
          fee: 300000,
          invoiceId: null,
          invoice: null,
          feeSentAt: null,
          approvalStatus: ReviewState.APPROVED,
          approvedBy: 'u-admin',
          approvedAt: new Date(),
          rejectReason: null,
          createdBy: 'u-admin',
          createdAt: new Date(),
        })
        .mockResolvedValueOnce({
          id: 'cand-2',
          examId: 'exam-1',
          studentId: 'sp-guest',
          student: {
            id: 'sp-guest',
            studentCode: 'VS-2',
            fullName: 'Guest',
            currentBeltRankId: null,
            currentBeltRank: null,
          },
          clubId: 'c2',
          club: { id: 'c2', code: 'C2', name: 'Club 2', wardId: 'ward-2' },
          sourceWardId: 'ward-2',
          sourceWard: { id: 'ward-2', code: 'W2', name: 'Ward 2' },
          targetRankId: 4,
          targetRank: { id: 4, code: 'VANG_1', name: 'Yellow 1', orderIndex: 4 },
          fee: 300000,
          invoiceId: null,
          invoice: null,
          feeSentAt: null,
          approvalStatus: ReviewState.PENDING,
          approvedBy: null,
          approvedAt: null,
          rejectReason: null,
          createdBy: 'u-admin',
          createdAt: new Date(),
        });

      const added = await service.addCandidates(adminCaller, 'exam-1', {
        studentIds: ['sp-internal', 'sp-guest'],
      });
      expect(added).toMatchObject({ addedCount: 2 });
      const addedItems = added.items as Array<Record<string, unknown>>;
      expect(addedItems[0]).toMatchObject({ isGuest: false, approvalStatus: 'APPROVED' });
      expect(addedItems[1]).toMatchObject({ isGuest: true, approvalStatus: 'PENDING' });

      // Review guest candidate requires reason when REJECTED and rejects foreign ward master
      await expect(
        service.reviewCandidates(adminCaller, 'exam-1', {
          candidateIds: ['cand-2'],
          decision: 'REJECTED',
          reason: ' ',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.beltExam.findUnique.mockResolvedValue(makeExamRow({ wardId: 'ward-1' }));
      prisma.examCandidate.findMany
        .mockResolvedValueOnce([{ id: 'cand-2', approvalStatus: ReviewState.PENDING }])
        .mockResolvedValueOnce([
          {
            id: 'cand-2',
            examId: 'exam-1',
            studentId: 'sp-guest',
            student: {
              id: 'sp-guest',
              studentCode: 'VS-2',
              fullName: 'Guest',
              currentBeltRankId: null,
              currentBeltRank: null,
            },
            clubId: 'c2',
            club: null,
            sourceWardId: 'ward-2',
            sourceWard: null,
            targetRankId: 4,
            targetRank: null,
            fee: 300000,
            invoiceId: null,
            invoice: null,
            feeSentAt: null,
            approvalStatus: ReviewState.APPROVED,
            approvedBy: 'u-admin',
            approvedAt: new Date(),
            rejectReason: null,
            createdBy: 'u-admin',
            createdAt: new Date(),
          },
        ]);
      const reviewed = await service.reviewCandidates(adminCaller, 'exam-1', {
        candidateIds: ['cand-2'],
        decision: 'APPROVED',
      });
      expect(reviewed).toMatchObject({ decision: 'APPROVED', updatedCount: 1 });
    });

    it('sendFees creates EXAM_FEE invoices idempotently and skips already-sent / zero-fee candidates', async () => {
      prisma.beltExam.findUnique.mockResolvedValue(makeExamRow({ feeAmount: 300000 }));
      prisma.examCandidate.findMany.mockResolvedValueOnce([
        { id: 'c1', studentId: 'sp-1', fee: 300000, invoiceId: null },
        { id: 'c2', studentId: 'sp-2', fee: 300000, invoiceId: 'inv-existing' },
        { id: 'c3', studentId: 'sp-3', fee: 0, invoiceId: null },
      ]);
      prisma.invoice.create.mockResolvedValueOnce({ id: 'inv-new-1' });

      const result = await service.sendFees(adminCaller, 'exam-1');
      expect(result).toEqual({
        examId: 'exam-1',
        createdCount: 1,
        skippedAlreadySent: 1,
        skippedZeroFee: 1,
        invoiceIds: ['inv-new-1'],
      });
      expect(billing.nextInvoiceNo).toHaveBeenCalledTimes(1);
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(prisma.invoice.create).toHaveBeenCalledTimes(1);
      expect(prisma.examCandidate.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'c1' },
          data: expect.objectContaining({ invoiceId: 'inv-new-1' }),
        }),
      );
    });

    it('complete, lockResults, and unlockResults enforce order and mandatory reason', async () => {
      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow({ completedAt: null }));
      prisma.beltExam.update.mockResolvedValueOnce(
        makeExamRow({ status: 'COMPLETED', completedAt: new Date() }),
      );
      await expect(service.complete(adminCaller, 'exam-1')).resolves.toMatchObject({
        status: 'COMPLETED',
      });

      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow({ completedAt: null }));
      await expect(service.lockResults(adminCaller, 'exam-1')).rejects.toBeInstanceOf(
        ConflictException,
      );

      prisma.beltExam.findUnique.mockResolvedValueOnce(
        makeExamRow({ completedAt: new Date(), resultsLocked: false }),
      );
      prisma.beltExam.update.mockResolvedValueOnce(makeExamRow({ resultsLocked: true }));
      await expect(service.lockResults(adminCaller, 'exam-1')).resolves.toMatchObject({
        resultsLocked: true,
      });

      await expect(
        service.unlockResults(adminCaller, 'exam-1', { reason: '  ' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.beltExam.findUnique.mockResolvedValueOnce(makeExamRow({ resultsLocked: true }));
      prisma.beltExam.update.mockResolvedValueOnce(
        makeExamRow({ resultsLocked: false, resultsUnlockReason: 'Appeal' }),
      );
      await expect(
        service.unlockResults(adminCaller, 'exam-1', { reason: 'Appeal' }),
      ).resolves.toMatchObject({ resultsLocked: false, resultsUnlockReason: 'Appeal' });
    });
  });

  describe('legacy v3 compatibility (register & recordResult)', () => {
    it('creates a registration and an EXAM_FEE invoice atomically', async () => {
      const result = await service.register(studentCaller, 'exam-1', { studentId: 'sp-1' });
      expect(ownership.assertCanAccess).toHaveBeenCalledWith(studentCaller, 'sp-1');
      expect(result).toMatchObject({
        id: 'reg-1',
        status: 'PENDING_PAYMENT',
        invoice: { invoiceNo: 'INV-2026-0001', total: 300000 },
      });
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'exam_registration_created', success: true }),
      );
    });

    it('promotes the student rank on legacy PASS and refuses stale downgrade', async () => {
      const registration = {
        id: 'reg-1',
        examId: 'exam-1',
        studentId: 'sp-1',
        status: 'PENDING_PAYMENT',
        exam: { targetRankId: 4 },
      };
      prisma.examRegistration.findUnique.mockResolvedValueOnce(registration);
      prisma.studentProfile.findUnique.mockResolvedValueOnce({ currentBeltRankId: null });
      prisma.examRegistration.update.mockResolvedValueOnce({
        ...registration,
        status: 'RESULT_PASS',
      });
      const result = await service.recordResult(instructorCaller, 'reg-1', {
        status: 'RESULT_PASS',
      });
      expect(result).toMatchObject({ status: 'RESULT_PASS' });

      prisma.examRegistration.findUnique.mockResolvedValueOnce(registration);
      prisma.studentProfile.findUnique.mockResolvedValueOnce({ currentBeltRankId: 6 });
      prisma.beltRank.findMany.mockResolvedValueOnce([
        { id: 6, orderIndex: 16 },
        { id: 4, orderIndex: 10 },
      ]);
      await expect(
        service.recordResult(instructorCaller, 'reg-1', { status: 'RESULT_PASS' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
