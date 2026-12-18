import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService } from '../auth/scope/scope.service';
import { formatUtcDate, parseIsoDateParts, YYYY_MM_PATTERN } from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import type {
  CreateEvaluationDto,
  ListEvaluationsQueryDto,
  UpdateEvaluationDto,
} from './dto/evaluations.dto';

const EVALUATION_INCLUDE = {
  student: { select: { id: true, studentCode: true, fullName: true } },
  author: {
    select: {
      id: true,
      email: true,
      person: { select: { fullName: true } },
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
} satisfies Prisma.StudentEvaluationInclude;

type EvaluationWithDetails = Prisma.StudentEvaluationGetPayload<{
  include: typeof EVALUATION_INCLUDE;
}>;

interface NormalizedPeriod {
  periodDate: Date;
  nextMonthDate: Date;
  periodYmd: string;
  nextMonthYmd: string;
  month: number;
  year: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function normalizeEvaluationPeriod(raw: string): NormalizedPeriod {
  const trimmed = raw.trim();
  let year: number;
  let month: number;

  if (YYYY_MM_PATTERN.test(trimmed)) {
    const [yearStr, monthStr] = trimmed.split('-') as [string, string];
    year = Number(yearStr);
    month = Number(monthStr);
  } else {
    const parts = parseIsoDateParts(trimmed);
    year = parts.year;
    month = parts.month;
  }

  if (year < 2000 || year > 2100) {
    throw new BadRequestException('Evaluation period year must be between 2000 and 2100');
  }

  const periodDate = new Date(Date.UTC(year, month - 1, 1));
  const nextMonthDate = new Date(Date.UTC(year, month, 1));
  return {
    periodDate,
    nextMonthDate,
    periodYmd: formatUtcDate(periodDate),
    nextMonthYmd: formatUtcDate(nextMonthDate),
    month,
    year,
  };
}

export function isEnrollmentCoveringMonth(
  enrollment: { enrolledAt: Date; leftAt: Date | null; cancelledAt: Date | null },
  monthStartYmd: string,
  nextMonthStartYmd: string,
): boolean {
  if (enrollment.cancelledAt !== null) {
    return false;
  }
  const joinedOn = formatUtcDate(enrollment.enrolledAt);
  if (joinedOn >= nextMonthStartYmd) {
    return false;
  }
  if (enrollment.leftAt === null) {
    return true;
  }
  const leftOn = formatUtcDate(enrollment.leftAt);
  if (leftOn <= joinedOn) {
    return false;
  }
  return leftOn > monthStartYmd;
}

/**
 * Student evaluations ("đánh giá võ sinh", UC-19.01..UC-19.11, API-060..064):
 * requires `classId`, normalizes `period` to `YYYY-MM-01`, validates >= 1 day of
 * non-cancelled enrollment in that month, supports `numeric(4,2)` ratings in
 * `0..10`, and restricts INSTRUCTOR to own classes.
 */
@Injectable()
export class EvaluationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ownership: StudentOwnershipService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListEvaluationsQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    if (query.studentId !== undefined) {
      await this.ownership.assertCanAccess(caller, query.studentId);
    }

    const scope = await this.scope.resolve(caller);
    const filters: Prisma.StudentEvaluationWhereInput[] = [];

    if (scope.level === 'PROVINCE') {
      if (scope.provinceId !== null) {
        filters.push({
          class: {
            OR: [{ clubId: null }, { club: { ward: { provinceId: scope.provinceId } } }],
          },
        });
      }
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({
        class: {
          club: {
            wardId: { in: scope.wardIds },
            ...(scope.provinceId !== null ? { ward: { provinceId: scope.provinceId } } : {}),
          },
        },
      });
    } else if (scope.level === 'CLUB') {
      if (scope.clubId === null) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({ class: { clubId: scope.clubId } });
    } else if (scope.level === 'ASSIGNED') {
      filters.push({ class: { instructorId: caller.id } });
    } else {
      if (scope.studentIds.length === 0) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }
      filters.push({ studentId: { in: scope.studentIds } });
    }

    if (query.studentId !== undefined) {
      filters.push({ studentId: query.studentId });
    }
    if (query.classId !== undefined) {
      filters.push({ classId: query.classId });
    }
    if (query.period !== undefined && query.period.trim() !== '') {
      const normalized = normalizeEvaluationPeriod(query.period);
      filters.push({ period: normalized.periodDate });
    }
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { comment: { contains: term, mode: 'insensitive' } },
          { student: { fullName: { contains: term, mode: 'insensitive' } } },
          { student: { studentCode: { contains: term, mode: 'insensitive' } } },
          { class: { name: { contains: term, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.StudentEvaluationWhereInput = filters.length > 0 ? { AND: filters } : {};
    const [total, items] = await this.prisma.$transaction([
      this.prisma.studentEvaluation.count({ where }),
      this.prisma.studentEvaluation.findMany({
        where,
        include: EVALUATION_INCLUDE,
        orderBy: [{ period: 'desc' }, { createdAt: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);

    return {
      items: items.map((item) => this.serialize(item)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getById(caller: AuthenticatedUser, id: string): Promise<Record<string, unknown>> {
    const evaluation = await this.loadAccessibleEvaluation(caller, id);
    return this.serialize(evaluation);
  }

  async create(
    caller: AuthenticatedUser,
    dto: CreateEvaluationDto,
  ): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      throw new ForbiddenException('Forbidden');
    }

    await this.assertCanWriteClass(caller, scope.level, dto.classId);

    const student = await this.prisma.studentProfile.findFirst({
      where: { id: dto.studentId, deletedAt: null },
      select: { id: true },
    });
    if (student === null) {
      throw new NotFoundException('Not found');
    }
    if (scope.level !== 'ASSIGNED') {
      await this.ownership.assertCanAccess(caller, dto.studentId);
    }

    const period = normalizeEvaluationPeriod(dto.period);
    await this.assertStudentEnrolledInMonth(dto.studentId, dto.classId, period);

    try {
      const evaluation = await this.prisma.studentEvaluation.create({
        data: {
          studentId: dto.studentId,
          authorUserId: caller.id,
          classId: dto.classId,
          period: period.periodDate,
          periodMonth: period.month,
          periodYear: period.year,
          rating: new Prisma.Decimal(dto.rating.toFixed(2)),
          comment: dto.comment ?? null,
          status: 'ACTIVE',
        },
        include: EVALUATION_INCLUDE,
      });

      this.audit.record({
        userId: caller.id,
        event: 'evaluation_recorded',
        success: true,
        detail: `evaluation:${evaluation.id} student:${dto.studentId} class:${dto.classId} period:${period.periodYmd} rating:${dto.rating}`,
      });
      return this.serialize(evaluation);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(
          'An evaluation already exists for this student, class, and period',
        );
      }
      throw error;
    }
  }

  async update(
    caller: AuthenticatedUser,
    id: string,
    dto: UpdateEvaluationDto,
  ): Promise<Record<string, unknown>> {
    if (
      dto.classId === undefined &&
      dto.period === undefined &&
      dto.rating === undefined &&
      dto.comment === undefined
    ) {
      throw new BadRequestException('Nothing to update');
    }

    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      throw new ForbiddenException('Forbidden');
    }

    const existing = await this.loadAccessibleEvaluation(caller, id);
    if (scope.level === 'ASSIGNED' && existing.authorUserId !== caller.id) {
      throw new NotFoundException('Not found');
    }
    const nextClassId = dto.classId ?? existing.classId;
    if (nextClassId === null) {
      throw new BadRequestException('classId is required');
    }

    await this.assertCanWriteClass(caller, scope.level, nextClassId);

    const rawPeriod =
      dto.period ??
      (existing.period !== null
        ? formatUtcDate(existing.period)
        : existing.periodYear !== null && existing.periodMonth !== null
          ? `${existing.periodYear}-${pad2(existing.periodMonth)}`
          : null);
    if (rawPeriod === null) {
      throw new BadRequestException('period is required');
    }
    const normalizedPeriod = normalizeEvaluationPeriod(rawPeriod);

    await this.assertStudentEnrolledInMonth(existing.studentId, nextClassId, normalizedPeriod);

    try {
      const updated = await this.prisma.studentEvaluation.update({
        where: { id },
        data: {
          classId: nextClassId,
          period: normalizedPeriod.periodDate,
          periodMonth: normalizedPeriod.month,
          periodYear: normalizedPeriod.year,
          ...(dto.rating !== undefined
            ? { rating: new Prisma.Decimal(dto.rating.toFixed(2)) }
            : {}),
          ...(dto.comment !== undefined ? { comment: dto.comment } : {}),
        },
        include: EVALUATION_INCLUDE,
      });

      this.audit.record({
        userId: caller.id,
        event: 'evaluation_updated',
        success: true,
        detail: `evaluation:${id} rating:${Number(updated.rating)}`,
      });
      return this.serialize(updated);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(
          'An evaluation already exists for this student, class, and period',
        );
      }
      throw error;
    }
  }

  async delete(caller: AuthenticatedUser, id: string): Promise<{ id: string; deleted: boolean }> {
    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      throw new ForbiddenException('Forbidden');
    }

    const evaluation = await this.loadAccessibleEvaluation(caller, id);
    if (scope.level === 'ASSIGNED' && evaluation.authorUserId !== caller.id) {
      throw new NotFoundException('Not found');
    }

    await this.prisma.studentEvaluation.delete({ where: { id } });
    this.audit.record({
      userId: caller.id,
      event: 'evaluation_deleted',
      success: true,
      detail: `evaluation:${id}`,
    });
    return { id, deleted: true };
  }

  private async loadAccessibleEvaluation(
    caller: AuthenticatedUser,
    id: string,
  ): Promise<EvaluationWithDetails> {
    const evaluation = await this.prisma.studentEvaluation.findUnique({
      where: { id },
      include: EVALUATION_INCLUDE,
    });
    if (evaluation === null) {
      throw new NotFoundException('Not found');
    }

    const scope = await this.scope.resolve(caller);
    if (scope.level === 'SELF') {
      if (!scope.studentIds.includes(evaluation.studentId)) {
        throw new NotFoundException('Not found');
      }
      return evaluation;
    }
    if (scope.level === 'ASSIGNED') {
      if (evaluation.class?.instructorId !== caller.id) {
        throw new NotFoundException('Not found');
      }
      return evaluation;
    }
    if (evaluation.classId !== null) {
      await this.scope.assertCanAccessClass(caller, evaluation.classId);
      return evaluation;
    }
    await this.ownership.assertCanAccess(caller, evaluation.studentId);
    return evaluation;
  }

  private async assertCanWriteClass(
    caller: AuthenticatedUser,
    scopeLevel: string,
    classId: string,
  ): Promise<void> {
    const cls = await this.prisma.class.findUnique({
      where: { id: classId },
      select: { id: true, instructorId: true },
    });
    if (cls === null) {
      throw new NotFoundException('Not found');
    }
    if (scopeLevel === 'ASSIGNED') {
      if (cls.instructorId !== caller.id) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    await this.scope.assertCanAccessClass(caller, classId);
  }

  private async assertStudentEnrolledInMonth(
    studentId: string,
    classId: string,
    period: NormalizedPeriod,
  ): Promise<void> {
    const enrollments = await this.prisma.enrollment.findMany({
      where: {
        studentId,
        classId,
        cancelledAt: null,
        enrolledAt: { lt: period.nextMonthDate },
        OR: [{ leftAt: null }, { leftAt: { gt: period.periodDate } }],
      },
      select: { enrolledAt: true, leftAt: true, cancelledAt: true },
    });
    const covered = enrollments.some((e) =>
      isEnrollmentCoveringMonth(e, period.periodYmd, period.nextMonthYmd),
    );
    if (!covered) {
      throw new ConflictException(
        'Student must have a non-cancelled enrollment in this class for at least 1 day in the evaluation month',
      );
    }
  }

  private serialize(evaluation: EvaluationWithDetails): Record<string, unknown> {
    const periodYmd =
      evaluation.period !== null
        ? formatUtcDate(evaluation.period)
        : evaluation.periodYear !== null && evaluation.periodMonth !== null
          ? `${evaluation.periodYear}-${pad2(evaluation.periodMonth)}-01`
          : null;
    return {
      id: evaluation.id,
      studentId: evaluation.studentId,
      studentCode: evaluation.student.studentCode ?? null,
      studentName: evaluation.student.fullName,
      classId: evaluation.classId,
      className: evaluation.class?.name ?? null,
      evaluatorId: evaluation.authorUserId,
      authorUserId: evaluation.authorUserId,
      evaluatorName: evaluation.author.person?.fullName ?? null,
      period: periodYmd,
      periodMonth: evaluation.periodMonth,
      periodYear: evaluation.periodYear,
      rating: Number(evaluation.rating),
      comment: evaluation.comment,
      status: evaluation.status,
      createdAt: evaluation.createdAt,
      updatedAt: evaluation.updatedAt,
    };
  }
}
