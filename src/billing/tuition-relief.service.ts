import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ReviewState } from '@prisma/client';
import { resolveActorDisplayName } from '../attendance/attendance.helpers';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService, SYSTEM_ROLE_SCOPE, type CallerScope } from '../auth/scope/scope.service';
import { formatUtcDate } from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import {
  buildStaffClassScopeWhere,
  computeAuthorityLevel,
  isEnrollmentCoveringMonth,
  normalizeBillingPeriod,
  type NormalizedBillingPeriod,
} from './billing.helpers';
import type {
  ApproveTuitionReliefDto,
  CreateTuitionReliefDto,
  ListTuitionReliefsQueryDto,
  RejectTuitionReliefDto,
} from './dto/tuition-relief.dto';

const RELIEF_INCLUDE = {
  student: { select: { id: true, studentCode: true, fullName: true } },
  class: {
    select: {
      id: true,
      name: true,
      instructorId: true,
      clubId: true,
      club: {
        select: {
          id: true,
          name: true,
          wardId: true,
          ward: { select: { provinceId: true } },
        },
      },
    },
  },
  submittedByUser: {
    select: {
      id: true,
      email: true,
      role: true,
      scopeLevel: true,
      provinceId: true,
      roleRef: { select: { code: true } },
      person: { select: { fullName: true } },
    },
  },
} satisfies Prisma.TuitionReliefInclude;

type ReliefWithDetails = Prisma.TuitionReliefGetPayload<{ include: typeof RELIEF_INCLUDE }>;

/**
 * Tuition relief proposals (UC-30.01..UC-30.11, API-113..117):
 * - Normalizes `period` to month-start (`YYYY-MM-01`) and verifies the student
 *   has a non-cancelled enrollment covering at least 1 day of `period`.
 * - Enforces `EXEMPTION -> percent = 100` and `REDUCTION -> 0 < percent < 100`.
 * - Enforces at most 1 `PENDING` or `APPROVED` relief per `(student, class, period)`.
 * - Enforces no self-approval/rejection, hierarchical scope authority, and
 *   `expectedVersion` optimistic locking (`409` on conflict).
 */
@Injectable()
export class TuitionReliefService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
    private readonly ownership: StudentOwnershipService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListTuitionReliefsQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    if (query.studentId !== undefined) {
      await this.ownership.assertCanAccess(caller, query.studentId);
    }
    const callerScope = await this.scope.resolve(caller);
    if (query.classId !== undefined && callerScope.level !== 'SELF') {
      await this.scope.assertCanAccessClass(caller, query.classId);
    }

    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const scopeWhere = this.buildScopeWhere(caller.id, callerScope);
    if (scopeWhere === null) {
      return { items: [], total: 0, page, limit };
    }

    const filters: Prisma.TuitionReliefWhereInput[] = [scopeWhere];
    if (query.classId !== undefined) {
      filters.push({ classId: query.classId });
    }
    if (query.studentId !== undefined) {
      filters.push({ studentId: query.studentId });
    }
    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    const rawPeriod = query.period ?? query.month;
    if (rawPeriod !== undefined && rawPeriod.trim() !== '') {
      const normalized = normalizeBillingPeriod(rawPeriod);
      filters.push({ period: normalized.periodDate });
    }
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { reason: { contains: term, mode: 'insensitive' } },
          { student: { fullName: { contains: term, mode: 'insensitive' } } },
          { student: { studentCode: { contains: term, mode: 'insensitive' } } },
          { class: { name: { contains: term, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.TuitionReliefWhereInput = { AND: filters };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.tuitionRelief.count({ where }),
      this.prisma.tuitionRelief.findMany({
        where,
        include: RELIEF_INCLUDE,
        orderBy: [{ period: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      items: items.map((item) => this.serialize(item)),
      total,
      page,
      limit,
    };
  }

  async getById(caller: AuthenticatedUser, id: string): Promise<Record<string, unknown>> {
    const relief = await this.loadAccessibleRelief(caller, id);
    return this.serialize(relief);
  }

  async create(
    caller: AuthenticatedUser,
    dto: CreateTuitionReliefDto,
  ): Promise<Record<string, unknown>> {
    const callerScope = await this.scope.resolve(caller);
    if (callerScope.level === 'SELF') {
      throw new ForbiddenException('Forbidden');
    }

    const reason = dto.reason.trim();
    if (reason === '') {
      throw new BadRequestException('Reason is required');
    }

    if (dto.reliefType === 'EXEMPTION' && dto.percent !== 100) {
      throw new BadRequestException('EXEMPTION relief requires percent = 100');
    }
    if (dto.reliefType === 'REDUCTION' && (dto.percent <= 0 || dto.percent >= 100)) {
      throw new BadRequestException('REDUCTION relief requires 0 < percent < 100');
    }

    await this.scope.assertCanAccessClass(caller, dto.classId);
    if (callerScope.level === 'ASSIGNED') {
      const cls = await this.prisma.class.findUnique({
        where: { id: dto.classId },
        select: { instructorId: true },
      });
      if (cls === null || cls.instructorId !== caller.id) {
        throw new NotFoundException('Not found');
      }
    }

    const student = await this.prisma.studentProfile.findFirst({
      where: { id: dto.studentId, deletedAt: null },
      select: { id: true },
    });
    if (student === null) {
      throw new NotFoundException('Not found');
    }
    if (callerScope.level !== 'ASSIGNED') {
      await this.ownership.assertCanAccess(caller, dto.studentId);
    }

    const normalized = normalizeBillingPeriod(dto.period);
    await this.assertStudentEnrolledInMonth(this.prisma, dto.studentId, dto.classId, normalized);

    const existingOpen = await this.prisma.tuitionRelief.findFirst({
      where: {
        studentId: dto.studentId,
        classId: dto.classId,
        period: normalized.periodDate,
        status: { in: [ReviewState.PENDING, ReviewState.APPROVED] },
      },
      select: { id: true },
    });
    if (existingOpen !== null) {
      throw new ConflictException(
        'An active or pending tuition relief already exists for this student, class, and period',
      );
    }

    try {
      const created = await this.prisma.tuitionRelief.create({
        data: {
          studentId: dto.studentId,
          classId: dto.classId,
          period: normalized.periodDate,
          reliefType: dto.reliefType,
          percent: dto.percent,
          reason,
          submittedBy: caller.id,
          status: ReviewState.PENDING,
          version: 1,
        },
        include: RELIEF_INCLUDE,
      });

      this.audit.record({
        userId: caller.id,
        event: 'tuition_relief_created',
        success: true,
        detail: `tuition_relief:${created.id} student:${dto.studentId} class:${dto.classId} period:${normalized.periodYmd} percent:${dto.percent}`,
      });
      return this.serialize(created);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(
          'An active or pending tuition relief already exists for this student, class, and period',
        );
      }
      throw error;
    }
  }

  async approve(
    caller: AuthenticatedUser,
    id: string,
    dto: ApproveTuitionReliefDto,
  ): Promise<Record<string, unknown>> {
    return this.review(caller, id, ReviewState.APPROVED, dto.expectedVersion, dto.reason);
  }

  async reject(
    caller: AuthenticatedUser,
    id: string,
    dto: RejectTuitionReliefDto,
  ): Promise<Record<string, unknown>> {
    const reason = dto.reason.trim();
    if (reason === '') {
      throw new BadRequestException('Reason is required when rejecting a tuition relief proposal');
    }
    return this.review(caller, id, ReviewState.REJECTED, dto.expectedVersion, reason);
  }

  private async review(
    caller: AuthenticatedUser,
    id: string,
    decision: 'APPROVED' | 'REJECTED',
    expectedVersion: number,
    rawReason: string | undefined,
  ): Promise<Record<string, unknown>> {
    const relief = await this.prisma.tuitionRelief.findUnique({
      where: { id },
      include: RELIEF_INCLUDE,
    });
    if (relief === null) {
      throw new NotFoundException('Not found');
    }

    const callerScope = await this.scope.resolve(caller);
    this.assertCanAccessRelief(caller, callerScope, relief);

    if (relief.submittedBy === caller.id) {
      throw new ForbiddenException('Cannot review your own tuition relief proposal');
    }

    const submitterRoleCode = relief.submittedByUser.roleRef?.code ?? relief.submittedByUser.role;
    const submitterScopeLevel =
      relief.submittedByUser.scopeLevel ?? SYSTEM_ROLE_SCOPE[submitterRoleCode] ?? 'SELF';

    const reviewerAuthority = computeAuthorityLevel(caller.role, callerScope.level);
    const submitterAuthority = computeAuthorityLevel(submitterRoleCode, submitterScopeLevel);

    const hasHigherAuthority =
      reviewerAuthority > submitterAuthority ||
      (reviewerAuthority === 5 &&
        submitterAuthority === 5 &&
        (callerScope.provinceId === null ||
          relief.submittedByUser.provinceId === null ||
          callerScope.provinceId === relief.submittedByUser.provinceId));

    if (reviewerAuthority <= 1 || !hasHigherAuthority) {
      throw new ForbiddenException(
        'Reviewer does not have sufficient authority over the submitter',
      );
    }

    const reason = rawReason?.trim();
    const normalizedReason = reason === undefined || reason === '' ? null : reason;
    const periodInfo = normalizeBillingPeriod(formatUtcDate(relief.period));

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "tuition_reliefs" WHERE id = ${id}::uuid FOR UPDATE`;
      const locked = await tx.tuitionRelief.findUnique({
        where: { id },
        select: { id: true, status: true, version: true, studentId: true, classId: true },
      });
      if (locked === null) {
        throw new NotFoundException('Not found');
      }
      if (locked.status !== ReviewState.PENDING) {
        throw new ConflictException('Tuition relief proposal has already been reviewed');
      }
      if (locked.version !== expectedVersion) {
        throw new ConflictException('Tuition relief proposal version is stale; reload and retry');
      }

      if (decision === ReviewState.APPROVED) {
        await this.assertStudentEnrolledInMonth(tx, locked.studentId, locked.classId, periodInfo);
      }

      const reviewedName = await resolveActorDisplayName(tx, caller.id);
      return tx.tuitionRelief.update({
        where: { id },
        data: {
          status: decision,
          reviewedBy: caller.id,
          reviewedName,
          reviewedRole: caller.role,
          reviewedAt: new Date(),
          reviewReason: normalizedReason,
          version: { increment: 1 },
        },
        include: RELIEF_INCLUDE,
      });
    });

    this.audit.record({
      userId: caller.id,
      event:
        decision === ReviewState.APPROVED ? 'tuition_relief_approved' : 'tuition_relief_rejected',
      success: true,
      detail: `tuition_relief:${id} decision:${decision}`,
    });

    return this.serialize(updated);
  }

  private async assertStudentEnrolledInMonth(
    db: Pick<PrismaService, 'enrollment'> | Prisma.TransactionClient,
    studentId: string,
    classId: string,
    period: NormalizedBillingPeriod,
  ): Promise<void> {
    const enrollments = await db.enrollment.findMany({
      where: {
        studentId,
        classId,
        cancelledAt: null,
        enrolledAt: { lt: period.nextMonthDate },
      },
      select: { enrolledAt: true, leftAt: true, cancelledAt: true },
    });
    const covered = enrollments.some((enrollment) =>
      isEnrollmentCoveringMonth(enrollment, period.periodYmd, period.nextMonthYmd),
    );
    if (!covered) {
      throw new ConflictException(
        'Student does not have an active enrollment in this class during the target period',
      );
    }
  }

  private buildScopeWhere(
    callerId: string,
    scope: CallerScope,
  ): Prisma.TuitionReliefWhereInput | null {
    if (scope.level === 'SELF') {
      if (scope.studentIds.length === 0) {
        return null;
      }
      return { studentId: { in: scope.studentIds } };
    }
    if (scope.level === 'ASSIGNED') {
      return { class: { instructorId: callerId } };
    }
    const classWhere = buildStaffClassScopeWhere(callerId, scope);
    return classWhere === null ? null : { class: classWhere };
  }

  private assertCanAccessRelief(
    caller: AuthenticatedUser,
    scope: CallerScope,
    relief: ReliefWithDetails,
  ): void {
    if (scope.level === 'SELF') {
      if (!scope.studentIds.includes(relief.studentId)) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'PROVINCE') {
      if (
        scope.provinceId !== null &&
        relief.class.club !== null &&
        relief.class.club.ward.provinceId !== scope.provinceId
      ) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'WARD') {
      if (
        relief.class.club === null ||
        (scope.provinceId !== null && relief.class.club.ward.provinceId !== scope.provinceId) ||
        !scope.wardIds.includes(relief.class.club.wardId)
      ) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'CLUB') {
      if (scope.clubId === null || relief.class.clubId !== scope.clubId) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (relief.class.instructorId !== caller.id) {
      throw new NotFoundException('Not found');
    }
  }

  private async loadAccessibleRelief(
    caller: AuthenticatedUser,
    id: string,
  ): Promise<ReliefWithDetails> {
    const relief = await this.prisma.tuitionRelief.findUnique({
      where: { id },
      include: RELIEF_INCLUDE,
    });
    if (relief === null) {
      throw new NotFoundException('Not found');
    }
    const callerScope = await this.scope.resolve(caller);
    this.assertCanAccessRelief(caller, callerScope, relief);
    return relief;
  }

  private serialize(relief: ReliefWithDetails): Record<string, unknown> {
    return {
      id: relief.id,
      studentId: relief.studentId,
      studentCode: relief.student.studentCode,
      studentName: relief.student.fullName,
      classId: relief.classId,
      className: relief.class.name,
      clubId: relief.class.clubId,
      clubName: relief.class.club?.name ?? null,
      period: formatUtcDate(relief.period),
      reliefType: relief.reliefType,
      percent: Number(relief.percent),
      reason: relief.reason,
      submittedBy: relief.submittedBy,
      submittedByName: relief.submittedByUser.person?.fullName ?? relief.submittedByUser.email,
      status: relief.status,
      reviewedBy: relief.reviewedBy,
      reviewedName: relief.reviewedName,
      reviewedRole: relief.reviewedRole,
      reviewedAt: relief.reviewedAt,
      reviewReason: relief.reviewReason,
      version: relief.version,
      createdAt: relief.createdAt,
    };
  }
}
