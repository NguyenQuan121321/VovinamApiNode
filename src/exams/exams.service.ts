import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ReviewState } from '@prisma/client';
import { resolveActorDisplayName } from '../attendance/attendance.helpers';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService } from '../auth/scope/scope.service';
import { BillingService } from '../billing/billing.service';
import { nextSequentialCode } from '../billing/sequential-code';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import type {
  AddExamCandidatesDto,
  ApproveBeltExamDto,
  CreateBeltExamDto,
  ExamResultDto,
  ListExamCandidatesQueryDto,
  ListExamRegistrationsQueryDto,
  ListExamsQueryDto,
  RegisterExamDto,
  RejectBeltExamDto,
  ReviewExamCandidatesDto,
  UnlockBeltExamResultsDto,
  UpdateBeltExamDto,
} from './dto/exams.dto';
import {
  assertCanManageExam,
  buildExamReadScopeWhere,
  isForeignKeyRestrictError,
  parseExaminerIds,
  resolveExamWardId,
  serializeExaminerIds,
} from './exams.helpers';

const EXAM_INCLUDE = {
  targetRank: { select: { id: true, code: true, name: true, orderIndex: true } },
  province: { select: { id: true, code: true, name: true } },
  ward: { select: { id: true, code: true, name: true } },
  hostClub: {
    select: {
      id: true,
      code: true,
      name: true,
      wardId: true,
      ward: { select: { provinceId: true } },
    },
  },
} satisfies Prisma.BeltExamInclude;

const CANDIDATE_INCLUDE = {
  student: {
    select: {
      id: true,
      studentCode: true,
      fullName: true,
      currentBeltRankId: true,
      currentBeltRank: { select: { id: true, code: true, name: true, orderIndex: true } },
    },
  },
  club: { select: { id: true, code: true, name: true, wardId: true } },
  sourceWard: { select: { id: true, code: true, name: true } },
  targetRank: { select: { id: true, code: true, name: true, orderIndex: true } },
  invoice: { select: { id: true, invoiceNo: true, total: true, status: true } },
} satisfies Prisma.ExamCandidateInclude;

type ExamWithDetails = Prisma.BeltExamGetPayload<{ include: typeof EXAM_INCLUDE }>;
type CandidateWithDetails = Prisma.ExamCandidateGetPayload<{ include: typeof CANDIDATE_INCLUDE }>;
type ExamRegistrationWithExam = Prisma.ExamRegistrationGetPayload<{
  include: {
    exam: { select: { code: true; title: true; feeAmount: true; examDate: true } };
    student: true;
  };
}> & { exam: { code: string; title: string; feeAmount: number; examDate: Date } };

/**
 * Belt exams & candidates (UC-22.01..UC-22.18):
 * - Multi-unit scoping (province / ward / host club), approval workflow (expectedVersion)
 * - Candidate roster with cross-ward guest review, idempotent EXAM_FEE invoicing (send-fees)
 * - Completion gate (`complete`) and result lock/unlock (`lock-results` / `unlock-results`)
 * - Preserves v3 registration endpoints for backward compatibility.
 */
@Injectable()
export class ExamsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ownership: StudentOwnershipService,
    private readonly billing: BillingService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListExamsQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const callerScope = await this.scope.resolve(caller);
    const scopeWhere = buildExamReadScopeWhere(callerScope);
    if (scopeWhere === null) {
      return { items: [], total: 0, page: query.page, limit: query.limit };
    }

    const filters: Prisma.BeltExamWhereInput[] = [scopeWhere];
    if (query.status !== undefined) {
      if (
        query.status === 'PENDING' ||
        query.status === 'APPROVED' ||
        query.status === 'REJECTED'
      ) {
        filters.push({ approvalStatus: query.status });
      } else {
        filters.push({ status: query.status });
      }
    }
    if (query.approvalStatus !== undefined) {
      filters.push({ approvalStatus: query.approvalStatus });
    }
    if (query.provinceId !== undefined) filters.push({ provinceId: query.provinceId });
    if (query.wardId !== undefined) filters.push({ wardId: query.wardId });
    if (query.hostClubId !== undefined) filters.push({ hostClubId: query.hostClubId });
    if (query.examScope !== undefined) filters.push({ examScope: query.examScope });
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { code: { contains: term, mode: 'insensitive' } },
          { title: { contains: term, mode: 'insensitive' } },
          { location: { contains: term, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.BeltExamWhereInput = { AND: filters };
    const [exams, total] = await this.prisma.$transaction([
      this.prisma.beltExam.findMany({
        where,
        include: EXAM_INCLUDE,
        orderBy: { examDate: 'asc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.beltExam.count({ where }),
    ]);
    return {
      items: exams.map((exam) => this.serializeExam(exam)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getById(caller: AuthenticatedUser, examId: string): Promise<Record<string, unknown>> {
    const exam = await this.loadReadableExam(caller, examId);
    const [registeredCount, candidateCount] = await Promise.all([
      this.prisma.examRegistration.count({
        where: { examId, status: { not: 'CANCELLED' } },
      }),
      this.prisma.examCandidate.count({
        where: { examId, approvalStatus: { not: 'REJECTED' } },
      }),
    ]);
    return { ...this.serializeExam(exam), registeredCount, candidateCount };
  }

  async create(
    caller: AuthenticatedUser,
    dto: CreateBeltExamDto,
  ): Promise<Record<string, unknown>> {
    const targetRankId = this.resolveTargetRankId(dto.targetRankId, dto.rankId, true);
    const feeAmount = this.resolveFeeAmount(dto.feeAmount, dto.fee) ?? 0;
    const registrationDeadline = dto.registrationDeadline ?? dto.examDate;

    await this.assertTargetRank(targetRankId);
    this.assertDateOrder(registrationDeadline, dto.examDate);

    const callerScope = await this.scope.resolve(caller);
    const orgUnits = await this.resolveAndValidateOrgUnits(callerScope, {
      provinceId: dto.provinceId,
      wardId: dto.wardId,
      hostClubId: dto.hostClubId,
    });
    const serializedExaminers = serializeExaminerIds(dto.examinerIds);

    const exam = await this.prisma.beltExam.create({
      data: {
        code: dto.code ?? (await this.generateExamCode()),
        title: dto.title.trim(),
        examDate: new Date(dto.examDate),
        startTime: dto.startTime ?? null,
        location: dto.location?.trim() ?? null,
        targetRankId,
        feeAmount,
        capacity: dto.capacity ?? null,
        registrationDeadline: new Date(registrationDeadline),
        provinceId: orgUnits.provinceId,
        wardId: orgUnits.wardId,
        hostClubId: orgUnits.hostClubId,
        examScope:
          dto.examScope ??
          (orgUnits.hostClubId !== null
            ? 'CLUB'
            : orgUnits.wardId !== null
              ? 'WARD'
              : orgUnits.provinceId !== null
                ? 'PROVINCE'
                : null),
        rankRange: dto.rankRange?.trim() ?? null,
        examinerIds: serializedExaminers ?? null,
        createdBy: caller.id,
        approvalStatus: ReviewState.PENDING,
        version: 1,
      },
      include: EXAM_INCLUDE,
    });
    this.audit.record({
      userId: caller.id,
      event: 'belt_exam_created',
      success: true,
      detail: `belt_exam:${exam.id} code:${exam.code}`,
    });
    return this.serializeExam(exam);
  }

  async update(
    caller: AuthenticatedUser,
    examId: string,
    dto: UpdateBeltExamDto,
  ): Promise<Record<string, unknown>> {
    const existing = await this.loadManageableExam(caller, examId);
    if (existing.approvalStatus === ReviewState.REJECTED) {
      throw new ConflictException('Rejected exams cannot be updated');
    }
    if (existing.completedAt !== null || existing.resultsLocked) {
      throw new ConflictException('Completed or locked exams cannot be updated');
    }

    const nextRankId = this.resolveTargetRankId(dto.targetRankId, dto.rankId, false);
    const nextFee = this.resolveFeeAmount(dto.feeAmount, dto.fee);
    if (nextRankId !== undefined) {
      await this.assertTargetRank(nextRankId);
    }
    const deadline = dto.registrationDeadline ?? existing.registrationDeadline.toISOString();
    const examDate = dto.examDate ?? existing.examDate.toISOString();
    this.assertDateOrder(deadline, examDate);

    let orgPatch: {
      provinceId?: string | null;
      wardId?: string | null;
      hostClubId?: string | null;
    } = {};
    if (dto.provinceId !== undefined || dto.wardId !== undefined || dto.hostClubId !== undefined) {
      const callerScope = await this.scope.resolve(caller);
      orgPatch = await this.resolveAndValidateOrgUnits(callerScope, {
        provinceId: dto.provinceId ?? existing.provinceId ?? undefined,
        wardId: dto.wardId ?? existing.wardId ?? undefined,
        hostClubId: dto.hostClubId ?? existing.hostClubId ?? undefined,
      });
    }

    const serializedExaminers = serializeExaminerIds(dto.examinerIds);
    const data: Prisma.BeltExamUpdateInput = {
      version: { increment: 1 },
      ...(dto.code !== undefined ? { code: dto.code.trim() } : {}),
      ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
      ...(dto.examDate !== undefined ? { examDate: new Date(dto.examDate) } : {}),
      ...(dto.startTime !== undefined ? { startTime: dto.startTime } : {}),
      ...(dto.location !== undefined ? { location: dto.location.trim() } : {}),
      ...(nextRankId !== undefined ? { targetRank: { connect: { id: nextRankId } } } : {}),
      ...(nextFee !== undefined ? { feeAmount: nextFee } : {}),
      ...(dto.capacity !== undefined ? { capacity: dto.capacity } : {}),
      ...(dto.registrationDeadline !== undefined
        ? { registrationDeadline: new Date(dto.registrationDeadline) }
        : {}),
      ...(dto.status !== undefined ? { status: dto.status } : {}),
      ...(dto.examScope !== undefined ? { examScope: dto.examScope } : {}),
      ...(dto.rankRange !== undefined ? { rankRange: dto.rankRange.trim() } : {}),
      ...(serializedExaminers !== undefined ? { examinerIds: serializedExaminers } : {}),
      ...(orgPatch.provinceId !== undefined
        ? {
            province:
              orgPatch.provinceId === null
                ? { disconnect: true }
                : { connect: { id: orgPatch.provinceId } },
          }
        : {}),
      ...(orgPatch.wardId !== undefined
        ? {
            ward:
              orgPatch.wardId === null
                ? { disconnect: true }
                : { connect: { id: orgPatch.wardId } },
          }
        : {}),
      ...(orgPatch.hostClubId !== undefined
        ? {
            hostClub:
              orgPatch.hostClubId === null
                ? { disconnect: true }
                : { connect: { id: orgPatch.hostClubId } },
          }
        : {}),
    };

    const updated = await this.prisma.beltExam.update({
      where: { id: examId },
      data,
      include: EXAM_INCLUDE,
    });
    this.audit.record({
      userId: caller.id,
      event: 'belt_exam_updated',
      success: true,
      detail: `belt_exam:${examId}`,
    });
    return this.serializeExam(updated);
  }

  async remove(caller: AuthenticatedUser, examId: string): Promise<{ id: string; deleted: true }> {
    const existing = await this.loadManageableExam(caller, examId);
    if (existing.completedAt !== null || existing.resultsLocked) {
      throw new ConflictException('Completed or locked exams cannot be deleted');
    }
    const [registrations, candidates, results] = await Promise.all([
      this.prisma.examRegistration.count({ where: { examId } }),
      this.prisma.examCandidate.count({ where: { examId } }),
      this.prisma.examResult.count({ where: { examId } }),
    ]);
    if (registrations + candidates + results > 0) {
      throw new ConflictException(
        'Cannot delete belt exam because it has registrations, candidates, or results',
      );
    }
    try {
      await this.prisma.beltExam.delete({ where: { id: examId } });
    } catch (error) {
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException(
          'Cannot delete belt exam because it is referenced by existing records',
        );
      }
      throw error;
    }
    this.audit.record({
      userId: caller.id,
      event: 'belt_exam_deleted',
      success: true,
      detail: `belt_exam:${examId} code:${existing.code}`,
    });
    return { id: examId, deleted: true };
  }

  async approveExam(
    caller: AuthenticatedUser,
    examId: string,
    dto: ApproveBeltExamDto,
  ): Promise<Record<string, unknown>> {
    const note = (dto.reason ?? dto.note)?.trim();
    return this.decideExamApproval(
      caller,
      examId,
      ReviewState.APPROVED,
      dto.expectedVersion,
      note === '' ? null : (note ?? null),
    );
  }

  async rejectExam(
    caller: AuthenticatedUser,
    examId: string,
    dto: RejectBeltExamDto,
  ): Promise<Record<string, unknown>> {
    const reason = dto.reason.trim();
    if (reason === '') {
      throw new BadRequestException('Reason is required when rejecting a belt exam');
    }
    return this.decideExamApproval(
      caller,
      examId,
      ReviewState.REJECTED,
      dto.expectedVersion,
      reason,
    );
  }

  async listCandidates(
    caller: AuthenticatedUser,
    examId: string,
    query: ListExamCandidatesQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const exam = await this.loadReadableExam(caller, examId);
    const callerScope = await this.scope.resolve(caller);
    const filters: Prisma.ExamCandidateWhereInput[] = [{ examId }];

    const examWardId = resolveExamWardId(exam);
    if (callerScope.level === 'WARD') {
      if (callerScope.wardIds.length === 0) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      const isOrganizer = examWardId !== null && callerScope.wardIds.includes(examWardId);
      if (!isOrganizer) {
        filters.push({
          OR: [
            { sourceWardId: { in: callerScope.wardIds } },
            { club: { wardId: { in: callerScope.wardIds } } },
            { student: { club: { wardId: { in: callerScope.wardIds } } } },
          ],
        });
      }
    } else if (callerScope.level === 'CLUB') {
      if (callerScope.clubId === null) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({
        OR: [{ clubId: callerScope.clubId }, { student: { clubId: callerScope.clubId } }],
      });
    } else if (callerScope.level === 'ASSIGNED') {
      filters.push({
        student: {
          enrollments: {
            some: { leftAt: null, cancelledAt: null, class: { instructorId: caller.id } },
          },
        },
      });
    } else if (callerScope.level === 'SELF') {
      if (callerScope.studentIds.length === 0) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({ studentId: { in: callerScope.studentIds } });
    }

    if (query.approvalStatus !== undefined) {
      filters.push({ approvalStatus: query.approvalStatus });
    }
    if (query.clubId !== undefined) {
      filters.push({ clubId: query.clubId });
    }
    if (query.sourceWardId !== undefined) {
      filters.push({ sourceWardId: query.sourceWardId });
    }
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { student: { fullName: { contains: term, mode: 'insensitive' } } },
          { student: { studentCode: { contains: term, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.ExamCandidateWhereInput = { AND: filters };
    const [total, candidates] = await this.prisma.$transaction([
      this.prisma.examCandidate.count({ where }),
      this.prisma.examCandidate.findMany({
        where,
        include: CANDIDATE_INCLUDE,
        orderBy: { createdAt: 'asc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);

    return {
      items: candidates.map((c) => this.serializeCandidate(c, examWardId)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async addCandidates(
    caller: AuthenticatedUser,
    examId: string,
    dto: AddExamCandidatesDto,
  ): Promise<Record<string, unknown>> {
    const uniqueIds = [...new Set(dto.studentIds)];
    if (uniqueIds.length !== dto.studentIds.length) {
      throw new BadRequestException('Duplicate studentIds in candidate submission');
    }
    const overrideRankId = this.resolveTargetRankId(dto.targetRankId, dto.rankId, false);
    const exam = await this.loadReadableExam(caller, examId);

    for (const studentId of uniqueIds) {
      await this.ownership.assertCanAccess(caller, studentId);
    }

    const examWardId = resolveExamWardId(exam);
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "belt_exams" WHERE id = ${examId}::uuid FOR UPDATE`;
      const lockedExam = await tx.beltExam.findUnique({
        where: { id: examId },
        include: EXAM_INCLUDE,
      });
      if (lockedExam === null) {
        throw new NotFoundException('Not found');
      }
      if (lockedExam.approvalStatus !== ReviewState.APPROVED || lockedExam.status === 'CANCELLED') {
        throw new ConflictException('Belt exam must be APPROVED before adding candidates');
      }
      if (lockedExam.completedAt !== null || lockedExam.resultsLocked) {
        throw new ConflictException('Cannot add candidates after exam completion or result lock');
      }

      const targetRankId = overrideRankId ?? lockedExam.targetRankId;
      const targetRank = await tx.beltRank.findUnique({ where: { id: targetRankId } });
      if (targetRank === null) {
        throw new NotFoundException('Not found');
      }
      if (!targetRank.isActive) {
        throw new ConflictException('Target belt rank is not active');
      }

      if (lockedExam.capacity !== null) {
        const activeCount = await tx.examCandidate.count({
          where: { examId, approvalStatus: { not: ReviewState.REJECTED } },
        });
        if (activeCount + uniqueIds.length > lockedExam.capacity) {
          throw new ConflictException('Exam capacity reached');
        }
      }

      const existing = await tx.examCandidate.findMany({
        where: { examId, studentId: { in: uniqueIds } },
        select: { studentId: true },
      });
      if (existing.length > 0) {
        throw new ConflictException('One or more students are already registered as candidates');
      }

      const students = await tx.studentProfile.findMany({
        where: { id: { in: uniqueIds }, deletedAt: null },
        include: {
          currentBeltRank: { select: { orderIndex: true } },
          club: { select: { id: true, wardId: true } },
          enrollments: {
            where: { leftAt: null, cancelledAt: null },
            orderBy: { enrolledAt: 'desc' },
            take: 1,
            select: {
              class: {
                select: {
                  clubId: true,
                  club: { select: { wardId: true } },
                },
              },
            },
          },
        },
      });
      if (students.length !== uniqueIds.length) {
        throw new NotFoundException('Not found');
      }

      const byId = new Map(students.map((st) => [st.id, st]));
      const now = new Date();
      const inserted: CandidateWithDetails[] = [];

      for (const studentId of uniqueIds) {
        const profile = byId.get(studentId);
        if (profile === undefined) {
          throw new NotFoundException('Not found');
        }
        if (profile.status !== 'ACTIVE') {
          throw new ConflictException(`Student ${profile.fullName} is not active`);
        }
        const currentOrder = profile.currentBeltRank?.orderIndex ?? 0;
        if (currentOrder >= targetRank.orderIndex) {
          throw new ConflictException(
            `Student ${profile.fullName} already holds this rank or higher`,
          );
        }

        const clubId = profile.clubId ?? profile.enrollments[0]?.class.clubId ?? null;
        const sourceWardId =
          profile.club?.wardId ?? profile.enrollments[0]?.class.club?.wardId ?? null;
        const isGuest = examWardId !== null && sourceWardId !== null && sourceWardId !== examWardId;

        const row = await tx.examCandidate.create({
          data: {
            examId,
            studentId,
            clubId,
            sourceWardId,
            targetRankId,
            fee: dto.fee ?? lockedExam.feeAmount,
            approvalStatus: isGuest ? ReviewState.PENDING : ReviewState.APPROVED,
            approvedBy: isGuest ? null : caller.id,
            approvedAt: isGuest ? null : now,
            createdBy: caller.id,
          },
          include: CANDIDATE_INCLUDE,
        });
        inserted.push(row);
      }

      return inserted;
    });

    this.audit.record({
      userId: caller.id,
      event: 'exam_candidates_added',
      success: true,
      detail: `belt_exam:${examId} count:${created.length}`,
    });

    return {
      examId,
      addedCount: created.length,
      items: created.map((c) => this.serializeCandidate(c, examWardId)),
    };
  }

  async reviewCandidates(
    caller: AuthenticatedUser,
    examId: string,
    dto: ReviewExamCandidatesDto,
  ): Promise<Record<string, unknown>> {
    const exam = await this.loadManageableExam(caller, examId);
    const uniqueIds = [...new Set(dto.candidateIds)];
    if (uniqueIds.length !== dto.candidateIds.length) {
      throw new BadRequestException('Duplicate candidateIds in review request');
    }
    const reason = dto.reason?.trim() ?? null;
    if (dto.decision === 'REJECTED' && (reason === null || reason === '')) {
      throw new BadRequestException('Reason is required when rejecting guest candidates');
    }

    const examWardId = resolveExamWardId(exam);
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "belt_exams" WHERE id = ${examId}::uuid FOR UPDATE`;
      const lockedExam = await tx.beltExam.findUnique({ where: { id: examId } });
      if (lockedExam === null) {
        throw new NotFoundException('Not found');
      }
      if (lockedExam.approvalStatus !== ReviewState.APPROVED || lockedExam.status === 'CANCELLED') {
        throw new ConflictException('Belt exam must be APPROVED before reviewing candidates');
      }
      if (lockedExam.completedAt !== null || lockedExam.resultsLocked) {
        throw new ConflictException('Cannot review candidates after exam completion or lock');
      }

      const candidates = await tx.examCandidate.findMany({
        where: { examId, id: { in: uniqueIds } },
      });
      if (candidates.length !== uniqueIds.length) {
        throw new NotFoundException('Not found');
      }
      for (const candidate of candidates) {
        if (candidate.approvalStatus !== ReviewState.PENDING) {
          throw new ConflictException(`Candidate ${candidate.id} is not pending approval`);
        }
      }

      if (dto.decision === 'APPROVED' && lockedExam.capacity !== null) {
        const approvedCount = await tx.examCandidate.count({
          where: { examId, approvalStatus: ReviewState.APPROVED },
        });
        if (approvedCount + uniqueIds.length > lockedExam.capacity) {
          throw new ConflictException('Exam capacity reached');
        }
      }

      const now = new Date();
      await tx.examCandidate.updateMany({
        where: { examId, id: { in: uniqueIds }, approvalStatus: ReviewState.PENDING },
        data: {
          approvalStatus: dto.decision,
          approvedBy: caller.id,
          approvedAt: now,
          rejectReason: dto.decision === 'REJECTED' ? reason : null,
        },
      });

      return tx.examCandidate.findMany({
        where: { examId, id: { in: uniqueIds } },
        include: CANDIDATE_INCLUDE,
        orderBy: { createdAt: 'asc' },
      });
    });

    this.audit.record({
      userId: caller.id,
      event: 'exam_candidates_reviewed',
      success: true,
      detail: `belt_exam:${examId} decision:${dto.decision} count:${updated.length}`,
    });

    return {
      examId,
      decision: dto.decision,
      updatedCount: updated.length,
      items: updated.map((c) => this.serializeCandidate(c, examWardId)),
    };
  }

  async sendFees(caller: AuthenticatedUser, examId: string): Promise<Record<string, unknown>> {
    await this.loadManageableExam(caller, examId);

    const summary = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "belt_exams" WHERE id = ${examId}::uuid FOR UPDATE`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7062026)`;

      const exam = await tx.beltExam.findUnique({ where: { id: examId } });
      if (exam === null) {
        throw new NotFoundException('Not found');
      }
      if (exam.approvalStatus !== ReviewState.APPROVED || exam.status === 'CANCELLED') {
        throw new ConflictException('Belt exam must be APPROVED before sending fees');
      }

      const candidates = await tx.examCandidate.findMany({
        where: { examId, approvalStatus: ReviewState.APPROVED },
        orderBy: { createdAt: 'asc' },
      });

      const year = new Date().getUTCFullYear();
      const prefix = `INV-${year}-`;
      let nextSeq: number | null = null;
      let createdCount = 0;
      let skippedAlreadySent = 0;
      let skippedZeroFee = 0;
      const invoiceIds: string[] = [];

      for (const candidate of candidates) {
        if (candidate.invoiceId !== null) {
          skippedAlreadySent += 1;
          continue;
        }
        const amount = candidate.fee ?? exam.feeAmount;
        if (amount <= 0) {
          skippedZeroFee += 1;
          continue;
        }

        let invoiceNo: string;
        if (nextSeq === null) {
          invoiceNo = await this.billing.nextInvoiceNo(tx, year);
          const suffix = Number.parseInt(invoiceNo.slice(prefix.length), 10);
          nextSeq = Number.isFinite(suffix) ? suffix : 1;
        } else {
          nextSeq += 1;
          invoiceNo = `${prefix}${String(nextSeq).padStart(4, '0')}`;
        }

        const invoice = await tx.invoice.create({
          data: {
            invoiceNo,
            studentId: candidate.studentId,
            type: 'EXAM_FEE',
            subtotal: amount,
            discount: 0,
            total: amount,
            baseAmount: amount,
            status: 'UNPAID',
            dueDate: exam.examDate,
            note: `Belt exam ${exam.code} (${exam.title})`,
            createdBy: caller.id,
          },
        });
        await tx.invoiceItem.create({
          data: {
            invoiceId: invoice.id,
            description: `Belt exam fee ${exam.code} — ${exam.title}`,
            quantity: 1,
            unitAmount: amount,
            amount,
          },
        });
        await tx.examCandidate.update({
          where: { id: candidate.id },
          data: { invoiceId: invoice.id, feeSentAt: new Date() },
        });
        createdCount += 1;
        invoiceIds.push(invoice.id);
      }

      return { examId, createdCount, skippedAlreadySent, skippedZeroFee, invoiceIds };
    });

    this.audit.record({
      userId: caller.id,
      event: 'exam_fees_sent',
      success: true,
      detail: `belt_exam:${examId} created:${summary.createdCount} skippedExisting:${summary.skippedAlreadySent}`,
    });
    return summary;
  }

  async complete(caller: AuthenticatedUser, examId: string): Promise<Record<string, unknown>> {
    const existing = await this.loadManageableExam(caller, examId);
    if (existing.approvalStatus !== ReviewState.APPROVED || existing.status === 'CANCELLED') {
      throw new ConflictException('Only an APPROVED belt exam can be completed');
    }
    if (existing.completedAt !== null) {
      throw new ConflictException('Belt exam is already completed');
    }

    const updated = await this.prisma.beltExam.update({
      where: { id: examId },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        completedBy: caller.id,
        version: { increment: 1 },
      },
      include: EXAM_INCLUDE,
    });
    this.audit.record({
      userId: caller.id,
      event: 'belt_exam_completed',
      success: true,
      detail: `belt_exam:${examId}`,
    });
    return this.serializeExam(updated);
  }

  async lockResults(caller: AuthenticatedUser, examId: string): Promise<Record<string, unknown>> {
    const existing = await this.loadManageableExam(caller, examId);
    if (existing.approvalStatus !== ReviewState.APPROVED || existing.completedAt === null) {
      throw new ConflictException('Belt exam must be completed before locking results');
    }
    if (existing.resultsLocked) {
      throw new ConflictException('Exam results are already locked');
    }

    const updated = await this.prisma.beltExam.update({
      where: { id: examId },
      data: {
        resultsLocked: true,
        resultsLockedAt: new Date(),
        resultsLockedBy: caller.id,
        version: { increment: 1 },
      },
      include: EXAM_INCLUDE,
    });
    this.audit.record({
      userId: caller.id,
      event: 'belt_exam_results_locked',
      success: true,
      detail: `belt_exam:${examId}`,
    });
    return this.serializeExam(updated);
  }

  async unlockResults(
    caller: AuthenticatedUser,
    examId: string,
    dto: UnlockBeltExamResultsDto,
  ): Promise<Record<string, unknown>> {
    const reason = dto.reason.trim();
    if (reason === '') {
      throw new BadRequestException('Reason is required when unlocking exam results');
    }
    const existing = await this.loadManageableExam(caller, examId);
    if (!existing.resultsLocked) {
      throw new ConflictException('Exam results are not locked');
    }

    const updated = await this.prisma.beltExam.update({
      where: { id: examId },
      data: {
        resultsLocked: false,
        resultsUnlockedAt: new Date(),
        resultsUnlockedBy: caller.id,
        resultsUnlockReason: reason,
        version: { increment: 1 },
      },
      include: EXAM_INCLUDE,
    });
    this.audit.record({
      userId: caller.id,
      event: 'belt_exam_results_unlocked',
      success: true,
      detail: `belt_exam:${examId}`,
    });
    return this.serializeExam(updated);
  }

  /**
   * Legacy v3 registration (retained for compatibility with v3 E2E tests):
   * STUDENT self / PARENT verified-link registration through the ownership
   * guard. Creates the registration and its EXAM_FEE invoice atomically.
   */
  async register(
    caller: AuthenticatedUser,
    examId: string,
    dto: RegisterExamDto,
  ): Promise<Record<string, unknown>> {
    await this.ownership.assertCanAccess(caller, dto.studentId);
    const registration = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "belt_exams" WHERE id = ${examId}::uuid FOR UPDATE`;
      const exam = await tx.beltExam.findUnique({ where: { id: examId } });
      if (exam === null) {
        throw new NotFoundException('Not found');
      }
      if (exam.status !== 'OPEN') {
        throw new ConflictException('Exam is not open for registration');
      }
      if (new Date() > exam.registrationDeadline) {
        throw new ConflictException('Registration deadline has passed');
      }
      const profile = await tx.studentProfile.findFirst({
        where: { id: dto.studentId, deletedAt: null },
      });
      if (profile === null) {
        throw new NotFoundException('Not found');
      }
      if (profile.status !== 'ACTIVE') {
        throw new ConflictException('Student profile is not active');
      }
      if (profile.currentBeltRankId !== null) {
        const ranks = await tx.beltRank.findMany({
          where: { id: { in: [profile.currentBeltRankId, exam.targetRankId] } },
          select: { id: true, orderIndex: true },
        });
        const current = ranks.find((r) => r.id === profile.currentBeltRankId);
        const target = ranks.find((r) => r.id === exam.targetRankId);
        if (
          current !== undefined &&
          target !== undefined &&
          current.orderIndex >= target.orderIndex
        ) {
          throw new ConflictException('Student already holds this rank or higher');
        }
      }
      if (exam.capacity !== null) {
        const registered = await tx.examRegistration.count({
          where: { examId, status: { not: 'CANCELLED' } },
        });
        if (registered >= exam.capacity) {
          throw new ConflictException('Exam is full');
        }
      }
      const duplicate = await tx.examRegistration.findUnique({
        where: { examId_studentId: { examId, studentId: dto.studentId } },
        select: { id: true },
      });
      if (duplicate !== null) {
        throw new ConflictException('Student is already registered for this exam');
      }
      const created = await tx.examRegistration.create({
        data: {
          examId,
          studentId: dto.studentId,
          currentRankId: profile.currentBeltRankId,
          targetRankId: exam.targetRankId,
        },
        include: {
          exam: { select: { code: true, title: true, feeAmount: true, examDate: true } },
          student: true,
        },
      });
      const invoice = await this.billing.createExamFeeInvoice(tx, {
        studentId: dto.studentId,
        exam: created.exam,
        examRegistrationId: created.id,
        createdBy: caller.id,
      });
      return { registration: created, invoice };
    });
    this.audit.record({
      event: 'exam_registration_created',
      success: true,
      detail: `exam_registration:${registration.registration.id} student:${dto.studentId} exam:${examId}`,
    });
    return this.serializeRegistration(registration.registration, registration.invoice);
  }

  /** Legacy v3 result entry (retained for compatibility with v3 E2E tests). */
  async recordResult(
    caller: AuthenticatedUser,
    registrationId: string,
    dto: ExamResultDto,
  ): Promise<Record<string, unknown>> {
    let examinerId = caller.id;
    if (dto.examinerId !== undefined) {
      if (caller.role !== 'ADMIN') {
        throw new BadRequestException('Only an admin can attribute a different examiner');
      }
      const examiner = await this.prisma.user.findFirst({
        where: {
          id: dto.examinerId,
          deletedAt: null,
          isActive: true,
          role: { in: ['INSTRUCTOR', 'ADMIN'] },
        },
        select: { id: true },
      });
      if (examiner === null) {
        throw new NotFoundException('Not found');
      }
      examinerId = examiner.id;
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const registration = await tx.examRegistration.findUnique({
        where: { id: registrationId },
        include: { exam: { select: { targetRankId: true } } },
      });
      if (registration === null) {
        throw new NotFoundException('Not found');
      }
      if (caller.role !== 'ADMIN') {
        await this.ownership.assertCanAccess(caller, registration.studentId);
      }
      if (registration.status === 'RESULT_PASS' || registration.status === 'RESULT_FAIL') {
        throw new ConflictException('Result already recorded');
      }
      if (registration.status === 'CANCELLED') {
        throw new ConflictException('Registration is cancelled');
      }
      const result = await tx.examRegistration.update({
        where: { id: registrationId },
        data: {
          status: dto.status,
          resultNote: dto.resultNote,
          examinerId,
        },
      });
      if (dto.status === 'RESULT_PASS') {
        const profile = await tx.studentProfile.findUnique({
          where: { id: registration.studentId },
          select: { currentBeltRankId: true },
        });
        if (profile?.currentBeltRankId != null) {
          const ranks = await tx.beltRank.findMany({
            where: { id: { in: [profile.currentBeltRankId, registration.exam.targetRankId] } },
            select: { id: true, orderIndex: true },
          });
          const current = ranks.find((r) => r.id === profile.currentBeltRankId);
          const target = ranks.find((r) => r.id === registration.exam.targetRankId);
          if (
            current !== undefined &&
            target !== undefined &&
            current.orderIndex >= target.orderIndex
          ) {
            throw new ConflictException('Student already holds this rank or higher');
          }
        }
        await tx.studentProfile.update({
          where: { id: registration.studentId },
          data: { currentBeltRankId: registration.exam.targetRankId },
        });
      }
      return result;
    });
    this.audit.record({
      event: 'exam_result_recorded',
      success: true,
      detail: `exam_registration:${registrationId} outcome:${dto.status} examiner:${examinerId}`,
    });
    return {
      id: updated.id,
      examId: updated.examId,
      studentId: updated.studentId,
      status: updated.status,
      resultNote: updated.resultNote,
      examinerId: updated.examinerId,
    };
  }

  /** Legacy v3 registration history (retained for compatibility with v3 E2E tests). */
  async listStudentRegistrations(
    caller: AuthenticatedUser,
    studentId: string,
    query: ListExamRegistrationsQueryDto,
  ): Promise<Record<string, unknown>> {
    await this.ownership.assertCanAccess(caller, studentId);
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const where = { studentId };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.examRegistration.count({ where }),
      this.prisma.examRegistration.findMany({
        where,
        include: {
          exam: { select: { id: true, code: true, title: true, examDate: true } },
          targetRank: { select: { code: true, name: true, orderIndex: true } },
          currentRank: { select: { code: true, name: true, orderIndex: true } },
        },
        orderBy: { exam: { examDate: 'desc' } },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        exam: row.exam,
        status: row.status,
        rankAtRegistration: row.currentRank,
        targetRank: row.targetRank,
        resultNote: row.resultNote,
        resultRecordedAt: row.updatedAt,
      })),
      total,
      page,
      limit,
    };
  }

  private async decideExamApproval(
    caller: AuthenticatedUser,
    examId: string,
    nextApprovalStatus: ReviewState,
    expectedVersion: number,
    reviewReason: string | null,
  ): Promise<Record<string, unknown>> {
    await this.loadManageableExam(caller, examId);
    const updated = await this.prisma.$transaction(async (tx) => {
      const exam = await tx.beltExam.findUnique({ where: { id: examId } });
      if (exam === null) {
        throw new NotFoundException('Not found');
      }
      if (exam.approvalStatus !== ReviewState.PENDING) {
        throw new ConflictException('Only PENDING belt exams can be reviewed');
      }
      if (exam.version !== expectedVersion) {
        throw new ConflictException('Belt exam has been modified; reload and try again');
      }
      const reviewerName = await resolveActorDisplayName(tx, caller.id);
      const nextLifecycle =
        nextApprovalStatus === ReviewState.APPROVED
          ? exam.status === 'DRAFT'
            ? 'OPEN'
            : exam.status
          : 'CANCELLED';

      const result = await tx.beltExam.updateMany({
        where: { id: examId, approvalStatus: ReviewState.PENDING, version: expectedVersion },
        data: {
          approvalStatus: nextApprovalStatus,
          status: nextLifecycle,
          reviewedBy: caller.id,
          reviewedName: reviewerName,
          reviewedRole: caller.role,
          reviewedAt: new Date(),
          reviewReason,
          version: { increment: 1 },
        },
      });
      if (result.count !== 1) {
        throw new ConflictException('Belt exam has been modified; reload and try again');
      }
      return tx.beltExam.findUniqueOrThrow({ where: { id: examId }, include: EXAM_INCLUDE });
    });

    this.audit.record({
      userId: caller.id,
      event:
        nextApprovalStatus === ReviewState.APPROVED ? 'belt_exam_approved' : 'belt_exam_rejected',
      success: true,
      detail: `belt_exam:${examId} status:${nextApprovalStatus}`,
    });
    return this.serializeExam(updated);
  }

  private async loadReadableExam(
    caller: AuthenticatedUser,
    examId: string,
  ): Promise<ExamWithDetails> {
    const callerScope = await this.scope.resolve(caller);
    const scopeWhere = buildExamReadScopeWhere(callerScope);
    if (scopeWhere === null) {
      throw new NotFoundException('Not found');
    }
    const exam = await this.prisma.beltExam.findFirst({
      where: { AND: [{ id: examId }, scopeWhere] },
      include: EXAM_INCLUDE,
    });
    if (exam === null) {
      throw new NotFoundException('Not found');
    }
    return exam;
  }

  private async loadManageableExam(
    caller: AuthenticatedUser,
    examId: string,
  ): Promise<ExamWithDetails> {
    const exam = await this.prisma.beltExam.findUnique({
      where: { id: examId },
      include: EXAM_INCLUDE,
    });
    if (exam === null) {
      throw new NotFoundException('Not found');
    }
    const callerScope = await this.scope.resolve(caller);
    assertCanManageExam(callerScope, exam);
    return exam;
  }

  private async resolveAndValidateOrgUnits(
    scope: Awaited<ReturnType<ScopeService['resolve']>>,
    input: { provinceId?: string; wardId?: string; hostClubId?: string },
  ): Promise<{ provinceId: string | null; wardId: string | null; hostClubId: string | null }> {
    let club: { id: string; wardId: string; ward: { provinceId: string } } | null = null;
    if (input.hostClubId !== undefined) {
      club = await this.prisma.club.findUnique({
        where: { id: input.hostClubId },
        select: { id: true, wardId: true, ward: { select: { provinceId: true } } },
      });
      if (club === null) {
        throw new NotFoundException('Not found');
      }
      if (input.wardId !== undefined && club.wardId !== input.wardId) {
        throw new BadRequestException('hostClubId does not belong to wardId');
      }
      if (input.provinceId !== undefined && club.ward.provinceId !== input.provinceId) {
        throw new BadRequestException('hostClubId does not belong to provinceId');
      }
    }

    let ward: { id: string; provinceId: string } | null = null;
    const effectiveWardId = input.wardId ?? club?.wardId;
    if (effectiveWardId !== undefined) {
      ward = await this.prisma.ward.findUnique({
        where: { id: effectiveWardId },
        select: { id: true, provinceId: true },
      });
      if (ward === null) {
        throw new NotFoundException('Not found');
      }
      if (input.provinceId !== undefined && ward.provinceId !== input.provinceId) {
        throw new BadRequestException('wardId does not belong to provinceId');
      }
    }

    let provinceId: string | null =
      input.provinceId ?? club?.ward.provinceId ?? ward?.provinceId ?? scope.provinceId ?? null;
    if (provinceId !== null && input.provinceId !== undefined) {
      const prov = await this.prisma.province.findUnique({
        where: { id: provinceId },
        select: { id: true },
      });
      if (prov === null) {
        throw new NotFoundException('Not found');
      }
    }

    let wardId = effectiveWardId ?? null;
    const hostClubId = input.hostClubId ?? null;

    if (scope.level === 'PROVINCE') {
      if (scope.provinceId !== null && provinceId !== null && provinceId !== scope.provinceId) {
        throw new NotFoundException('Not found');
      }
      provinceId = provinceId ?? scope.provinceId;
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        throw new NotFoundException('Not found');
      }
      if (wardId === null && scope.wardIds.length === 1) {
        wardId = scope.wardIds[0] as string;
      }
      if (wardId === null || !scope.wardIds.includes(wardId)) {
        throw new NotFoundException('Not found');
      }
      if (scope.provinceId !== null && provinceId !== null && provinceId !== scope.provinceId) {
        throw new NotFoundException('Not found');
      }
      provinceId = provinceId ?? scope.provinceId;
    } else {
      throw new NotFoundException('Not found');
    }

    return { provinceId, wardId, hostClubId };
  }

  private resolveTargetRankId(
    targetRankId: number | undefined,
    rankId: number | undefined,
    required: true,
  ): number;
  private resolveTargetRankId(
    targetRankId: number | undefined,
    rankId: number | undefined,
    required: false,
  ): number | undefined;
  private resolveTargetRankId(
    targetRankId: number | undefined,
    rankId: number | undefined,
    required: boolean,
  ): number | undefined {
    if (targetRankId !== undefined && rankId !== undefined && targetRankId !== rankId) {
      throw new BadRequestException('targetRankId and rankId must match when both are provided');
    }
    const resolved = targetRankId ?? rankId;
    if (required && resolved === undefined) {
      throw new BadRequestException('targetRankId or rankId is required');
    }
    return resolved;
  }

  private resolveFeeAmount(
    feeAmount: number | undefined,
    fee: number | undefined,
  ): number | undefined {
    if (feeAmount !== undefined && fee !== undefined && feeAmount !== fee) {
      throw new BadRequestException('feeAmount and fee must match when both are provided');
    }
    return feeAmount ?? fee;
  }

  private async assertTargetRank(rankId: number): Promise<void> {
    const rank = await this.prisma.beltRank.findUnique({ where: { id: rankId } });
    if (rank === null) {
      throw new NotFoundException('Not found');
    }
    if (!rank.isActive) {
      throw new ConflictException('Belt rank is not active');
    }
  }

  private assertDateOrder(registrationDeadline: string | Date, examDate: string | Date): void {
    if (new Date(registrationDeadline) > new Date(examDate)) {
      throw new BadRequestException('Registration deadline must not be after the exam date');
    }
  }

  /** Exam code EXAM-<year>-<NN>; unique-constraint safe via bounded retries. */
  private async generateExamCode(): Promise<string> {
    const year = new Date().getUTCFullYear();
    const prefix = `EXAM-${year}-`;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const rows = await this.prisma.beltExam.findMany({
        where: { code: { startsWith: prefix } },
        select: { code: true },
      });
      const code = nextSequentialCode(
        prefix,
        rows.map((row) => row.code),
        2,
      );
      const clash = await this.prisma.beltExam.findUnique({ where: { code } });
      if (clash === null) {
        return code;
      }
    }
    throw new ConflictException('Could not generate a unique exam code');
  }

  private serializeExam(exam: ExamWithDetails): Record<string, unknown> {
    return {
      id: exam.id,
      code: exam.code,
      title: exam.title,
      examDate: exam.examDate,
      startTime: exam.startTime,
      location: exam.location,
      targetRankId: exam.targetRankId,
      rankId: exam.targetRankId,
      targetRank: exam.targetRank,
      feeAmount: exam.feeAmount,
      fee: exam.feeAmount,
      capacity: exam.capacity,
      registrationDeadline: exam.registrationDeadline,
      status: exam.status,
      approvalStatus: exam.approvalStatus,
      provinceId: exam.provinceId,
      province: exam.province ?? null,
      wardId: exam.wardId,
      ward: exam.ward ?? null,
      hostClubId: exam.hostClubId,
      hostClub: exam.hostClub
        ? { id: exam.hostClub.id, code: exam.hostClub.code, name: exam.hostClub.name }
        : null,
      examScope: exam.examScope,
      rankRange: exam.rankRange,
      examinerIds: parseExaminerIds(exam.examinerIds),
      createdBy: exam.createdBy,
      reviewedBy: exam.reviewedBy,
      reviewedName: exam.reviewedName,
      reviewedRole: exam.reviewedRole,
      reviewedAt: exam.reviewedAt,
      reviewReason: exam.reviewReason,
      completedAt: exam.completedAt,
      completedBy: exam.completedBy,
      resultsLocked: exam.resultsLocked,
      resultsLockedAt: exam.resultsLockedAt,
      resultsLockedBy: exam.resultsLockedBy,
      resultsUnlockedAt: exam.resultsUnlockedAt,
      resultsUnlockedBy: exam.resultsUnlockedBy,
      resultsUnlockReason: exam.resultsUnlockReason,
      version: exam.version,
      createdAt: exam.createdAt,
      updatedAt: exam.updatedAt,
    };
  }

  private serializeCandidate(
    candidate: CandidateWithDetails,
    examWardId: string | null,
  ): Record<string, unknown> {
    const isGuest =
      examWardId !== null &&
      candidate.sourceWardId !== null &&
      candidate.sourceWardId !== examWardId;
    return {
      id: candidate.id,
      examId: candidate.examId,
      studentId: candidate.studentId,
      studentCode: candidate.student.studentCode,
      studentName: candidate.student.fullName,
      currentRank: candidate.student.currentBeltRank,
      clubId: candidate.clubId,
      club: candidate.club,
      sourceWardId: candidate.sourceWardId,
      sourceWard: candidate.sourceWard,
      isGuest,
      targetRankId: candidate.targetRankId,
      targetRank: candidate.targetRank,
      fee: candidate.fee,
      invoiceId: candidate.invoiceId,
      invoice: candidate.invoice,
      feeSentAt: candidate.feeSentAt,
      approvalStatus: candidate.approvalStatus,
      approvedBy: candidate.approvedBy,
      approvedAt: candidate.approvedAt,
      rejectReason: candidate.rejectReason,
      createdBy: candidate.createdBy,
      createdAt: candidate.createdAt,
    };
  }

  private serializeRegistration(
    registration: ExamRegistrationWithExam,
    invoice: { id: string; invoiceNo: string; total: number; status: string },
  ): Record<string, unknown> {
    return {
      id: registration.id,
      examId: registration.examId,
      studentId: registration.studentId,
      status: registration.status,
      currentRankId: registration.currentRankId,
      targetRankId: registration.targetRankId,
      invoice: {
        id: invoice.id,
        invoiceNo: invoice.invoiceNo,
        total: invoice.total,
        status: invoice.status,
      },
    };
  }
}
