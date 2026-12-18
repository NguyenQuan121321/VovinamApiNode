import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ExamResultState, Prisma, ProposalStatus, ReviewState } from '@prisma/client';
import {
  buildEnrollmentOnDateWhere,
  resolveActorDisplayName,
} from '../attendance/attendance.helpers';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService, type CallerScope } from '../auth/scope/scope.service';
import { formatUtcDate } from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import type {
  ApproveExamResultDto,
  CreateExamResultDto,
  ImportExamResultsDto,
  ListExamResultsQueryDto,
  RejectExamResultDto,
  UpdateExamResultDto,
} from './dto/exam-results.dto';
import {
  assertCanManageExam,
  assertFiniteNonNegativeScore,
  buildExamReadScopeWhere,
  computeTotalScore,
  parseExamResultsCsv,
} from './exams.helpers';

const RESULT_INCLUDE = {
  exam: {
    select: {
      id: true,
      code: true,
      title: true,
      examDate: true,
      targetRankId: true,
      targetRank: { select: { id: true, code: true, name: true, orderIndex: true } },
      provinceId: true,
      wardId: true,
      hostClubId: true,
      approvalStatus: true,
      completedAt: true,
      resultsLocked: true,
    },
  },
  student: {
    select: {
      id: true,
      studentCode: true,
      fullName: true,
      clubId: true,
      currentBeltRankId: true,
    },
  },
  class: {
    select: {
      id: true,
      name: true,
      instructorId: true,
      clubId: true,
      club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
    },
  },
  proposal: { select: { id: true, status: true, proposedRankId: true } },
  beltHistory: { select: { id: true, rankId: true, awardedOn: true } },
} satisfies Prisma.ExamResultInclude;

type ResultWithDetails = Prisma.ExamResultGetPayload<{ include: typeof RESULT_INCLUDE }>;

const CSV_TEMPLATE =
  '\uFEFFstudentCode,quyenScore,theoryFitnessScore,basicScore,sparringScore,note\r\n';

/**
 * Exam results (UC-23.01..UC-23.15):
 * - 4-score entry (`quyenScore`, `theoryFitnessScore`, `basicScore`, `sparringScore`) + computed `totalScore`
 * - Enforces exam completion + unlocked state, enrollment on `examDate`, optional approved `proposalId`
 * - ADMIN two-step decision (`PASS`/`FAIL` or final `REJECTED`) with `expectedVersion` optimistic locking
 * - Stale-PASS guard prevents downgrading `students.currentBeltRankId` while still recording `belt_history`
 * - CSV template download + bulk import with per-row error reporting.
 */
@Injectable()
export class ExamResultsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ownership: StudentOwnershipService,
    private readonly scope: ScopeService,
  ) {}

  getTemplateCsv(): string {
    return CSV_TEMPLATE;
  }

  async list(
    caller: AuthenticatedUser,
    query: ListExamResultsQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    if (query.studentId !== undefined) {
      await this.ownership.assertCanAccess(caller, query.studentId);
    }

    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const callerScope = await this.scope.resolve(caller);
    const scopeWhere = this.buildScopeWhere(caller.id, callerScope);
    if (scopeWhere === null) {
      return { items: [], total: 0, page, limit };
    }

    const filters: Prisma.ExamResultWhereInput[] = [scopeWhere];
    if (query.examId !== undefined) filters.push({ examId: query.examId });
    if (query.studentId !== undefined) filters.push({ studentId: query.studentId });
    if (query.classId !== undefined) filters.push({ classId: query.classId });
    if (query.status !== undefined) filters.push({ status: query.status });
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { note: { contains: term, mode: 'insensitive' } },
          { student: { fullName: { contains: term, mode: 'insensitive' } } },
          { student: { studentCode: { contains: term, mode: 'insensitive' } } },
          { class: { name: { contains: term, mode: 'insensitive' } } },
          { exam: { title: { contains: term, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.ExamResultWhereInput = { AND: filters };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.examResult.count({ where }),
      this.prisma.examResult.findMany({
        where,
        include: RESULT_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return { items: items.map((r) => this.serialize(r)), total, page, limit };
  }

  async getById(caller: AuthenticatedUser, id: string): Promise<Record<string, unknown>> {
    const result = await this.loadAccessibleResult(caller, id);
    return this.serialize(result);
  }

  async create(
    caller: AuthenticatedUser,
    dto: CreateExamResultDto,
  ): Promise<Record<string, unknown>> {
    const quyenScore = assertFiniteNonNegativeScore(dto.quyenScore, 'quyenScore');
    const theoryFitnessScore = assertFiniteNonNegativeScore(
      dto.theoryFitnessScore,
      'theoryFitnessScore',
    );
    const basicScore = assertFiniteNonNegativeScore(dto.basicScore, 'basicScore');
    const sparringScore = assertFiniteNonNegativeScore(dto.sparringScore, 'sparringScore');
    const totalScore = computeTotalScore(quyenScore, theoryFitnessScore, basicScore, sparringScore);

    await this.scope.assertCanAccessClass(caller, dto.classId);
    await this.ownership.assertCanAccess(caller, dto.studentId);

    const { exam } = await this.loadEditableExamForCaller(caller, dto.examId);
    const examDateYmd = formatUtcDate(exam.examDate);

    const candidate = await this.prisma.examCandidate.findUnique({
      where: { examId_studentId: { examId: dto.examId, studentId: dto.studentId } },
      select: { id: true, approvalStatus: true, targetRankId: true },
    });
    if (candidate === null || candidate.approvalStatus !== ReviewState.APPROVED) {
      throw new ConflictException('Student is not an approved candidate for this exam');
    }

    const effectiveRankId = candidate.targetRankId ?? exam.targetRankId;
    await this.validateEnrollmentAndProposal(this.prisma, {
      studentId: dto.studentId,
      classId: dto.classId,
      examDateYmd,
      proposalId: dto.proposalId,
      targetRankId: effectiveRankId,
    });

    const existing = await this.prisma.examResult.findUnique({
      where: { examId_studentId: { examId: dto.examId, studentId: dto.studentId } },
      select: { id: true, status: true },
    });
    if (existing !== null) {
      throw new ConflictException(
        existing.status === ExamResultState.REJECTED
          ? 'Rejected exam result is final and cannot be re-entered'
          : 'Exam result already exists for this student and exam',
      );
    }

    try {
      const created = await this.prisma.examResult.create({
        data: {
          examId: dto.examId,
          studentId: dto.studentId,
          classId: dto.classId,
          proposalId: dto.proposalId ?? null,
          quyenScore,
          theoryFitnessScore,
          basicScore,
          sparringScore,
          totalScore,
          note: dto.note?.trim() || null,
          enteredBy: caller.id,
          status: ExamResultState.PENDING,
          version: 1,
        },
        include: RESULT_INCLUDE,
      });
      this.audit.record({
        userId: caller.id,
        event: 'exam_result_created',
        success: true,
        detail: `exam_result:${created.id} exam:${dto.examId} student:${dto.studentId}`,
      });
      return this.serialize(created);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Exam result already exists for this student and exam');
      }
      throw error;
    }
  }

  async update(
    caller: AuthenticatedUser,
    id: string,
    dto: UpdateExamResultDto,
  ): Promise<Record<string, unknown>> {
    const existing = await this.loadAccessibleResult(caller, id);
    if (existing.status !== ExamResultState.PENDING) {
      throw new ConflictException('Only PENDING exam results can be updated');
    }
    if (
      existing.exam.approvalStatus !== ReviewState.APPROVED ||
      existing.exam.completedAt === null
    ) {
      throw new ConflictException('Belt exam must be approved and completed');
    }
    if (existing.exam.resultsLocked) {
      throw new ConflictException('Exam results are locked');
    }

    const nextClassId = dto.classId ?? existing.classId;
    if (dto.classId !== undefined) {
      await this.scope.assertCanAccessClass(caller, dto.classId);
    }
    const nextProposalId = dto.proposalId !== undefined ? dto.proposalId : existing.proposalId;

    const candidate = await this.prisma.examCandidate.findUnique({
      where: { examId_studentId: { examId: existing.examId, studentId: existing.studentId } },
      select: { targetRankId: true },
    });
    const effectiveRankId = candidate?.targetRankId ?? existing.exam.targetRankId;

    if (dto.classId !== undefined || dto.proposalId !== undefined) {
      await this.validateEnrollmentAndProposal(this.prisma, {
        studentId: existing.studentId,
        classId: nextClassId,
        examDateYmd: formatUtcDate(existing.exam.examDate),
        proposalId: nextProposalId ?? undefined,
        targetRankId: effectiveRankId,
      });
    }

    const quyenScore =
      dto.quyenScore !== undefined
        ? assertFiniteNonNegativeScore(dto.quyenScore, 'quyenScore')
        : Number(existing.quyenScore);
    const theoryFitnessScore =
      dto.theoryFitnessScore !== undefined
        ? assertFiniteNonNegativeScore(dto.theoryFitnessScore, 'theoryFitnessScore')
        : Number(existing.theoryFitnessScore);
    const basicScore =
      dto.basicScore !== undefined
        ? assertFiniteNonNegativeScore(dto.basicScore, 'basicScore')
        : Number(existing.basicScore);
    const sparringScore =
      dto.sparringScore !== undefined
        ? assertFiniteNonNegativeScore(dto.sparringScore, 'sparringScore')
        : Number(existing.sparringScore);
    const totalScore = computeTotalScore(quyenScore, theoryFitnessScore, basicScore, sparringScore);

    let updated: ResultWithDetails;
    try {
      updated = await this.prisma.$transaction(async (tx) => {
        if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM "exam_results" WHERE id = ${id}::uuid FOR UPDATE`;
        }
        return tx.examResult.update({
          where: { id, status: ExamResultState.PENDING },
          data: {
            classId: nextClassId,
            proposalId: nextProposalId,
            quyenScore,
            theoryFitnessScore,
            basicScore,
            sparringScore,
            totalScore,
            ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
            version: { increment: 1 },
          },
          include: RESULT_INCLUDE,
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException('Only PENDING exam results can be updated');
      }
      throw error;
    }

    this.audit.record({
      userId: caller.id,
      event: 'exam_result_updated',
      success: true,
      detail: `exam_result:${id}`,
    });
    return this.serialize(updated);
  }

  async remove(caller: AuthenticatedUser, id: string): Promise<{ id: string; deleted: true }> {
    const existing = await this.loadAccessibleResult(caller, id);
    if (existing.status !== ExamResultState.PENDING) {
      throw new ConflictException('Only PENDING exam results can be deleted');
    }
    if (existing.exam.resultsLocked) {
      throw new ConflictException('Exam results are locked');
    }
    if (existing.beltHistory !== null) {
      throw new ConflictException('Cannot delete an exam result linked to belt history');
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM "exam_results" WHERE id = ${id}::uuid FOR UPDATE`;
        }
        await tx.examResult.delete({ where: { id, status: ExamResultState.PENDING } });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException('Only PENDING exam results can be deleted');
      }
      throw error;
    }
    this.audit.record({
      userId: caller.id,
      event: 'exam_result_deleted',
      success: true,
      detail: `exam_result:${id}`,
    });
    return { id, deleted: true };
  }

  async approve(
    caller: AuthenticatedUser,
    id: string,
    dto: ApproveExamResultDto,
  ): Promise<Record<string, unknown>> {
    const reason = dto.reason?.trim() ?? null;
    if (dto.outcome === 'FAIL' && (reason === null || reason === '')) {
      throw new BadRequestException('Reason is required when outcome is FAIL');
    }

    await this.loadAccessibleResult(caller, id);

    const updated = await this.prisma.$transaction(async (tx) => {
      if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM "exam_results" WHERE id = ${id}::uuid FOR UPDATE`;
      }
      const existing = await tx.examResult.findUnique({
        where: { id },
        include: RESULT_INCLUDE,
      });
      if (existing === null) {
        throw new NotFoundException('Not found');
      }
      await tx.$queryRaw`SELECT id FROM "student_profiles" WHERE id = ${existing.studentId}::uuid FOR UPDATE`;

      if (
        existing.exam.approvalStatus !== ReviewState.APPROVED ||
        existing.exam.completedAt === null
      ) {
        throw new ConflictException(
          'Belt exam must be approved and completed before reviewing results',
        );
      }
      if (existing.exam.resultsLocked) {
        throw new ConflictException('Exam results are locked');
      }
      if (existing.status !== ExamResultState.PENDING) {
        throw new ConflictException('Only PENDING exam results can be decided');
      }
      if (existing.version !== dto.expectedVersion) {
        throw new ConflictException('Exam result has been modified; reload and try again');
      }

      const reviewerName = await resolveActorDisplayName(tx, caller.id);
      const nextStatus = dto.outcome === 'PASS' ? ExamResultState.PASS : ExamResultState.FAIL;

      const result = await tx.examResult.updateMany({
        where: { id, status: ExamResultState.PENDING, version: dto.expectedVersion },
        data: {
          status: nextStatus,
          reviewedBy: caller.id,
          reviewedName: reviewerName,
          reviewedRole: caller.role,
          reviewedAt: new Date(),
          reviewReason: reason === '' ? null : reason,
          version: { increment: 1 },
        },
      });
      if (result.count !== 1) {
        throw new ConflictException('Exam result has been modified; reload and try again');
      }

      if (nextStatus === ExamResultState.PASS) {
        const candidate = await tx.examCandidate.findUnique({
          where: { examId_studentId: { examId: existing.examId, studentId: existing.studentId } },
          select: { targetRankId: true },
        });
        const awardedRankId = candidate?.targetRankId ?? existing.exam.targetRankId;

        await tx.beltHistory.create({
          data: {
            studentId: existing.studentId,
            rankId: awardedRankId,
            examResultId: existing.id,
            awardedOn: existing.exam.examDate,
            awardedBy: caller.id,
            note: (reason === '' ? null : reason) ?? existing.note ?? null,
          },
        });

        const student = await tx.studentProfile.findUniqueOrThrow({
          where: { id: existing.studentId },
          include: { currentBeltRank: { select: { orderIndex: true } } },
        });
        const targetRank = await tx.beltRank.findUniqueOrThrow({
          where: { id: awardedRankId },
          select: { id: true, orderIndex: true },
        });
        const newerHistory = await tx.beltHistory.findFirst({
          where: {
            studentId: existing.studentId,
            awardedOn: { gt: existing.exam.examDate },
          },
          select: { id: true },
        });

        const currentOrder = student.currentBeltRank?.orderIndex ?? 0;
        if (targetRank.orderIndex > currentOrder && newerHistory === null) {
          await tx.studentProfile.update({
            where: { id: existing.studentId },
            data: { currentBeltRankId: awardedRankId },
          });
        }
      }

      return tx.examResult.findUniqueOrThrow({ where: { id }, include: RESULT_INCLUDE });
    });

    this.audit.record({
      userId: caller.id,
      event: 'exam_result_approved',
      success: true,
      detail: `exam_result:${id} outcome:${dto.outcome}`,
    });
    return this.serialize(updated);
  }

  async reject(
    caller: AuthenticatedUser,
    id: string,
    dto: RejectExamResultDto,
  ): Promise<Record<string, unknown>> {
    const reason = dto.reason.trim();
    if (reason === '') {
      throw new BadRequestException('Reason is required when rejecting an exam result');
    }

    await this.loadAccessibleResult(caller, id);

    const updated = await this.prisma.$transaction(async (tx) => {
      if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM "exam_results" WHERE id = ${id}::uuid FOR UPDATE`;
      }
      const existing = await tx.examResult.findUnique({
        where: { id },
        include: RESULT_INCLUDE,
      });
      if (existing === null) {
        throw new NotFoundException('Not found');
      }
      if (existing.exam.resultsLocked) {
        throw new ConflictException('Exam results are locked');
      }
      if (existing.status !== ExamResultState.PENDING) {
        throw new ConflictException('Only PENDING exam results can be rejected');
      }
      if (existing.version !== dto.expectedVersion) {
        throw new ConflictException('Exam result has been modified; reload and try again');
      }

      const reviewerName = await resolveActorDisplayName(tx, caller.id);
      const countResult = await tx.examResult.updateMany({
        where: { id, status: ExamResultState.PENDING, version: dto.expectedVersion },
        data: {
          status: ExamResultState.REJECTED,
          reviewedBy: caller.id,
          reviewedName: reviewerName,
          reviewedRole: caller.role,
          reviewedAt: new Date(),
          reviewReason: reason,
          version: { increment: 1 },
        },
      });
      if (countResult.count !== 1) {
        throw new ConflictException('Exam result has been modified; reload and try again');
      }
      return tx.examResult.findUniqueOrThrow({ where: { id }, include: RESULT_INCLUDE });
    });

    this.audit.record({
      userId: caller.id,
      event: 'exam_result_rejected',
      success: true,
      detail: `exam_result:${id}`,
    });
    return this.serialize(updated);
  }

  async importResults(
    caller: AuthenticatedUser,
    dto: ImportExamResultsDto,
  ): Promise<Record<string, unknown>> {
    if (
      (dto.rows === undefined && dto.csv === undefined) ||
      (dto.rows !== undefined && dto.csv !== undefined)
    ) {
      throw new BadRequestException('Provide either rows or csv');
    }

    const parsedRows =
      dto.csv !== undefined
        ? parseExamResultsCsv(dto.csv)
        : (dto.rows ?? []).map((row, idx) => ({
            rowNumber: idx + 1,
            studentCode: row.studentCode,
            quyenScore: row.quyenScore,
            theoryFitnessScore: row.theoryFitnessScore,
            basicScore: row.basicScore,
            sparringScore: row.sparringScore,
            note: row.note,
            classId: row.classId,
            proposalId: row.proposalId,
          }));

    if (parsedRows.length === 0 || parsedRows.length > 500) {
      throw new BadRequestException('Import payload must contain between 1 and 500 rows');
    }

    const { exam, callerScope } = await this.loadEditableExamForCaller(caller, dto.examId);
    let canManage = false;
    try {
      assertCanManageExam(callerScope, exam);
      canManage = true;
    } catch {
      canManage = false;
    }
    const examDateYmd = formatUtcDate(exam.examDate);
    const createdIds: string[] = [];
    const errors: Array<{ rowNumber: number; studentCode: string; message: string }> = [];

    for (const row of parsedRows) {
      const code = row.studentCode.trim();
      if (code === '') {
        errors.push({
          rowNumber: row.rowNumber,
          studentCode: code,
          message: 'studentCode is required',
        });
        continue;
      }

      try {
        const quyenScore = assertFiniteNonNegativeScore(row.quyenScore, 'quyenScore');
        const theoryFitnessScore = assertFiniteNonNegativeScore(
          row.theoryFitnessScore,
          'theoryFitnessScore',
        );
        const basicScore = assertFiniteNonNegativeScore(row.basicScore, 'basicScore');
        const sparringScore = assertFiniteNonNegativeScore(row.sparringScore, 'sparringScore');
        const totalScore = computeTotalScore(
          quyenScore,
          theoryFitnessScore,
          basicScore,
          sparringScore,
        );

        const student = await this.prisma.studentProfile.findFirst({
          where: { studentCode: code, deletedAt: null },
          select: { id: true, status: true, provinceId: true },
        });
        if (student === null) {
          errors.push({
            rowNumber: row.rowNumber,
            studentCode: code,
            message: 'Student not found',
          });
          continue;
        }
        // Scope-first anti-oracle check: out-of-scope students produce the exact same
        // "Student not found" response as nonexistent studentCodes.
        if (canManage) {
          if (
            callerScope.provinceId !== null &&
            student.provinceId !== null &&
            student.provinceId !== callerScope.provinceId
          ) {
            errors.push({
              rowNumber: row.rowNumber,
              studentCode: code,
              message: 'Student not found',
            });
            continue;
          }
        } else {
          try {
            await this.ownership.assertCanAccess(caller, student.id);
          } catch {
            errors.push({
              rowNumber: row.rowNumber,
              studentCode: code,
              message: 'Student not found',
            });
            continue;
          }
        }

        if (student.status !== 'ACTIVE') {
          errors.push({
            rowNumber: row.rowNumber,
            studentCode: code,
            message: 'Student profile is not active',
          });
          continue;
        }

        const candidate = await this.prisma.examCandidate.findUnique({
          where: { examId_studentId: { examId: dto.examId, studentId: student.id } },
          select: { approvalStatus: true, targetRankId: true },
        });
        if (candidate === null || candidate.approvalStatus !== ReviewState.APPROVED) {
          errors.push({
            rowNumber: row.rowNumber,
            studentCode: code,
            message: 'Student is not an approved candidate for this exam',
          });
          continue;
        }

        const existingResult = await this.prisma.examResult.findUnique({
          where: { examId_studentId: { examId: dto.examId, studentId: student.id } },
          select: { id: true, status: true },
        });
        if (existingResult !== null) {
          errors.push({
            rowNumber: row.rowNumber,
            studentCode: code,
            message:
              existingResult.status === ExamResultState.REJECTED
                ? 'Rejected exam result cannot be re-entered'
                : 'Exam result already exists for this student and exam',
          });
          continue;
        }

        let classId = row.classId;
        if (classId !== undefined) {
          if (!canManage) {
            await this.scope.assertCanAccessClass(caller, classId);
          } else {
            const clsRepo = (
              this.prisma as unknown as {
                class?: {
                  findUnique?: (args: {
                    where: { id: string };
                    select: { club: { select: { ward: { select: { provinceId: boolean } } } } };
                  }) => Promise<{ club: { ward: { provinceId: string } } | null } | null>;
                };
              }
            ).class;
            if (typeof clsRepo?.findUnique === 'function') {
              const clsRow = await clsRepo.findUnique({
                where: { id: classId },
                select: { club: { select: { ward: { select: { provinceId: true } } } } },
              });
              const clsProv = clsRow?.club?.ward?.provinceId ?? null;
              if (
                clsRow === null ||
                (callerScope.provinceId !== null &&
                  clsProv !== null &&
                  clsProv !== callerScope.provinceId)
              ) {
                errors.push({
                  rowNumber: row.rowNumber,
                  studentCode: code,
                  message: 'Class not found',
                });
                continue;
              }
            }
          }
        } else {
          const enrollments = await this.prisma.enrollment.findMany({
            where: {
              studentId: student.id,
              cancelledAt: null,
              enrolledAt: {
                lt: new Date(new Date(`${examDateYmd}T00:00:00.000Z`).getTime() + 86_400_000),
              },
              OR: [
                { leftAt: null },
                {
                  leftAt: {
                    gte: new Date(new Date(`${examDateYmd}T00:00:00.000Z`).getTime() + 86_400_000),
                  },
                },
              ],
            },
            select: { classId: true },
            distinct: ['classId'],
          });
          if (enrollments.length === 0) {
            errors.push({
              rowNumber: row.rowNumber,
              studentCode: code,
              message: 'Student was not enrolled in any class on the exam date',
            });
            continue;
          }
          if (enrollments.length > 1) {
            errors.push({
              rowNumber: row.rowNumber,
              studentCode: code,
              message: 'Multiple active enrollments on exam date; specify classId',
            });
            continue;
          }
          classId = (enrollments[0] as { classId: string }).classId;
        }

        const effectiveRankId = candidate.targetRankId ?? exam.targetRankId;
        await this.validateEnrollmentAndProposal(this.prisma, {
          studentId: student.id,
          classId,
          examDateYmd,
          proposalId: row.proposalId,
          targetRankId: effectiveRankId,
        });

        const created = await this.prisma.examResult.create({
          data: {
            examId: dto.examId,
            studentId: student.id,
            classId,
            proposalId: row.proposalId ?? null,
            quyenScore,
            theoryFitnessScore,
            basicScore,
            sparringScore,
            totalScore,
            note: row.note?.trim() || null,
            enteredBy: caller.id,
            status: ExamResultState.PENDING,
            version: 1,
          },
          select: { id: true },
        });
        createdIds.push(created.id);
      } catch (error) {
        const message =
          error instanceof HttpException ? error.message : 'Failed to import exam result row';
        errors.push({ rowNumber: row.rowNumber, studentCode: code, message });
      }
    }

    this.audit.record({
      userId: caller.id,
      event: 'exam_results_imported',
      success: true,
      detail: `belt_exam:${dto.examId} created:${createdIds.length} failed:${errors.length}`,
    });

    return {
      examId: dto.examId,
      totalRows: parsedRows.length,
      createdCount: createdIds.length,
      failedCount: errors.length,
      createdIds,
      errors,
    };
  }

  private async loadEditableExamForCaller(caller: AuthenticatedUser, examId: string) {
    const callerScope = await this.scope.resolve(caller);
    const scopeWhere = buildExamReadScopeWhere(callerScope);
    if (scopeWhere === null) {
      throw new NotFoundException('Not found');
    }
    const exam = await this.prisma.beltExam.findFirst({
      where: { AND: [{ id: examId }, scopeWhere] },
      select: {
        id: true,
        examDate: true,
        targetRankId: true,
        provinceId: true,
        wardId: true,
        hostClubId: true,
        hostClub: { select: { wardId: true, ward: { select: { provinceId: true } } } },
        approvalStatus: true,
        status: true,
        completedAt: true,
        resultsLocked: true,
      },
    });
    if (exam === null) {
      throw new NotFoundException('Not found');
    }
    if (exam.approvalStatus !== ReviewState.APPROVED || exam.status === 'CANCELLED') {
      throw new ConflictException('Belt exam must be APPROVED before recording results');
    }
    if (exam.completedAt === null) {
      throw new ConflictException('Belt exam must be completed before recording results');
    }
    if (exam.resultsLocked) {
      throw new ConflictException('Exam results are locked');
    }
    return { exam, callerScope };
  }

  private async validateEnrollmentAndProposal(
    db: Pick<PrismaService, 'enrollment' | 'promotionProposal'>,
    args: {
      studentId: string;
      classId: string;
      examDateYmd: string;
      proposalId?: string;
      targetRankId: number;
    },
  ): Promise<void> {
    const enrollment = await db.enrollment.findFirst({
      where: {
        studentId: args.studentId,
        ...buildEnrollmentOnDateWhere(args.classId, args.examDateYmd),
      },
      select: { id: true },
    });
    if (enrollment === null) {
      throw new ConflictException('Student was not enrolled in this class on the exam date');
    }

    if (args.proposalId !== undefined) {
      const proposal = await db.promotionProposal.findUnique({
        where: { id: args.proposalId },
        select: {
          id: true,
          studentId: true,
          classId: true,
          proposedRankId: true,
          status: true,
        },
      });
      if (proposal === null) {
        throw new NotFoundException('Not found');
      }
      if (
        proposal.status !== ProposalStatus.APPROVED ||
        proposal.studentId !== args.studentId ||
        proposal.classId !== args.classId ||
        proposal.proposedRankId !== args.targetRankId
      ) {
        throw new ConflictException(
          'Promotion proposal must be APPROVED for the same student, class, and rank',
        );
      }
    }
  }

  private async loadAccessibleResult(
    caller: AuthenticatedUser,
    id: string,
  ): Promise<ResultWithDetails> {
    const callerScope = await this.scope.resolve(caller);
    const scopeWhere = this.buildScopeWhere(caller.id, callerScope);
    if (scopeWhere === null) {
      throw new NotFoundException('Not found');
    }
    const result = await this.prisma.examResult.findFirst({
      where: { AND: [{ id }, scopeWhere] },
      include: RESULT_INCLUDE,
    });
    if (result === null) {
      throw new NotFoundException('Not found');
    }
    return result;
  }

  private buildScopeWhere(
    callerId: string,
    scope: CallerScope,
  ): Prisma.ExamResultWhereInput | null {
    if (scope.level === 'PROVINCE') {
      if (scope.provinceId === null) {
        return {};
      }
      return {
        OR: [{ exam: { provinceId: scope.provinceId } }, { exam: { provinceId: null } }],
      };
    }
    if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        return null;
      }
      return {
        ...(scope.provinceId !== null
          ? { OR: [{ exam: { provinceId: scope.provinceId } }, { exam: { provinceId: null } }] }
          : {}),
        AND: [
          {
            OR: [
              { exam: { wardId: { in: scope.wardIds } } },
              { exam: { hostClub: { wardId: { in: scope.wardIds } } } },
              { class: { club: { wardId: { in: scope.wardIds } } } },
              { student: { club: { wardId: { in: scope.wardIds } } } },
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
        OR: [{ class: { clubId: scope.clubId } }, { student: { clubId: scope.clubId } }],
      };
    }
    if (scope.level === 'ASSIGNED') {
      return {
        OR: [
          { class: { instructorId: callerId } },
          {
            student: {
              enrollments: {
                some: { leftAt: null, cancelledAt: null, class: { instructorId: callerId } },
              },
            },
          },
        ],
      };
    }
    if (scope.studentIds.length === 0) {
      return null;
    }
    return { studentId: { in: scope.studentIds } };
  }

  private serialize(result: ResultWithDetails): Record<string, unknown> {
    return {
      id: result.id,
      examId: result.examId,
      examCode: result.exam.code,
      examTitle: result.exam.title,
      examDate: result.exam.examDate,
      targetRank: result.exam.targetRank,
      studentId: result.studentId,
      studentCode: result.student.studentCode,
      studentName: result.student.fullName,
      classId: result.classId,
      className: result.class.name,
      proposalId: result.proposalId,
      quyenScore: Number(result.quyenScore),
      theoryFitnessScore: Number(result.theoryFitnessScore),
      basicScore: Number(result.basicScore),
      sparringScore: Number(result.sparringScore),
      totalScore: result.totalScore !== null ? Number(result.totalScore) : null,
      note: result.note,
      enteredBy: result.enteredBy,
      status: result.status,
      reviewedBy: result.reviewedBy,
      reviewedName: result.reviewedName,
      reviewedRole: result.reviewedRole,
      reviewedAt: result.reviewedAt,
      reviewReason: result.reviewReason,
      beltHistoryId: result.beltHistory?.id ?? null,
      version: result.version,
      createdAt: result.createdAt,
    };
  }
}
