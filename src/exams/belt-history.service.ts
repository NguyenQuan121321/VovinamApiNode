import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService, type CallerScope } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import { StudentOwnershipService } from '../students/student-ownership.service';
import type { ListBeltHistoryQueryDto } from './dto/belt-history.dto';

const BELT_HISTORY_INCLUDE = {
  student: { select: { id: true, studentCode: true, fullName: true } },
  rank: { select: { id: true, code: true, name: true, rankGroup: true, orderIndex: true } },
  examResult: {
    select: {
      id: true,
      examId: true,
      classId: true,
      exam: { select: { id: true, code: true, title: true, examDate: true } },
      class: { select: { id: true, name: true } },
    },
  },
  awardedByUser: {
    select: { id: true, email: true, person: { select: { fullName: true } } },
  },
} satisfies Prisma.BeltHistoryInclude;

type BeltHistoryWithDetails = Prisma.BeltHistoryGetPayload<{
  include: typeof BELT_HISTORY_INCLUDE;
}>;

/**
 * Append-only belt promotion history (UC-24.01..UC-24.06):
 * role-scoped read of official rank awards created when ExamResult PASS is approved.
 */
@Injectable()
export class BeltHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ownership: StudentOwnershipService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListBeltHistoryQueryDto,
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

    const filters: Prisma.BeltHistoryWhereInput[] = [scopeWhere];
    if (query.studentId !== undefined) filters.push({ studentId: query.studentId });
    if (query.rankId !== undefined) filters.push({ rankId: query.rankId });
    if (query.classId !== undefined) filters.push({ examResult: { classId: query.classId } });
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { note: { contains: term, mode: 'insensitive' } },
          { student: { fullName: { contains: term, mode: 'insensitive' } } },
          { student: { studentCode: { contains: term, mode: 'insensitive' } } },
          { rank: { name: { contains: term, mode: 'insensitive' } } },
          { rank: { code: { contains: term, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.BeltHistoryWhereInput = { AND: filters };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.beltHistory.count({ where }),
      this.prisma.beltHistory.findMany({
        where,
        include: BELT_HISTORY_INCLUDE,
        orderBy: [{ awardedOn: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return { items: items.map((row) => this.serialize(row)), total, page, limit };
  }

  async getById(caller: AuthenticatedUser, id: string): Promise<Record<string, unknown>> {
    const callerScope = await this.scope.resolve(caller);
    const scopeWhere = this.buildScopeWhere(caller.id, callerScope);
    if (scopeWhere === null) {
      throw new NotFoundException('Not found');
    }
    const row = await this.prisma.beltHistory.findFirst({
      where: { AND: [{ id }, scopeWhere] },
      include: BELT_HISTORY_INCLUDE,
    });
    if (row === null) {
      throw new NotFoundException('Not found');
    }
    return this.serialize(row);
  }

  private buildScopeWhere(
    callerId: string,
    scope: CallerScope,
  ): Prisma.BeltHistoryWhereInput | null {
    return {
      student: {
        deletedAt: null,
        AND: [this.scope.buildStudentWhere(callerId, scope)],
      },
    };
  }

  private serialize(row: BeltHistoryWithDetails): Record<string, unknown> {
    return {
      id: row.id,
      studentId: row.studentId,
      studentCode: row.student.studentCode,
      studentName: row.student.fullName,
      rankId: row.rankId,
      rank: row.rank,
      examResultId: row.examResultId,
      exam: row.examResult?.exam ?? null,
      classId: row.examResult?.classId ?? null,
      className: row.examResult?.class.name ?? null,
      awardedOn: row.awardedOn,
      awardedBy: row.awardedBy,
      awardedByName: row.awardedByUser.person?.fullName ?? row.awardedByUser.email,
      note: row.note,
      createdAt: row.createdAt,
    };
  }
}
