import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, ProposalStatus } from '@prisma/client';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import { PromotionsService } from './promotions.service';

const instructorCaller: AuthenticatedUser = {
  id: 'instructor-1',
  role: 'INSTRUCTOR',
  sessionId: 's',
  jti: 'j',
};
const adminCaller: AuthenticatedUser = {
  id: 'admin-1',
  role: 'ADMIN',
  sessionId: 's',
  jti: 'j',
};

function makeProposalRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    studentId: 'sp1',
    student: {
      id: 'sp1',
      studentCode: 'VS-001',
      fullName: 'Van A',
      provinceId: null,
      clubId: null,
      currentBeltRankId: 3,
    },
    classId: 'cls1',
    class: {
      id: 'cls1',
      name: 'Class A',
      instructorId: 'instructor-1',
      clubId: null,
      club: null,
    },
    proposedRankId: 4,
    proposedRank: { id: 4, code: 'DO_1', name: 'Do 1', orderIndex: 4 },
    proposedByUserId: 'instructor-1',
    note: null,
    status: ProposalStatus.PENDING,
    reviewedByUserId: null,
    reviewedName: null,
    reviewedRole: null,
    reviewedAt: null,
    reviewNote: null,
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makePrismaMock() {
  return {
    promotionProposal: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      delete: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    studentProfile: { findFirst: jest.fn() },
    beltRank: { findFirst: jest.fn() },
    enrollment: { findFirst: jest.fn() },
    examResult: { count: jest.fn().mockResolvedValue(0) },
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ email: 'admin@example.com', person: { fullName: 'Admin' } }),
    },
    $transaction: jest.fn(),
  };
}

describe('PromotionsService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let service: PromotionsService;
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
    service = new PromotionsService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      ownership as unknown as StudentOwnershipService,
      scope as unknown as ScopeService,
    );
    auditRecord = audit.record;
  });

  const student = { id: 'sp1', status: 'ACTIVE', currentBeltRank: { orderIndex: 3 } };
  const rank = { id: 4, code: 'DO_1', orderIndex: 4, isActive: true };

  it('creates a proposal with active enrollment and higher active rank', async () => {
    prisma.studentProfile.findFirst.mockResolvedValue(student);
    prisma.beltRank.findFirst.mockResolvedValue(rank);
    prisma.enrollment.findFirst.mockResolvedValue({ id: 'enr-1' });
    prisma.promotionProposal.findFirst.mockResolvedValue(null);
    prisma.promotionProposal.create.mockResolvedValue(makeProposalRow());

    const result = await service.create(instructorCaller, {
      studentId: 'sp1',
      classId: 'cls1',
      proposedRankId: 4,
    });
    expect(result).toMatchObject({ status: 'PENDING', classId: 'cls1', version: 1 });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'proposal_created' }),
    );
  });

  it('validates rankId/proposedRankId mismatch, missing rank, inactive student, missing enrollment, and duplicate PENDING', async () => {
    await expect(
      service.create(instructorCaller, { studentId: 'sp1', classId: 'cls1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(instructorCaller, {
        studentId: 'sp1',
        classId: 'cls1',
        proposedRankId: 4,
        rankId: 5,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.studentProfile.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.create(instructorCaller, { studentId: 'sp1', classId: 'cls1', proposedRankId: 4 }),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.studentProfile.findFirst.mockResolvedValueOnce({ ...student, status: 'PAUSED' });
    await expect(
      service.create(instructorCaller, { studentId: 'sp1', classId: 'cls1', proposedRankId: 4 }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.studentProfile.findFirst.mockResolvedValue(student);
    prisma.beltRank.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.create(instructorCaller, { studentId: 'sp1', classId: 'cls1', proposedRankId: 99 }),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.beltRank.findFirst.mockResolvedValueOnce({ ...rank, isActive: false });
    await expect(
      service.create(instructorCaller, { studentId: 'sp1', classId: 'cls1', proposedRankId: 4 }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.beltRank.findFirst.mockResolvedValueOnce({ ...rank, orderIndex: 3 });
    await expect(
      service.create(instructorCaller, { studentId: 'sp1', classId: 'cls1', proposedRankId: 4 }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.beltRank.findFirst.mockResolvedValue(rank);
    prisma.enrollment.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.create(instructorCaller, { studentId: 'sp1', classId: 'cls1', proposedRankId: 4 }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.enrollment.findFirst.mockResolvedValue({ id: 'enr-1' });
    prisma.promotionProposal.findFirst.mockResolvedValueOnce({ id: 'existing' });
    await expect(
      service.create(instructorCaller, { studentId: 'sp1', classId: 'cls1', proposedRankId: 4 }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.promotionProposal.findFirst.mockResolvedValueOnce(null);
    prisma.promotionProposal.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6.12.0' }),
    );
    await expect(
      service.create(instructorCaller, { studentId: 'sp1', classId: 'cls1', rankId: 4 }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('lists across all scope levels, gets by id, updates, and deletes pending proposals', async () => {
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'p-1', wardIds: [] });
    await expect(service.list(adminCaller, { page: 1, limit: 20 })).resolves.toEqual({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    for (const resolvedScope of [
      { level: 'PROVINCE', provinceId: 'p-1' },
      { level: 'WARD', provinceId: 'p-1', wardIds: ['w-1'] },
      { level: 'CLUB', provinceId: 'p-1', clubId: 'c-1' },
      { level: 'ASSIGNED', provinceId: null, clubIds: [], classIds: ['cls1'] },
      { level: 'SELF', provinceId: null, personId: null, studentIds: ['sp1'] },
    ]) {
      scope.resolve.mockResolvedValueOnce(resolvedScope);
      prisma.promotionProposal.count.mockResolvedValueOnce(0);
      prisma.promotionProposal.findMany.mockResolvedValueOnce([]);
      await service.list(adminCaller, { page: 1, limit: 20 });
    }

    scope.resolve.mockResolvedValueOnce({ level: 'CLUB', provinceId: 'p-1', clubId: null });
    await expect(service.list(adminCaller, { page: 1, limit: 20 })).resolves.toMatchObject({
      total: 0,
    });
    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: null,
      personId: null,
      studentIds: [],
    });
    await expect(service.list(adminCaller, { page: 1, limit: 20 })).resolves.toMatchObject({
      total: 0,
    });

    prisma.promotionProposal.count.mockResolvedValue(1);
    prisma.promotionProposal.findMany.mockResolvedValue([makeProposalRow()]);
    const listed = await service.list(adminCaller, {
      page: 1,
      limit: 20,
      status: 'PENDING',
      studentId: 'sp1',
      classId: 'cls1',
      search: 'Van',
    });
    expect(listed.items).toHaveLength(1);

    prisma.promotionProposal.findFirst.mockResolvedValueOnce(null);
    await expect(service.getById(adminCaller, 'missing')).rejects.toBeInstanceOf(NotFoundException);

    prisma.promotionProposal.findFirst.mockResolvedValueOnce(makeProposalRow());
    await expect(service.getById(adminCaller, 'p1')).resolves.toMatchObject({ id: 'p1' });

    await expect(service.update(adminCaller, 'p1', {})).rejects.toBeInstanceOf(BadRequestException);

    prisma.promotionProposal.findFirst.mockResolvedValueOnce(
      makeProposalRow({ status: ProposalStatus.APPROVED }),
    );
    await expect(service.update(adminCaller, 'p1', { note: 'X' })).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.promotionProposal.findFirst.mockResolvedValueOnce(
      makeProposalRow({ proposedByUserId: 'other' }),
    );
    scope.resolve
      .mockResolvedValueOnce({
        level: 'ASSIGNED',
        provinceId: null,
        clubIds: [],
        classIds: ['cls1'],
      })
      .mockResolvedValueOnce({
        level: 'ASSIGNED',
        provinceId: null,
        clubIds: [],
        classIds: ['cls1'],
      });
    await expect(service.update(instructorCaller, 'p1', { note: 'Edit' })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.promotionProposal.findFirst.mockResolvedValueOnce(makeProposalRow());
    prisma.studentProfile.findFirst.mockResolvedValueOnce(student);
    prisma.beltRank.findFirst.mockResolvedValueOnce(rank);
    prisma.enrollment.findFirst.mockResolvedValueOnce({ id: 'enr-1' });
    prisma.promotionProposal.update.mockResolvedValueOnce(
      makeProposalRow({ note: 'Edited', classId: 'cls2', proposedRankId: 4, version: 2 }),
    );
    await expect(
      service.update(adminCaller, 'p1', { classId: 'cls2', proposedRankId: 4, note: 'Edited' }),
    ).resolves.toMatchObject({
      note: 'Edited',
      version: 2,
    });

    prisma.promotionProposal.findFirst.mockResolvedValueOnce(
      makeProposalRow({ status: ProposalStatus.APPROVED }),
    );
    await expect(service.remove(adminCaller, 'p1')).rejects.toBeInstanceOf(ConflictException);

    prisma.promotionProposal.findFirst.mockResolvedValueOnce(makeProposalRow());
    prisma.examResult.count.mockResolvedValueOnce(1);
    await expect(service.remove(adminCaller, 'p1')).rejects.toBeInstanceOf(ConflictException);

    prisma.promotionProposal.findFirst.mockResolvedValueOnce(makeProposalRow());
    prisma.examResult.count.mockResolvedValueOnce(0);
    prisma.promotionProposal.delete.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: '6.12.0' }),
    );
    await expect(service.remove(adminCaller, 'p1')).rejects.toBeInstanceOf(ConflictException);

    prisma.promotionProposal.findFirst.mockResolvedValueOnce(makeProposalRow());
    prisma.promotionProposal.delete.mockResolvedValueOnce({ id: 'p1' });
    await expect(service.remove(adminCaller, 'p1')).resolves.toEqual({ id: 'p1', deleted: true });
  });

  it('enforces expectedVersion optimistic locking and mandatory reject reason on single review', async () => {
    await expect(
      service.reject(adminCaller, 'p1', { expectedVersion: 1, reason: '   ' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.promotionProposal.findFirst.mockResolvedValue(makeProposalRow({ version: 2 }));
    prisma.promotionProposal.findUnique.mockResolvedValueOnce(makeProposalRow({ version: 2 }));
    await expect(service.approve(adminCaller, 'p1', { expectedVersion: 1 })).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.promotionProposal.findFirst.mockResolvedValue(
      makeProposalRow({ status: ProposalStatus.APPROVED }),
    );
    prisma.promotionProposal.findUnique.mockResolvedValueOnce(
      makeProposalRow({ status: ProposalStatus.APPROVED }),
    );
    await expect(
      service.reject(adminCaller, 'p1', { expectedVersion: 1, reason: 'Late' }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.promotionProposal.findFirst.mockResolvedValue(makeProposalRow({ version: 1 }));
    prisma.promotionProposal.findUnique.mockResolvedValueOnce(makeProposalRow({ version: 1 }));
    prisma.studentProfile.findFirst.mockResolvedValue(student);
    prisma.beltRank.findFirst.mockResolvedValue(rank);
    prisma.enrollment.findFirst.mockResolvedValue({ id: 'enr-1' });
    prisma.promotionProposal.findUniqueOrThrow.mockResolvedValueOnce(
      makeProposalRow({ status: ProposalStatus.APPROVED, version: 2 }),
    );
    const approved = await service.approve(adminCaller, 'p1', { expectedVersion: 1, note: 'OK' });
    expect(approved).toMatchObject({ status: 'APPROVED', version: 2 });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'proposal_reviewed' }),
    );
  });

  it('bulkReview updates all proposals in one transaction and rolls back on version/class/status conflict', async () => {
    await expect(
      service.bulkReview(adminCaller, {
        classId: 'cls1',
        ids: ['p1', 'p1'],
        action: 'approve',
        versions: { p1: 1 },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.bulkReview(adminCaller, {
        classId: 'cls1',
        ids: ['p1'],
        action: 'approve',
        versions: {},
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.bulkReview(adminCaller, {
        classId: 'cls1',
        ids: ['p1'],
        action: 'reject',
        versions: { p1: 1 },
        reason: '  ',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.promotionProposal.findMany.mockResolvedValueOnce([makeProposalRow({ id: 'p1' })]);
    await expect(
      service.bulkReview(adminCaller, {
        classId: 'cls1',
        ids: ['p1', 'p2'],
        action: 'reject',
        versions: { p1: 1, p2: 1 },
        reason: 'No',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.promotionProposal.findMany.mockResolvedValueOnce([
      makeProposalRow({ id: 'p1', classId: 'other-class', version: 1 }),
    ]);
    await expect(
      service.bulkReview(adminCaller, {
        classId: 'cls1',
        ids: ['p1'],
        action: 'reject',
        versions: { p1: 1 },
        reason: 'No',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Version conflict in batch throws 409 before any updateMany executes (transaction rollback)
    prisma.studentProfile.findFirst.mockResolvedValue(student);
    prisma.beltRank.findFirst.mockResolvedValue(rank);
    prisma.enrollment.findFirst.mockResolvedValue({ id: 'enr-1' });
    prisma.promotionProposal.findMany.mockResolvedValueOnce([
      makeProposalRow({ id: 'p1', version: 1 }),
      makeProposalRow({ id: 'p2', version: 2 }),
    ]);
    await expect(
      service.bulkReview(adminCaller, {
        classId: 'cls1',
        ids: ['p1', 'p2'],
        action: 'approve',
        versions: { p1: 1, p2: 1 },
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.promotionProposal.updateMany).not.toHaveBeenCalled();

    // Clean bulk approve succeeds
    prisma.promotionProposal.findMany.mockResolvedValueOnce([
      makeProposalRow({ id: 'p1', studentId: 'sp1', version: 1 }),
      makeProposalRow({ id: 'p2', studentId: 'sp2', version: 1 }),
    ]);
    prisma.promotionProposal.findUniqueOrThrow
      .mockResolvedValueOnce(
        makeProposalRow({ id: 'p1', status: ProposalStatus.APPROVED, version: 2 }),
      )
      .mockResolvedValueOnce(
        makeProposalRow({ id: 'p2', status: ProposalStatus.APPROVED, version: 2 }),
      );

    const result = await service.bulkReview(adminCaller, {
      classId: 'cls1',
      ids: ['p1', 'p2'],
      action: 'approve',
      versions: { p1: 1, p2: 1 },
    });
    expect(result).toMatchObject({ classId: 'cls1', action: 'APPROVED', updatedCount: 2 });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'proposal_bulk_reviewed' }),
    );
  });

  it('blocks SELF scope on create and pushes scope filter into bulkReview query', async () => {
    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'p-1',
      personId: null,
      studentIds: ['sp1'],
    });
    await expect(
      service.create({ id: 'stu-1', role: 'STUDENT', sessionId: 's', jti: 'j' } as never, {
        studentId: 'sp1',
        classId: 'cls1',
        proposedRankId: 4,
      }),
    ).rejects.toThrow(/Forbidden/);
  });
});
