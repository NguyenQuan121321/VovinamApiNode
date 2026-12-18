import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ProposalStatus } from '@prisma/client';
import {
  buildEnrollmentOnDateWhere,
  resolveActorDisplayName,
} from '../attendance/attendance.helpers';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService, type CallerScope } from '../auth/scope/scope.service';
import { getVietnamTodayDateString } from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import type {
  ApproveProposalDto,
  BulkReviewProposalsDto,
  CreatePromotionProposalDto,
  ListProposalsQueryDto,
  RejectProposalDto,
  UpdateProposalDto,
} from './dto/promotions.dto';

const PROPOSAL_INCLUDE = {
  student: {
    select: {
      id: true,
      studentCode: true,
      fullName: true,
      provinceId: true,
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
  proposedRank: { select: { id: true, code: true, name: true, orderIndex: true } },
} satisfies Prisma.PromotionProposalInclude;

type ProposalWithDetails = Prisma.PromotionProposalGetPayload<{ include: typeof PROPOSAL_INCLUDE }>;

function isForeignKeyRestrictError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
    return true;
  }
  if (error instanceof Prisma.PrismaClientUnknownRequestError) {
    return error.message.includes('23001') || error.message.includes('23503');
  }
  return false;
}

function serializeProposal(proposal: ProposalWithDetails): Record<string, unknown> {
  return {
    id: proposal.id,
    studentId: proposal.studentId,
    studentCode: proposal.student.studentCode,
    studentName: proposal.student.fullName,
    classId: proposal.classId,
    className: proposal.class?.name ?? null,
    proposedRankId: proposal.proposedRankId,
    rankId: proposal.proposedRankId,
    proposedRank: proposal.proposedRank,
    note: proposal.note,
    reason: proposal.note,
    status: proposal.status,
    reviewedByUserId: proposal.reviewedByUserId,
    reviewedName: proposal.reviewedName,
    reviewedRole: proposal.reviewedRole,
    reviewedAt: proposal.reviewedAt,
    reviewNote: proposal.reviewNote,
    reviewReason: proposal.reviewNote,
    version: proposal.version,
    createdAt: proposal.createdAt,
    updatedAt: proposal.updatedAt,
  };
}

/**
 * Promotion proposals ("đề xuất thăng đai", UC-21.01..UC-21.14):
 * instructor/master/admin proposes an actively enrolled student for a higher
 * active belt rank; master/admin approves or rejects with expectedVersion
 * optimistic locking and class-scoped bulk review.
 *
 * Approval is strictly advisory bookkeeping — students.currentBeltRankId changes
 * exclusively when an ExamResult is approved as PASS (UC-23.11).
 */
@Injectable()
export class PromotionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ownership: StudentOwnershipService,
    private readonly scope: ScopeService,
  ) {}

  async create(
    caller: AuthenticatedUser,
    dto: CreatePromotionProposalDto,
  ): Promise<Record<string, unknown>> {
    const callerScope = await this.scope.resolve(caller);
    if (callerScope.level === 'SELF') {
      throw new ForbiddenException('Forbidden');
    }
    const proposedRankId = this.resolveRankId(dto.proposedRankId, dto.rankId, true);
    const note = (dto.note ?? dto.reason)?.trim();

    await this.scope.assertCanAccessClass(caller, dto.classId);
    await this.ownership.assertCanAccess(caller, dto.studentId);

    const todayYmd = getVietnamTodayDateString();
    await this.validateProposalEligibility(this.prisma, {
      studentId: dto.studentId,
      classId: dto.classId,
      proposedRankId,
      todayYmd,
    });

    const openProposal = await this.prisma.promotionProposal.findFirst({
      where: { studentId: dto.studentId, status: ProposalStatus.PENDING },
      select: { id: true },
    });
    if (openProposal !== null) {
      throw new ConflictException('The student already has an open promotion proposal');
    }

    try {
      const proposal = await this.prisma.promotionProposal.create({
        data: {
          studentId: dto.studentId,
          classId: dto.classId,
          proposedRankId,
          proposedByUserId: caller.id,
          note: note === '' ? null : (note ?? null),
          version: 1,
        },
        include: PROPOSAL_INCLUDE,
      });
      this.audit.record({
        userId: caller.id,
        event: 'proposal_created',
        success: true,
        detail: `proposal:${proposal.id} student:${dto.studentId} class:${dto.classId} rank:${proposal.proposedRank.code}`,
      });
      return serializeProposal(proposal);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('The student already has an open promotion proposal');
      }
      throw error;
    }
  }

  async list(
    caller: AuthenticatedUser,
    query: ListProposalsQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    if (query.studentId !== undefined) {
      await this.ownership.assertCanAccess(caller, query.studentId);
    }
    if (query.classId !== undefined) {
      const callerScope = await this.scope.resolve(caller);
      if (callerScope.level !== 'SELF') {
        await this.scope.assertCanAccessClass(caller, query.classId);
      }
    }

    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const callerScope = await this.scope.resolve(caller);
    const scopeFilter = this.buildScopeWhere(caller.id, callerScope);
    if (scopeFilter === null) {
      return { items: [], total: 0, page, limit };
    }

    const filters: Prisma.PromotionProposalWhereInput[] = [scopeFilter];
    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.studentId !== undefined) {
      filters.push({ studentId: query.studentId });
    }
    if (query.classId !== undefined) {
      filters.push({ classId: query.classId });
    }
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { note: { contains: term, mode: 'insensitive' } },
          { student: { fullName: { contains: term, mode: 'insensitive' } } },
          { student: { studentCode: { contains: term, mode: 'insensitive' } } },
          { class: { name: { contains: term, mode: 'insensitive' } } },
          { proposedRank: { name: { contains: term, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.PromotionProposalWhereInput = { AND: filters };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.promotionProposal.count({ where }),
      this.prisma.promotionProposal.findMany({
        where,
        include: PROPOSAL_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return { items: items.map(serializeProposal), total, page, limit };
  }

  async getById(caller: AuthenticatedUser, id: string): Promise<Record<string, unknown>> {
    const proposal = await this.loadAccessibleProposal(caller, id);
    return serializeProposal(proposal);
  }

  /** Author/admin/master edits pending proposal fields while still PENDING. */
  async update(
    caller: AuthenticatedUser,
    id: string,
    dto: UpdateProposalDto,
  ): Promise<Record<string, unknown>> {
    const nextRankId = this.resolveRankId(dto.proposedRankId, dto.rankId, false);
    const hasNoteField = dto.note !== undefined || dto.reason !== undefined;
    if (dto.classId === undefined && nextRankId === undefined && !hasNoteField) {
      throw new BadRequestException('Nothing to update');
    }

    const proposal = await this.loadAccessibleProposal(caller, id);
    if (proposal.status !== ProposalStatus.PENDING) {
      throw new ConflictException('Only pending proposals can be edited');
    }
    const callerScope = await this.scope.resolve(caller);
    if (callerScope.level === 'ASSIGNED' && proposal.proposedByUserId !== caller.id) {
      throw new NotFoundException('Not found');
    }

    const targetClassId = dto.classId ?? proposal.classId;
    const targetRankId = nextRankId ?? proposal.proposedRankId;
    if (dto.classId !== undefined) {
      await this.scope.assertCanAccessClass(caller, dto.classId);
    }
    if (targetClassId !== null && (dto.classId !== undefined || nextRankId !== undefined)) {
      await this.validateProposalEligibility(this.prisma, {
        studentId: proposal.studentId,
        classId: targetClassId,
        proposedRankId: targetRankId,
        todayYmd: getVietnamTodayDateString(),
      });
    } else if (nextRankId !== undefined) {
      await this.validateRankAboveStudent(this.prisma, proposal.studentId, targetRankId);
    }

    const rawNote = dto.note ?? dto.reason;
    const data: Prisma.PromotionProposalUpdateInput = {
      version: { increment: 1 },
      ...(dto.classId !== undefined ? { class: { connect: { id: dto.classId } } } : {}),
      ...(nextRankId !== undefined ? { proposedRank: { connect: { id: nextRankId } } } : {}),
      ...(hasNoteField
        ? { note: rawNote === undefined || rawNote.trim() === '' ? null : rawNote.trim() }
        : {}),
    };

    try {
      const updated = await this.prisma.promotionProposal.update({
        where: { id, status: ProposalStatus.PENDING },
        data,
        include: PROPOSAL_INCLUDE,
      });
      this.audit.record({
        userId: caller.id,
        event: 'proposal_updated',
        success: true,
        detail: `proposal:${id}`,
      });
      return serializeProposal(updated);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException('Only pending proposals can be edited');
      }
      throw error;
    }
  }

  async remove(caller: AuthenticatedUser, id: string): Promise<{ id: string; deleted: true }> {
    const proposal = await this.loadAccessibleProposal(caller, id);
    if (proposal.status !== ProposalStatus.PENDING) {
      throw new ConflictException('Only pending proposals can be deleted');
    }
    const referencedResults = await this.prisma.examResult.count({
      where: { proposalId: id },
    });
    if (referencedResults > 0) {
      throw new ConflictException(
        'Cannot delete promotion proposal because it is referenced by exam results',
      );
    }
    try {
      await this.prisma.promotionProposal.delete({
        where: { id, status: ProposalStatus.PENDING },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException('Only pending proposals can be deleted');
      }
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException(
          'Cannot delete promotion proposal because it is referenced by existing records',
        );
      }
      throw error;
    }
    this.audit.record({
      userId: caller.id,
      event: 'proposal_deleted',
      success: true,
      detail: `proposal:${id}`,
    });
    return { id, deleted: true };
  }

  async approve(
    caller: AuthenticatedUser,
    id: string,
    dto: ApproveProposalDto,
  ): Promise<Record<string, unknown>> {
    const note = (dto.note ?? dto.reason)?.trim();
    return this.decide(
      caller,
      id,
      ProposalStatus.APPROVED,
      dto.expectedVersion,
      note === '' ? null : (note ?? null),
    );
  }

  async reject(
    caller: AuthenticatedUser,
    id: string,
    dto: RejectProposalDto,
  ): Promise<Record<string, unknown>> {
    const reason = dto.reason.trim();
    if (reason === '') {
      throw new BadRequestException('Reason is required when rejecting a promotion proposal');
    }
    return this.decide(caller, id, ProposalStatus.REJECTED, dto.expectedVersion, reason);
  }

  async bulkReview(
    caller: AuthenticatedUser,
    dto: BulkReviewProposalsDto,
  ): Promise<Record<string, unknown>> {
    const nextStatus =
      dto.action === 'approve' || dto.action === 'APPROVED'
        ? ProposalStatus.APPROVED
        : ProposalStatus.REJECTED;
    const trimmedReason = dto.reason?.trim() ?? null;
    if (
      nextStatus === ProposalStatus.REJECTED &&
      (trimmedReason === null || trimmedReason === '')
    ) {
      throw new BadRequestException('Reason is required when rejecting promotion proposals');
    }

    const uniqueIds = [...new Set(dto.ids)];
    if (uniqueIds.length !== dto.ids.length) {
      throw new BadRequestException('Duplicate proposal ids in bulk review request');
    }
    for (const id of uniqueIds) {
      const version = dto.versions[id];
      if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
        throw new BadRequestException(`Missing or invalid expectedVersion for proposal ${id}`);
      }
    }

    await this.scope.assertCanAccessClass(caller, dto.classId);
    const callerScope = await this.scope.resolve(caller);
    const scopeFilter = this.buildScopeWhere(caller.id, callerScope);
    if (scopeFilter === null) {
      throw new NotFoundException('Not found');
    }

    const todayYmd = getVietnamTodayDateString();
    const updatedItems = await this.prisma.$transaction(async (tx) => {
      const proposals = await tx.promotionProposal.findMany({
        where: { AND: [{ id: { in: uniqueIds } }, scopeFilter] },
        include: PROPOSAL_INCLUDE,
      });
      if (proposals.length !== uniqueIds.length) {
        throw new NotFoundException('Not found');
      }

      const byId = new Map(proposals.map((p) => [p.id, p]));
      const reviewerName = await resolveActorDisplayName(tx, caller.id);
      const now = new Date();

      for (const id of uniqueIds) {
        const proposal = byId.get(id);
        if (proposal === undefined) {
          throw new NotFoundException('Not found');
        }
        if (proposal.classId !== dto.classId) {
          throw new ConflictException(`Proposal ${id} does not belong to the requested class`);
        }
        if (proposal.status !== ProposalStatus.PENDING) {
          throw new ConflictException(`Proposal ${id} is no longer pending`);
        }
        if (proposal.version !== dto.versions[id]) {
          throw new ConflictException(`Proposal ${id} has been modified; reload and try again`);
        }
        if (nextStatus === ProposalStatus.APPROVED) {
          await this.validateProposalEligibility(tx, {
            studentId: proposal.studentId,
            classId: dto.classId,
            proposedRankId: proposal.proposedRankId,
            todayYmd,
          });
        }
      }

      const refreshed: ProposalWithDetails[] = [];
      for (const id of uniqueIds) {
        const expectedVersion = dto.versions[id] as number;
        const result = await tx.promotionProposal.updateMany({
          where: {
            id,
            classId: dto.classId,
            status: ProposalStatus.PENDING,
            version: expectedVersion,
          },
          data: {
            status: nextStatus,
            reviewedByUserId: caller.id,
            reviewedName: reviewerName,
            reviewedRole: caller.role,
            reviewedAt: now,
            reviewNote: trimmedReason === '' ? null : trimmedReason,
            version: { increment: 1 },
          },
        });
        if (result.count !== 1) {
          throw new ConflictException(
            `Proposal ${id} was modified concurrently; reload and try again`,
          );
        }
        const updated = await tx.promotionProposal.findUniqueOrThrow({
          where: { id },
          include: PROPOSAL_INCLUDE,
        });
        refreshed.push(updated);
      }
      return refreshed;
    });

    this.audit.record({
      userId: caller.id,
      event: 'proposal_bulk_reviewed',
      success: true,
      detail: `class:${dto.classId} status:${nextStatus} count:${updatedItems.length}`,
    });

    return {
      classId: dto.classId,
      action: nextStatus,
      updatedCount: updatedItems.length,
      items: updatedItems.map(serializeProposal),
    };
  }

  private async decide(
    caller: AuthenticatedUser,
    id: string,
    nextStatus: ProposalStatus,
    expectedVersion: number,
    reviewNote: string | null,
  ): Promise<Record<string, unknown>> {
    await this.loadAccessibleProposal(caller, id);
    const todayYmd = getVietnamTodayDateString();

    const updated = await this.prisma.$transaction(async (tx) => {
      if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM "promotion_proposals" WHERE id = ${id}::uuid FOR UPDATE`;
      }
      const proposal = await tx.promotionProposal.findUnique({
        where: { id },
        include: PROPOSAL_INCLUDE,
      });
      if (proposal === null) {
        throw new NotFoundException('Not found');
      }
      if (proposal.status !== ProposalStatus.PENDING) {
        throw new ConflictException('Only pending proposals can be reviewed');
      }
      if (proposal.version !== expectedVersion) {
        throw new ConflictException('Promotion proposal has been modified; reload and try again');
      }
      if (nextStatus === ProposalStatus.APPROVED) {
        if (proposal.classId !== null) {
          await this.validateProposalEligibility(tx, {
            studentId: proposal.studentId,
            classId: proposal.classId,
            proposedRankId: proposal.proposedRankId,
            todayYmd,
          });
        } else {
          await this.validateRankAboveStudent(tx, proposal.studentId, proposal.proposedRankId);
        }
      }

      const reviewerName = await resolveActorDisplayName(tx, caller.id);
      const countResult = await tx.promotionProposal.updateMany({
        where: { id, status: ProposalStatus.PENDING, version: expectedVersion },
        data: {
          status: nextStatus,
          reviewedByUserId: caller.id,
          reviewedName: reviewerName,
          reviewedRole: caller.role,
          reviewedAt: new Date(),
          reviewNote,
          version: { increment: 1 },
        },
      });
      if (countResult.count !== 1) {
        throw new ConflictException('Promotion proposal has been modified; reload and try again');
      }
      return tx.promotionProposal.findUniqueOrThrow({
        where: { id },
        include: PROPOSAL_INCLUDE,
      });
    });

    this.audit.record({
      userId: caller.id,
      event: 'proposal_reviewed',
      success: true,
      detail: `proposal:${id} status:${nextStatus}`,
    });
    return serializeProposal(updated);
  }

  private async validateProposalEligibility(
    db: Pick<PrismaService, 'studentProfile' | 'beltRank' | 'enrollment'>,
    args: { studentId: string; classId: string; proposedRankId: number; todayYmd: string },
  ): Promise<void> {
    await this.validateRankAboveStudent(db, args.studentId, args.proposedRankId);
    const activeEnrollment = await db.enrollment.findFirst({
      where: {
        studentId: args.studentId,
        ...buildEnrollmentOnDateWhere(args.classId, args.todayYmd),
      },
      select: { id: true },
    });
    if (activeEnrollment === null) {
      throw new ConflictException('Student does not have an active enrollment in this class');
    }
  }

  private async validateRankAboveStudent(
    db: Pick<PrismaService, 'studentProfile' | 'beltRank'>,
    studentId: string,
    proposedRankId: number,
  ): Promise<void> {
    const student = await db.studentProfile.findFirst({
      where: { id: studentId, deletedAt: null },
      include: { currentBeltRank: { select: { orderIndex: true } } },
    });
    if (student === null) {
      throw new NotFoundException('Not found');
    }
    if (student.status !== 'ACTIVE') {
      throw new ConflictException('Student profile is not active');
    }
    const rank = await db.beltRank.findFirst({
      where: { id: proposedRankId },
    });
    if (rank === null) {
      throw new NotFoundException('Not found');
    }
    if (!rank.isActive) {
      throw new ConflictException('Proposed belt rank is not active');
    }
    const currentOrder = student.currentBeltRank?.orderIndex ?? 0;
    if (rank.orderIndex <= currentOrder) {
      throw new ConflictException('The proposed rank is not above the student’s current rank');
    }
  }

  private async loadAccessibleProposal(
    caller: AuthenticatedUser,
    id: string,
  ): Promise<ProposalWithDetails> {
    const callerScope = await this.scope.resolve(caller);
    const scopeFilter = this.buildScopeWhere(caller.id, callerScope);
    if (scopeFilter === null) {
      throw new NotFoundException('Not found');
    }
    const proposal = await this.prisma.promotionProposal.findFirst({
      where: { AND: [{ id }, scopeFilter] },
      include: PROPOSAL_INCLUDE,
    });
    if (proposal === null) {
      throw new NotFoundException('Not found');
    }
    return proposal;
  }

  private buildScopeWhere(
    callerId: string,
    scope: CallerScope,
  ): Prisma.PromotionProposalWhereInput | null {
    if (scope.level === 'PROVINCE') {
      if (scope.provinceId === null) {
        return {};
      }
      return {
        OR: [
          { class: { club: { ward: { provinceId: scope.provinceId } } } },
          {
            classId: null,
            student: {
              OR: [
                { provinceId: scope.provinceId },
                { club: { ward: { provinceId: scope.provinceId } } },
              ],
            },
          },
          { class: { clubId: null }, student: { provinceId: null, clubId: null } },
        ],
      };
    }
    if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        return null;
      }
      return {
        OR: [
          {
            class: {
              club: {
                wardId: { in: scope.wardIds },
                ...(scope.provinceId !== null ? { ward: { provinceId: scope.provinceId } } : {}),
              },
            },
          },
          {
            classId: null,
            student: { club: { wardId: { in: scope.wardIds } } },
          },
        ],
      };
    }
    if (scope.level === 'CLUB') {
      if (scope.clubId === null) {
        return null;
      }
      return {
        OR: [
          { class: { clubId: scope.clubId } },
          { classId: null, student: { clubId: scope.clubId } },
        ],
      };
    }
    if (scope.level === 'ASSIGNED') {
      return {
        OR: [
          { class: { instructorId: callerId } },
          {
            classId: null,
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

  private resolveRankId(
    proposedRankId: number | undefined,
    rankId: number | undefined,
    required: true,
  ): number;
  private resolveRankId(
    proposedRankId: number | undefined,
    rankId: number | undefined,
    required: false,
  ): number | undefined;
  private resolveRankId(
    proposedRankId: number | undefined,
    rankId: number | undefined,
    required: boolean,
  ): number | undefined {
    if (proposedRankId !== undefined && rankId !== undefined && proposedRankId !== rankId) {
      throw new BadRequestException('proposedRankId and rankId must match when both are provided');
    }
    const resolved = proposedRankId ?? rankId;
    if (required && resolved === undefined) {
      throw new BadRequestException('proposedRankId or rankId is required');
    }
    return resolved;
  }
}
