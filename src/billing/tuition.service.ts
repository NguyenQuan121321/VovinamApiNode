import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ActivityState, Prisma } from '@prisma/client';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService, type CallerScope } from '../auth/scope/scope.service';
import { formatUtcDate } from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';
import {
  buildStaffClassScopeWhere,
  isForeignKeyRestrictError,
  normalizeBillingPeriod,
} from './billing.helpers';
import { assertMoneyAmount } from './money';
import type {
  CreateTuitionRateDto,
  ListTuitionRatesQueryDto,
  UpdateTuitionRateDto,
} from './dto/tuition.dto';

const TUITION_RATE_INCLUDE = {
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
} satisfies Prisma.TuitionRateInclude;

type TuitionRateWithClass = Prisma.TuitionRateGetPayload<{ include: typeof TUITION_RATE_INCLUDE }>;

/**
 * Per-class monthly tuition rates (UC-25.01..UC-25.11, API-093..097):
 * normalizes `period` to month-start (`YYYY-MM-01`), validates non-negative
 * integer VND amounts, and enforces at most one ACTIVE rate per `(classId, period)`.
 */
@Injectable()
export class TuitionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  async list(
    caller: AuthenticatedUser,
    query: ListTuitionRatesQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const callerScope = await this.scope.resolve(caller);

    if (query.classId !== undefined) {
      await this.assertCanViewClass(caller, callerScope, query.classId);
    }

    const scopeWhere = this.buildScopeWhere(caller.id, callerScope);
    if (scopeWhere === null) {
      return { items: [], total: 0, page, limit };
    }

    const filters: Prisma.TuitionRateWhereInput[] = [scopeWhere];
    if (query.classId !== undefined) {
      filters.push({ classId: query.classId });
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
          { name: { contains: term, mode: 'insensitive' } },
          { class: { name: { contains: term, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.TuitionRateWhereInput = { AND: filters };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.tuitionRate.count({ where }),
      this.prisma.tuitionRate.findMany({
        where,
        include: TUITION_RATE_INCLUDE,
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
    const rate = await this.loadAccessibleRate(caller, id);
    return this.serialize(rate);
  }

  async create(
    caller: AuthenticatedUser,
    dto: CreateTuitionRateDto,
  ): Promise<Record<string, unknown>> {
    await this.scope.assertCanAccessClass(caller, dto.classId);

    const normalized = normalizeBillingPeriod(dto.period);
    const amount = assertMoneyAmount(dto.amount);
    const status: ActivityState = dto.status ?? ActivityState.ACTIVE;
    const name = this.resolveRateName(dto.name, normalized.month, normalized.year);

    if (status === ActivityState.ACTIVE) {
      const conflict = await this.prisma.tuitionRate.findFirst({
        where: {
          classId: dto.classId,
          period: normalized.periodDate,
          status: ActivityState.ACTIVE,
        },
        select: { id: true },
      });
      if (conflict !== null) {
        throw new ConflictException(
          'An ACTIVE tuition rate already exists for this class and period',
        );
      }
    }

    try {
      const created = await this.prisma.tuitionRate.create({
        data: {
          classId: dto.classId,
          name,
          period: normalized.periodDate,
          amount,
          status,
        },
        include: TUITION_RATE_INCLUDE,
      });

      this.audit.record({
        userId: caller.id,
        event: 'tuition_rate_created',
        success: true,
        detail: `tuition_rate:${created.id} class:${created.classId} period:${normalized.periodYmd} amount:${created.amount}`,
      });
      return this.serialize(created);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(
          'An ACTIVE tuition rate already exists for this class and period',
        );
      }
      throw error;
    }
  }

  async update(
    caller: AuthenticatedUser,
    id: string,
    dto: UpdateTuitionRateDto,
  ): Promise<Record<string, unknown>> {
    if (
      dto.classId === undefined &&
      dto.name === undefined &&
      dto.period === undefined &&
      dto.amount === undefined &&
      dto.status === undefined
    ) {
      throw new BadRequestException('Nothing to update');
    }

    const existing = await this.loadAccessibleRate(caller, id);
    const targetClassId = dto.classId ?? existing.classId;
    if (dto.classId !== undefined && dto.classId !== existing.classId) {
      await this.scope.assertCanAccessClass(caller, dto.classId);
    }

    const targetPeriod =
      dto.period !== undefined ? normalizeBillingPeriod(dto.period).periodDate : existing.period;
    const classChanged = targetClassId !== existing.classId;
    const periodChanged = formatUtcDate(targetPeriod) !== formatUtcDate(existing.period);

    if (classChanged || periodChanged) {
      const invoiceCount = await this.prisma.invoice.count({
        where: { tuitionRateId: id },
      });
      if (invoiceCount > 0) {
        throw new ConflictException(
          'Cannot change classId or period of a tuition rate referenced by invoices',
        );
      }
    }

    const targetStatus: ActivityState = dto.status ?? existing.status;
    if (targetStatus === ActivityState.ACTIVE) {
      const conflict = await this.prisma.tuitionRate.findFirst({
        where: {
          id: { not: id },
          classId: targetClassId,
          period: targetPeriod,
          status: ActivityState.ACTIVE,
        },
        select: { id: true },
      });
      if (conflict !== null) {
        throw new ConflictException(
          'An ACTIVE tuition rate already exists for this class and period',
        );
      }
    }

    const data: Prisma.TuitionRateUpdateInput = {
      ...(dto.classId !== undefined ? { class: { connect: { id: dto.classId } } } : {}),
      ...(dto.period !== undefined ? { period: targetPeriod } : {}),
      ...(dto.amount !== undefined ? { amount: assertMoneyAmount(dto.amount) } : {}),
      ...(dto.status !== undefined ? { status: dto.status } : {}),
    };
    if (dto.name !== undefined) {
      const trimmed = dto.name.trim();
      if (trimmed === '') {
        throw new BadRequestException('Name cannot be blank');
      }
      data.name = trimmed;
    }

    try {
      const updated = await this.prisma.tuitionRate.update({
        where: { id },
        data,
        include: TUITION_RATE_INCLUDE,
      });

      this.audit.record({
        userId: caller.id,
        event: 'tuition_rate_updated',
        success: true,
        detail: `tuition_rate:${updated.id} status:${updated.status} amount:${updated.amount}`,
      });
      return this.serialize(updated);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(
          'An ACTIVE tuition rate already exists for this class and period',
        );
      }
      throw error;
    }
  }

  async remove(caller: AuthenticatedUser, id: string): Promise<{ id: string; deleted: true }> {
    await this.loadAccessibleRate(caller, id);

    const referencedCount = await this.prisma.invoice.count({
      where: { tuitionRateId: id },
    });
    if (referencedCount > 0) {
      throw new ConflictException(
        'Cannot delete tuition rate because it is referenced by existing invoices',
      );
    }

    try {
      await this.prisma.tuitionRate.delete({ where: { id } });
    } catch (error) {
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException(
          'Cannot delete tuition rate because it is referenced by existing invoices',
        );
      }
      throw error;
    }

    this.audit.record({
      userId: caller.id,
      event: 'tuition_rate_deleted',
      success: true,
      detail: `tuition_rate:${id}`,
    });
    return { id, deleted: true };
  }

  private resolveRateName(rawName: string | undefined, month: number, year: number): string {
    if (rawName === undefined) {
      return `Tuition ${month}/${year}`;
    }
    const trimmed = rawName.trim();
    if (trimmed === '') {
      throw new BadRequestException('Name cannot be blank');
    }
    return trimmed;
  }

  private buildScopeWhere(
    callerId: string,
    scope: CallerScope,
  ): Prisma.TuitionRateWhereInput | null {
    if (scope.level === 'SELF') {
      if (scope.studentIds.length === 0) {
        return null;
      }
      return {
        class: {
          enrollments: {
            some: {
              studentId: { in: scope.studentIds },
              cancelledAt: null,
            },
          },
        },
      };
    }
    const classWhere = buildStaffClassScopeWhere(callerId, scope);
    return classWhere === null ? null : { class: classWhere };
  }

  private async assertCanViewClass(
    caller: AuthenticatedUser,
    scope: CallerScope,
    classId: string,
  ): Promise<void> {
    if (scope.level === 'SELF') {
      if (scope.studentIds.length === 0) {
        throw new NotFoundException('Not found');
      }
      const count = await this.prisma.enrollment.count({
        where: {
          classId,
          studentId: { in: scope.studentIds },
          cancelledAt: null,
        },
      });
      if (count === 0) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    await this.scope.assertCanAccessClass(caller, classId);
  }

  private async loadAccessibleRate(
    caller: AuthenticatedUser,
    id: string,
  ): Promise<TuitionRateWithClass> {
    const rate = await this.prisma.tuitionRate.findUnique({
      where: { id },
      include: TUITION_RATE_INCLUDE,
    });
    if (rate === null) {
      throw new NotFoundException('Not found');
    }
    const callerScope = await this.scope.resolve(caller);
    await this.assertCanViewClass(caller, callerScope, rate.classId);
    return rate;
  }

  private serialize(rate: TuitionRateWithClass): Record<string, unknown> {
    return {
      id: rate.id,
      classId: rate.classId,
      className: rate.class.name,
      clubId: rate.class.clubId,
      clubName: rate.class.club?.name ?? null,
      name: rate.name,
      period: formatUtcDate(rate.period),
      amount: rate.amount,
      status: rate.status,
      createdAt: rate.createdAt,
    };
  }
}
