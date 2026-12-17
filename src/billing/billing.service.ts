import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ActivityState,
  Invoice,
  InvoiceItem,
  InvoiceType,
  Prisma,
  ReviewState,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ScopeService, type CallerScope } from '../auth/scope/scope.service';
import { formatUtcDate } from '../classes/vietnam-time';
import { NotificationOutboxService } from '../notifications/notification-outbox.service';
import {
  buildStaffClassScopeWhere,
  computeTuitionPricing,
  isEnrollmentCoveringMonth,
  isForeignKeyRestrictError,
  isInvoiceNoUniqueError,
  normalizeBillingPeriod,
  parseInvoiceDueDate,
  type NormalizedBillingPeriod,
} from './billing.helpers';
import { assertMoneyAmount } from './money';
import { nextSequentialCode } from './sequential-code';
import type {
  BatchCreateInvoicesDto,
  CreateInvoiceDto,
  CreateOtherFeesDto,
  GenerateMonthlyDto,
  ListInvoicesQueryDto,
  UpdateInvoiceDto,
} from './dto/billing.dto';
import type { CreateDiscountCodeDto, UpdateDiscountCodeDto } from './dto/settings.dto';

/** Minimal transaction handle the invoice methods need (works with PrismaService or a tx client). */
export type Tx = Pick<Prisma.TransactionClient, 'invoice' | 'invoiceItem'>;

interface ExamFeeInvoiceArgs {
  studentId: string;
  exam: { code: string; title: string; feeAmount: number; examDate: Date };
  examRegistrationId: string;
  createdBy: string;
}

const INVOICE_INCLUDE = {
  student: {
    select: {
      id: true,
      studentCode: true,
      fullName: true,
      provinceId: true,
      clubId: true,
      club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
    },
  },
  class: {
    select: {
      id: true,
      name: true,
      clubId: true,
      defaultTuition: true,
      club: {
        select: {
          id: true,
          monthlyTuition: true,
          wardId: true,
          ward: { select: { provinceId: true } },
        },
      },
    },
  },
} satisfies Prisma.InvoiceInclude;

type InvoiceLike = Invoice & {
  items?: InvoiceItem[];
  student?: {
    id: string;
    studentCode: string | null;
    fullName: string;
    provinceId?: string | null;
    clubId?: string | null;
    club?: { wardId: string; ward: { provinceId: string } } | null;
  } | null;
  class?: {
    id: string;
    name: string;
    clubId?: string | null;
    defaultTuition?: number | null;
    club?: {
      id: string;
      monthlyTuition: number | null;
      wardId: string;
      ward: { provinceId: string };
    } | null;
  } | null;
};

/**
 * Invoices & non-payment billing (plan sections 6, 7.5, 7.7, 8 + V20-07 D2/D4).
 * Invoices are never hard-deleted once paid or linked to payment/exam chains.
 * Payment execution/reconciliation remains isolated in `PaymentsService`.
 */
@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: NotificationOutboxService,
    private readonly scope: ScopeService,
  ) {}

  /**
   * Issues the single-line EXAM_FEE invoice for one exam registration inside the
   * caller's transaction, so registration + invoice commit atomically.
   */
  async createExamFeeInvoice(
    tx: Tx,
    args: ExamFeeInvoiceArgs,
  ): Promise<{ id: string; invoiceNo: string; total: number; status: string }> {
    const year = new Date().getUTCFullYear();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const invoiceNo = await this.nextInvoiceNo(tx, year);
      try {
        const invoice = await tx.invoice.create({
          data: {
            invoiceNo,
            studentId: args.studentId,
            type: 'EXAM_FEE',
            refExamRegistrationId: args.examRegistrationId,
            subtotal: args.exam.feeAmount,
            discount: 0,
            total: args.exam.feeAmount,
            baseAmount: args.exam.feeAmount,
            status: 'UNPAID',
            dueDate: args.exam.examDate,
            note: `Belt exam ${args.exam.code} (${args.exam.title})`,
            createdBy: args.createdBy,
          },
        });
        await tx.invoiceItem.create({
          data: {
            invoiceId: invoice.id,
            description: `Belt exam fee ${args.exam.code} — ${args.exam.title}`,
            quantity: 1,
            unitAmount: args.exam.feeAmount,
            amount: args.exam.feeAmount,
          },
        });
        this.audit.record({
          event: 'invoice_issued',
          success: true,
          detail: `invoice:${invoice.id} exam_registration:${args.examRegistrationId}`,
        });
        return {
          id: invoice.id,
          invoiceNo: invoice.invoiceNo,
          total: invoice.total,
          status: invoice.status,
        };
      } catch (error) {
        if (isInvoiceNoUniqueError(error) && attempt < 4) {
          continue;
        }
        throw error;
      }
    }
    throw new Error('unreachable');
  }

  /** Sequential INV-<year>-<NNNN>, guarded by the unique constraint (plan 9). */
  async nextInvoiceNo(tx: Tx, year: number): Promise<string> {
    const prefix = `INV-${year}-`;
    const rows = await tx.invoice.findMany({
      where: { invoiceNo: { startsWith: prefix } },
      select: { invoiceNo: true },
    });
    return nextSequentialCode(
      prefix,
      rows.map((row) => row.invoiceNo),
      4,
    );
  }

  /**
   * Role-scoped invoice list: ADMIN sees province, MASTER sees assigned wards
   * (0-ward empty isolation), STUDENT/PARENT see own/linked students, and
   * INSTRUCTOR sees none.
   */
  async list(
    caller: AuthenticatedUser,
    query: ListInvoicesQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const callerScope = await this.scope.resolve(caller);

    if (query.studentId !== undefined) {
      await this.scope.assertCanAccessStudent(caller, query.studentId);
    }
    if (query.classId !== undefined && callerScope.level !== 'SELF') {
      await this.scope.assertCanAccessClass(caller, query.classId);
    }

    const scopeWhere = this.buildInvoiceScopeWhere(caller.id, callerScope);
    if (scopeWhere === null) {
      return { items: [], total: 0, page, limit };
    }

    const filters: Prisma.InvoiceWhereInput[] = [scopeWhere];
    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.type !== undefined) {
      filters.push({ type: query.type });
    }
    if (query.studentId !== undefined) {
      filters.push({ studentId: query.studentId });
    }
    if (query.classId !== undefined) {
      filters.push({ classId: query.classId });
    }

    const rawPeriod = query.period ?? query.month;
    if (rawPeriod !== undefined && rawPeriod.trim() !== '') {
      const normalized = normalizeBillingPeriod(rawPeriod);
      filters.push({
        OR: [
          { period: normalized.periodDate },
          { period: null, periodMonth: normalized.month, periodYear: normalized.year },
        ],
      });
    }

    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { invoiceNo: { contains: term, mode: 'insensitive' } },
          { title: { contains: term, mode: 'insensitive' } },
          { note: { contains: term, mode: 'insensitive' } },
          { student: { fullName: { contains: term, mode: 'insensitive' } } },
          { student: { studentCode: { contains: term, mode: 'insensitive' } } },
          { class: { name: { contains: term, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.InvoiceWhereInput = { AND: filters };
    const [invoices, total] = await this.prisma.$transaction([
      this.prisma.invoice.findMany({
        where,
        include: INVOICE_INCLUDE,
        orderBy: [{ issuedAt: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.invoice.count({ where }),
    ]);

    return {
      items: invoices.map((invoice) => this.serializeInvoice(invoice)),
      total,
      page,
      limit,
    };
  }

  /** Invoice detail with line items, guarded by scope & AD-06 instructor exclusion. */
  async getById(caller: AuthenticatedUser, invoiceId: string): Promise<Record<string, unknown>> {
    const invoice = await this.loadAccessibleInvoice(caller, invoiceId, true);
    return this.serializeInvoice(invoice, true);
  }

  /**
   * Dual-mode creation preserving legacy v3 manual invoices (`items`, `ADMIN`-only)
   * alongside v20 server-priced class TUITION invoices (`classId` + `period`, `ADMIN`/`MASTER`).
   */
  async create(caller: AuthenticatedUser, dto: CreateInvoiceDto): Promise<Record<string, unknown>> {
    if (dto.classId !== undefined || dto.period !== undefined) {
      return this.createV20TuitionInvoice(caller, dto);
    }
    return this.createLegacyManualInvoice(caller, dto);
  }

  /** Batch tuition issuance for a class and period (API-167, UC-26.13, R4/D4). */
  async createBatch(
    caller: AuthenticatedUser,
    dto: BatchCreateInvoicesDto,
  ): Promise<Record<string, unknown>> {
    await this.scope.assertCanAccessClass(caller, dto.classId);
    const override = this.resolveCreateOverride(
      caller,
      dto.adjustedBaseAmount,
      dto.priceOverrideReason,
    );

    const normalized = normalizeBillingPeriod(dto.period);
    const dueDate = parseInvoiceDueDate(dto.dueDate);
    const callerScope = await this.scope.resolve(caller);

    const cls = await this.prisma.class.findUnique({
      where: { id: dto.classId },
      select: {
        id: true,
        name: true,
        defaultTuition: true,
        club: { select: { monthlyTuition: true, ward: { select: { provinceId: true } } } },
      },
    });
    if (cls === null) {
      throw new NotFoundException('Not found');
    }

    const { baseAmount, tuitionRateId } = await this.resolveClassTuitionSource(
      this.prisma,
      cls,
      normalized.periodDate,
    );

    const provinceId = cls.club?.ward.provinceId ?? callerScope.provinceId;
    const exemptMinLevel = await this.readTuitionExemptMinLevel(provinceId);

    const requestedIds = dto.studentIds !== undefined ? [...new Set(dto.studentIds)] : undefined;

    const enrollments = await this.prisma.enrollment.findMany({
      where: {
        classId: dto.classId,
        cancelledAt: null,
        enrolledAt: { lt: normalized.nextMonthDate },
        ...(requestedIds !== undefined
          ? { studentId: { in: requestedIds } }
          : { student: { deletedAt: null, status: 'ACTIVE' } }),
      },
      select: {
        studentId: true,
        enrolledAt: true,
        leftAt: true,
        cancelledAt: true,
        student: {
          select: {
            id: true,
            status: true,
            deletedAt: true,
            currentBeltRank: { select: { orderIndex: true } },
            user: { select: { id: true, email: true } },
          },
        },
      },
    });

    const enrollmentsByStudent = new Map<string, typeof enrollments>();
    for (const enrollment of enrollments) {
      const list = enrollmentsByStudent.get(enrollment.studentId) ?? [];
      list.push(enrollment);
      enrollmentsByStudent.set(enrollment.studentId, list);
    }

    const targetIds =
      requestedIds ??
      enrollments
        .filter((e) => isEnrollmentCoveringMonth(e, normalized.periodYmd, normalized.nextMonthYmd))
        .map((e) => e.studentId)
        .filter((value, index, self) => self.indexOf(value) === index);

    const studentsMap = new Map<
      string,
      {
        id: string;
        status: string;
        deletedAt: Date | null;
        currentBeltRank: { orderIndex: number } | null;
        user: { id: string; email: string } | null;
      }
    >();
    if (requestedIds !== undefined && requestedIds.length > 0) {
      const studentRows = await this.prisma.studentProfile.findMany({
        where: { id: { in: requestedIds }, deletedAt: null },
        select: {
          id: true,
          status: true,
          deletedAt: true,
          currentBeltRank: { select: { orderIndex: true } },
          user: { select: { id: true, email: true } },
        },
      });
      for (const s of studentRows) {
        studentsMap.set(s.id, s);
      }
    } else {
      for (const e of enrollments) {
        studentsMap.set(e.studentId, e.student);
      }
    }

    const batchSummary = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "classes" WHERE id = ${dto.classId}::uuid FOR UPDATE`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7072026)`;

      const existingInvoices = await tx.invoice.findMany({
        where: {
          classId: dto.classId,
          period: normalized.periodDate,
          type: 'TUITION',
          ...(targetIds.length > 0 ? { studentId: { in: targetIds } } : {}),
        },
        select: { studentId: true },
      });
      const invoicedStudentIds = new Set(existingInvoices.map((inv) => inv.studentId));

      const approvedReliefs =
        targetIds.length === 0
          ? []
          : await tx.tuitionRelief.findMany({
              where: {
                classId: dto.classId,
                period: normalized.periodDate,
                status: ReviewState.APPROVED,
                studentId: { in: targetIds },
              },
              select: { id: true, studentId: true, percent: true },
            });
      const reliefByStudent = new Map(approvedReliefs.map((r) => [r.studentId, r]));

      const year = normalized.year;
      const prefix = `INV-${year}-`;
      let nextSeq: number | null = null;
      const allocateInvoiceNo = async (): Promise<string> => {
        if (nextSeq === null) {
          const initial = await this.nextInvoiceNo(tx, year);
          const suffix = Number.parseInt(initial.slice(prefix.length), 10);
          nextSeq = Number.isFinite(suffix) ? suffix : 1;
          return initial;
        }
        nextSeq += 1;
        return `${prefix}${String(nextSeq).padStart(4, '0')}`;
      };

      const created: Array<Record<string, unknown>> = [];
      const skipped: Array<{ studentId: string; reason: string }> = [];
      let waivedCount = 0;
      let skippedExistingCount = 0;
      let skippedBeltExemptCount = 0;
      let skippedOtherCount = 0;

      for (const studentId of targetIds) {
        const student = studentsMap.get(studentId);
        if (student === undefined || student.deletedAt !== null) {
          skipped.push({ studentId, reason: 'student_not_found' });
          skippedOtherCount += 1;
          continue;
        }
        if (student.status !== 'ACTIVE') {
          skipped.push({ studentId, reason: 'student_not_active' });
          skippedOtherCount += 1;
          continue;
        }
        const studentEnrollments = enrollmentsByStudent.get(studentId) ?? [];
        const enrolled = studentEnrollments.some((e) =>
          isEnrollmentCoveringMonth(e, normalized.periodYmd, normalized.nextMonthYmd),
        );
        if (!enrolled) {
          skipped.push({ studentId, reason: 'not_enrolled_in_period' });
          skippedOtherCount += 1;
          continue;
        }
        if (
          exemptMinLevel !== null &&
          student.currentBeltRank !== null &&
          student.currentBeltRank.orderIndex >= exemptMinLevel
        ) {
          skipped.push({ studentId, reason: 'belt_rank_exempt' });
          skippedBeltExemptCount += 1;
          continue;
        }
        if (invoicedStudentIds.has(studentId)) {
          skipped.push({ studentId, reason: 'already_invoiced' });
          skippedExistingCount += 1;
          continue;
        }

        const relief = reliefByStudent.get(studentId);
        const pricing = computeTuitionPricing({
          baseAmount,
          adjustedBaseAmount: override.adjustedBaseAmount,
          reliefPercent: relief !== undefined ? Number(relief.percent) : 0,
        });
        const status = pricing.total === 0 ? 'WAIVED' : 'UNPAID';
        if (status === 'WAIVED') {
          waivedCount += 1;
        }

        const invoiceNo = await allocateInvoiceNo();
        const createdInvoice = await tx.invoice.create({
          data: {
            invoiceNo,
            studentId,
            type: 'TUITION',
            classId: dto.classId,
            period: normalized.periodDate,
            periodMonth: normalized.month,
            periodYear: normalized.year,
            tuitionRateId,
            reliefId: relief?.id ?? null,
            reliefPercent: pricing.reliefPercent,
            baseAmount: pricing.baseAmount,
            adjustedBaseAmount: pricing.adjustedBaseAmount,
            priceOverrideReason: override.priceOverrideReason,
            subtotal: pricing.subtotal,
            discount: pricing.discount,
            total: pricing.total,
            status,
            dueDate,
            note:
              dto.note?.trim() || `Tuition ${normalized.month}/${normalized.year} — ${cls.name}`,
            createdBy: caller.id,
          },
          include: INVOICE_INCLUDE,
        });

        await tx.invoiceItem.create({
          data: {
            invoiceId: createdInvoice.id,
            description: `Tuition ${normalized.month}/${normalized.year} — ${cls.name}`,
            quantity: 1,
            unitAmount: pricing.subtotal,
            amount: pricing.subtotal,
          },
        });

        if (student.user !== null) {
          const summary = `Invoice ${createdInvoice.invoiceNo} (TUITION) issued — total ${createdInvoice.total} VND, due ${formatUtcDate(dueDate)}`;
          await this.outbox.enqueueInApp(tx, {
            userId: student.user.id,
            templateCode: 'invoice_issued',
            payload: { message: summary },
          });
          await this.outbox.enqueue(tx, {
            userId: student.user.id,
            channel: 'EMAIL',
            templateCode: 'invoice_issued',
            payload: { message: summary, email: student.user.email },
          });
        }

        invoicedStudentIds.add(studentId);
        created.push(this.serializeInvoice(createdInvoice));
      }

      return {
        classId: dto.classId,
        period: normalized.periodYmd,
        dueDate: formatUtcDate(dueDate),
        createdCount: created.length,
        waivedCount,
        skippedExistingCount,
        skippedBeltExemptCount,
        skippedOtherCount,
        created,
        skipped,
      };
    });

    this.audit.record({
      userId: caller.id,
      event: 'invoices_batch_created',
      success: true,
      detail: `class:${dto.classId} period:${normalized.periodYmd} created:${batchSummary.createdCount} waived:${batchSummary.waivedCount} skipped:${batchSummary.skipped.length}`,
    });

    return batchSummary;
  }

  /**
   * Non-tuition other-fees batch issuance (API-190, UC-26.19):
   * creates UNPAID invoices for ACTIVE target students in scope without
   * tuition-period collision and without belt-rank tuition exemption.
   */
  async createOtherFees(
    caller: AuthenticatedUser,
    dto: CreateOtherFeesDto,
  ): Promise<Record<string, unknown>> {
    const title = dto.title.trim();
    if (title.length < 2) {
      throw new BadRequestException('Title must be at least 2 characters');
    }
    const amount = assertMoneyAmount(dto.amount);
    if (amount <= 0) {
      throw new BadRequestException('Amount must be greater than 0');
    }
    if (
      dto.classId === undefined &&
      (dto.studentIds === undefined || dto.studentIds.length === 0)
    ) {
      throw new BadRequestException('Specify either classId or studentIds');
    }

    if (dto.classId !== undefined) {
      await this.scope.assertCanAccessClass(caller, dto.classId);
    }

    const requestedStudentIds =
      dto.studentIds !== undefined ? [...new Set(dto.studentIds)] : undefined;
    if (requestedStudentIds !== undefined) {
      for (const studentId of requestedStudentIds) {
        await this.scope.assertCanAccessStudent(caller, studentId);
      }
    }

    const periodInfo =
      dto.period !== undefined && dto.period.trim() !== ''
        ? normalizeBillingPeriod(dto.period)
        : null;
    const dueDate = parseInvoiceDueDate(dto.dueDate);
    const note = dto.note?.trim() ?? null;

    let targetStudentIds: string[];
    if (dto.classId !== undefined) {
      const enrollments = await this.prisma.enrollment.findMany({
        where: {
          classId: dto.classId,
          cancelledAt: null,
          ...(periodInfo !== null
            ? { enrolledAt: { lt: periodInfo.nextMonthDate } }
            : { leftAt: null }),
          ...(requestedStudentIds !== undefined ? { studentId: { in: requestedStudentIds } } : {}),
          student: { deletedAt: null, status: 'ACTIVE' },
        },
        select: {
          studentId: true,
          enrolledAt: true,
          leftAt: true,
          cancelledAt: true,
        },
      });
      const filtered =
        periodInfo !== null
          ? enrollments.filter((e) =>
              isEnrollmentCoveringMonth(e, periodInfo.periodYmd, periodInfo.nextMonthYmd),
            )
          : enrollments;
      targetStudentIds = [...new Set(filtered.map((e) => e.studentId))];
    } else {
      targetStudentIds = requestedStudentIds ?? [];
    }

    const students =
      targetStudentIds.length === 0
        ? []
        : await this.prisma.studentProfile.findMany({
            where: {
              id: { in: targetStudentIds },
              deletedAt: null,
              status: 'ACTIVE',
            },
            select: {
              id: true,
              user: { select: { id: true, email: true } },
            },
            orderBy: { createdAt: 'asc' },
          });

    if (students.length === 0) {
      throw new BadRequestException('No active students matched for other fees');
    }

    const year = periodInfo?.year ?? dueDate.getUTCFullYear();
    const prefix = `INV-${year}-`;

    const createdInvoices = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7072026)`;

      let nextSeq: number | null = null;
      const allocateInvoiceNo = async (): Promise<string> => {
        if (nextSeq === null) {
          const initial = await this.nextInvoiceNo(tx, year);
          const suffix = Number.parseInt(initial.slice(prefix.length), 10);
          nextSeq = Number.isFinite(suffix) ? suffix : 1;
          return initial;
        }
        nextSeq += 1;
        return `${prefix}${String(nextSeq).padStart(4, '0')}`;
      };

      const rows: Array<Record<string, unknown>> = [];
      for (const student of students) {
        const invoiceNo = await allocateInvoiceNo();
        const invoice = await tx.invoice.create({
          data: {
            invoiceNo,
            studentId: student.id,
            type: dto.feeType as InvoiceType,
            title,
            classId: dto.classId ?? null,
            period: periodInfo?.periodDate ?? null,
            periodMonth: periodInfo?.month ?? null,
            periodYear: periodInfo?.year ?? null,
            baseAmount: amount,
            subtotal: amount,
            discount: 0,
            total: amount,
            status: 'UNPAID',
            dueDate,
            note,
            createdBy: caller.id,
          },
          include: INVOICE_INCLUDE,
        });

        await tx.invoiceItem.create({
          data: {
            invoiceId: invoice.id,
            description: title,
            quantity: 1,
            unitAmount: amount,
            amount,
          },
        });

        if (student.user !== null) {
          const summary = `Invoice ${invoice.invoiceNo} (${dto.feeType}: ${title}) issued — total ${invoice.total} VND, due ${formatUtcDate(dueDate)}`;
          await this.outbox.enqueueInApp(tx, {
            userId: student.user.id,
            templateCode: 'invoice_issued',
            payload: { message: summary },
          });
          await this.outbox.enqueue(tx, {
            userId: student.user.id,
            channel: 'EMAIL',
            templateCode: 'invoice_issued',
            payload: { message: summary, email: student.user.email },
          });
        }

        rows.push(this.serializeInvoice(invoice));
      }
      return rows;
    });

    const totalAmount = createdInvoices.length * amount;
    this.audit.record({
      userId: caller.id,
      event: 'other_fees_created',
      success: true,
      detail: `fee_type:${dto.feeType} count:${createdInvoices.length} total:${totalAmount}`,
    });

    return {
      createdCount: createdInvoices.length,
      totalAmount,
      items: createdInvoices,
    };
  }

  /**
   * Re-prices or updates dueDate/note/override on an UNPAID invoice that has no
   * PENDING or SUCCESS payment transactions (UC-26.09, UC-26.18, API-101).
   */
  async update(
    caller: AuthenticatedUser,
    id: string,
    dto: UpdateInvoiceDto,
  ): Promise<Record<string, unknown>> {
    if (
      dto.dueDate === undefined &&
      dto.adjustedBaseAmount === undefined &&
      dto.priceOverrideReason === undefined &&
      dto.note === undefined &&
      dto.reprice === undefined
    ) {
      throw new BadRequestException('Nothing to update');
    }

    await this.loadAccessibleInvoice(caller, id, true);

    const hasOverrideInput =
      dto.adjustedBaseAmount !== undefined || dto.priceOverrideReason !== undefined;
    if (hasOverrideInput && caller.role !== 'ADMIN') {
      throw new ForbiddenException('Only ADMIN can override base tuition amount');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "invoices" WHERE id = ${id}::uuid FOR UPDATE`;

      const locked = await tx.invoice.findUnique({
        where: { id },
        include: { ...INVOICE_INCLUDE, items: true },
      });
      if (locked === null) {
        throw new NotFoundException('Not found');
      }
      if (locked.status !== 'UNPAID') {
        throw new ConflictException(`Cannot modify invoice in status ${locked.status}`);
      }

      const blockingPayments = await tx.paymentTransaction.count({
        where: { invoiceId: id, status: { in: ['PENDING', 'SUCCESS'] } },
      });
      if (blockingPayments > 0) {
        throw new ConflictException(
          'Cannot modify invoice because it has pending or completed payment transactions',
        );
      }

      const nextDueDate =
        dto.dueDate !== undefined ? parseInvoiceDueDate(dto.dueDate) : locked.dueDate;
      const nextNote =
        dto.note !== undefined ? (dto.note === null ? null : dto.note.trim()) : locked.note;

      const isV20Tuition =
        locked.type === 'TUITION' && locked.classId !== null && locked.period !== null;

      if (!isV20Tuition) {
        if (hasOverrideInput || dto.reprice === true) {
          throw new BadRequestException(
            'Price overrides and repricing are supported only on class-scoped TUITION invoices',
          );
        }
        return tx.invoice.update({
          where: { id },
          data: {
            ...(dto.dueDate !== undefined ? { dueDate: nextDueDate } : {}),
            ...(dto.note !== undefined ? { note: nextNote } : {}),
          },
          include: { ...INVOICE_INCLUDE, items: true },
        });
      }

      const override = this.resolveUpdateOverride(dto, locked.adjustedBaseAmount);
      const classId = locked.classId!;
      const periodDate = locked.period!;
      const periodInfo = normalizeBillingPeriod(formatUtcDate(periodDate));

      const enrollments = await tx.enrollment.findMany({
        where: {
          studentId: locked.studentId,
          classId,
          cancelledAt: null,
          enrolledAt: { lt: periodInfo.nextMonthDate },
        },
        select: { enrolledAt: true, leftAt: true, cancelledAt: true },
      });
      if (
        !enrollments.some((e) =>
          isEnrollmentCoveringMonth(e, periodInfo.periodYmd, periodInfo.nextMonthYmd),
        )
      ) {
        throw new ConflictException(
          'Student does not have an active enrollment in this class for the invoice period',
        );
      }

      const cls = locked.class;
      if (cls === null) {
        throw new NotFoundException('Not found');
      }

      const activeRate = await tx.tuitionRate.findFirst({
        where: { classId, period: periodDate, status: ActivityState.ACTIVE },
        select: { id: true, amount: true },
      });
      const resolvedBase =
        activeRate?.amount ?? cls.defaultTuition ?? cls.club?.monthlyTuition ?? locked.baseAmount;
      if (resolvedBase === null) {
        throw new ConflictException('No tuition rate or default tuition is configured');
      }
      const nextTuitionRateId = activeRate?.id ?? null;

      const approvedRelief = await tx.tuitionRelief.findFirst({
        where: {
          studentId: locked.studentId,
          classId,
          period: periodDate,
          status: ReviewState.APPROVED,
        },
        select: { id: true, percent: true },
      });

      const nextAdjustedBase =
        override !== null ? override.adjustedBaseAmount : locked.adjustedBaseAmount;
      const nextOverrideReason =
        override !== null ? override.priceOverrideReason : locked.priceOverrideReason;

      const pricing = computeTuitionPricing({
        baseAmount: resolvedBase,
        adjustedBaseAmount: nextAdjustedBase,
        reliefPercent: approvedRelief !== null ? Number(approvedRelief.percent) : 0,
      });

      const nextStatus = pricing.total === 0 ? 'WAIVED' : 'UNPAID';

      await tx.invoiceItem.deleteMany({ where: { invoiceId: id } });
      await tx.invoiceItem.create({
        data: {
          invoiceId: id,
          description: `Tuition ${periodInfo.month}/${periodInfo.year} — ${cls.name}`,
          quantity: 1,
          unitAmount: pricing.subtotal,
          amount: pricing.subtotal,
        },
      });

      return tx.invoice.update({
        where: { id },
        data: {
          dueDate: nextDueDate,
          note: nextNote,
          tuitionRateId: nextTuitionRateId,
          reliefId: approvedRelief?.id ?? null,
          reliefPercent: pricing.reliefPercent,
          baseAmount: pricing.baseAmount,
          adjustedBaseAmount: pricing.adjustedBaseAmount,
          priceOverrideReason: nextOverrideReason,
          subtotal: pricing.subtotal,
          discount: pricing.discount,
          total: pricing.total,
          status: nextStatus,
        },
        include: { ...INVOICE_INCLUDE, items: true },
      });
    });

    this.audit.record({
      userId: caller.id,
      event: 'invoice_updated',
      success: true,
      detail: `invoice:${id} status:${updated.status} total:${updated.total}`,
    });
    return this.serializeInvoice(updated, true);
  }

  /**
   * Deletes an UNPAID invoice ONLY when no payment/transfer transaction and no
   * exam link exist (UC-26.10, API-102).
   */
  async remove(caller: AuthenticatedUser, id: string): Promise<{ id: string; deleted: true }> {
    await this.loadAccessibleInvoice(caller, id, false);

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "invoices" WHERE id = ${id}::uuid FOR UPDATE`;

        const locked = await tx.invoice.findUnique({
          where: { id },
          select: { id: true, status: true, refExamRegistrationId: true },
        });
        if (locked === null) {
          throw new NotFoundException('Not found');
        }
        if (locked.status !== 'UNPAID') {
          throw new ConflictException(`Cannot delete invoice in status ${locked.status}`);
        }

        const paymentCount = await tx.paymentTransaction.count({ where: { invoiceId: id } });
        if (paymentCount > 0) {
          throw new ConflictException(
            'Cannot delete invoice because payment or transfer transactions exist',
          );
        }

        const examCandidateCount = await tx.examCandidate.count({ where: { invoiceId: id } });
        if (
          examCandidateCount > 0 ||
          (locked.refExamRegistrationId !== null && locked.refExamRegistrationId !== undefined)
        ) {
          throw new ConflictException(
            'Cannot delete invoice because it is linked to an exam registration or candidate',
          );
        }

        await tx.invoice.delete({ where: { id } });
      });
    } catch (error) {
      if (isForeignKeyRestrictError(error)) {
        throw new ConflictException(
          'Cannot delete invoice because financial or exam references exist',
        );
      }
      throw error;
    }

    this.audit.record({
      userId: caller.id,
      event: 'invoice_deleted',
      success: true,
      detail: `invoice:${id}`,
    });
    return { id, deleted: true };
  }

  /**
   * Monthly tuition close (plan 7.7): one TUITION invoice per (student, period),
   * rate from app_settings.tuition_rates keyed by class id.
   * Idempotent through the partial legacy TUITION unique index.
   */
  async generateMonthly(
    caller: AuthenticatedUser,
    dto: GenerateMonthlyDto,
  ): Promise<Record<string, unknown>> {
    const ratesSetting = await this.prisma.appSetting.findUnique({
      where: { key: 'tuition_rates' },
    });
    const rates = (ratesSetting?.value ?? {}) as Record<string, unknown>;
    const monthEnd = new Date(Date.UTC(dto.year, dto.month, 1));
    const dueDate = new Date(Date.UTC(dto.year, dto.month - 1, 10));

    const classesSkipped: Array<{ classId: string; reason: string }> = [];
    const rateByClass = new Map<string, number>();
    for (const classId of dto.classIds) {
      const rate = rates[classId];
      if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
        classesSkipped.push({ classId, reason: 'no tuition rate configured' });
        continue;
      }
      rateByClass.set(classId, rate);
    }

    const enrollments =
      rateByClass.size === 0
        ? []
        : await this.prisma.enrollment.findMany({
            where: {
              classId: { in: [...rateByClass.keys()] },
              leftAt: null,
              enrolledAt: { lt: monthEnd },
              student: { deletedAt: null, status: 'ACTIVE' },
            },
            select: { studentId: true, classId: true, class: { select: { name: true } } },
          });
    const byStudent = new Map<string, Array<{ classId: string; className: string }>>();
    for (const enrollment of enrollments) {
      const list = byStudent.get(enrollment.studentId) ?? [];
      list.push({ classId: enrollment.classId, className: enrollment.class.name });
      byStudent.set(enrollment.studentId, list);
    }

    let created = 0;
    let skippedExisting = 0;
    for (const [studentId, classes] of byStudent) {
      const items = classes.map((entry) => {
        const rate = rateByClass.get(entry.classId) ?? 0;
        return {
          description: `Tuition ${dto.month}/${dto.year} — ${entry.className}`,
          quantity: 1,
          unitAmount: rate,
          amount: rate,
        };
      });
      const total = items.reduce((sum, item) => sum + item.amount, 0);
      try {
        await this.prisma.$transaction(async (tx) => {
          const invoice = await tx.invoice.create({
            data: {
              invoiceNo: await this.nextInvoiceNo(tx, dto.year),
              studentId,
              type: 'TUITION',
              periodMonth: dto.month,
              periodYear: dto.year,
              subtotal: total,
              discount: 0,
              total,
              status: 'UNPAID',
              dueDate,
              note: `Tuition ${dto.month}/${dto.year}`,
              createdBy: caller.id,
            },
          });
          await tx.invoiceItem.createMany({
            data: items.map((item) => ({ invoiceId: invoice.id, ...item })),
          });
        });
        created += 1;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          skippedExisting += 1;
          continue;
        }
        throw error;
      }
    }
    this.audit.record({
      event: 'tuition_generated',
      success: true,
      detail: `period:${dto.month}/${dto.year} created:${created} skipped:${skippedExisting}`,
    });
    return {
      month: dto.month,
      year: dto.year,
      created,
      skippedExisting,
      classesSkipped,
      dueDate,
    };
  }

  /** Revenue by month and channel over SUCCESS payments (plan 8). */
  async revenue(caller: AuthenticatedUser, from: Date, to: Date): Promise<Record<string, unknown>> {
    const windowEnd = new Date(to);
    windowEnd.setUTCHours(23, 59, 59, 999);
    const payments = await this.prisma.paymentTransaction.findMany({
      where: { status: 'SUCCESS', paidAt: { gte: from, lte: windowEnd } },
      select: { amount: true, gateway: true, paidAt: true },
    });
    const byBucket = new Map<
      string,
      { month: string; gateway: string; total: number; count: number }
    >();
    let grandTotal = 0;
    for (const payment of payments) {
      const paidAt = payment.paidAt ?? new Date(0);
      const month = `${paidAt.getUTCFullYear()}-${String(paidAt.getUTCMonth() + 1).padStart(2, '0')}`;
      const key = `${month}:${payment.gateway}`;
      const bucket = byBucket.get(key) ?? { month, gateway: payment.gateway, total: 0, count: 0 };
      bucket.total += payment.amount;
      bucket.count += 1;
      byBucket.set(key, bucket);
      grandTotal += payment.amount;
    }
    return {
      from,
      to,
      rows: [...byBucket.values()].sort((a, b) =>
        a.month === b.month ? a.gateway.localeCompare(b.gateway) : a.month.localeCompare(b.month),
      ),
      grandTotal,
    };
  }

  // ── Admin settings (matrix row 29): the two business keys the billing flows read ──

  async getSettings(): Promise<Record<string, unknown>> {
    const rows = await this.prisma.appSetting.findMany({
      where: { key: { in: ['tuition_rates', 'bank_account'] } },
    });
    const byKey = new Map(rows.map((row) => [row.key, row.value]));
    return {
      tuitionRates: byKey.get('tuition_rates') ?? {},
      bankAccount: byKey.get('bank_account') ?? null,
    };
  }

  /** Replaces the whole tuition_rates map; unknown class ids are rejected. */
  async updateTuitionRates(
    caller: AuthenticatedUser,
    rates: Array<{ classId: string; monthlyAmount: number }>,
  ): Promise<Record<string, unknown>> {
    const map: Record<string, number> = {};
    for (const rate of rates) {
      if (map[rate.classId] !== undefined) {
        throw new BadRequestException('Duplicate class id in rates');
      }
      map[rate.classId] = rate.monthlyAmount;
    }
    const classIds = Object.keys(map);
    if (classIds.length > 0) {
      const found = await this.prisma.class.count({ where: { id: { in: classIds } } });
      if (found !== classIds.length) {
        throw new BadRequestException('Unknown class id in rates');
      }
    }
    await this.prisma.appSetting.upsert({
      where: { key: 'tuition_rates' },
      update: { value: map, updatedBy: caller.id },
      create: { key: 'tuition_rates', value: map, updatedBy: caller.id },
    });
    this.audit.record({
      userId: caller.id,
      event: 'settings_updated',
      success: true,
      detail: `tuition_rates classes:${classIds.length}`,
    });
    return this.getSettings();
  }

  async updateBankAccount(
    caller: AuthenticatedUser,
    account: { bin: string; number: string; name: string; ownerType: 'BUSINESS' },
  ): Promise<Record<string, unknown>> {
    const value = {
      bin: account.bin,
      number: account.number,
      name: account.name,
      owner_type: account.ownerType,
    };
    await this.prisma.appSetting.upsert({
      where: { key: 'bank_account' },
      update: { value, updatedBy: caller.id },
      create: { key: 'bank_account', value, updatedBy: caller.id },
    });
    this.audit.record({
      userId: caller.id,
      event: 'settings_updated',
      success: true,
      detail: 'bank_account updated (owner_type BUSINESS)',
    });
    return this.getSettings();
  }

  /** Tuition close report for one period (matrix row 27): status totals + collected. */
  async tuitionReport(month: number, year: number): Promise<Record<string, unknown>> {
    const byStatus = await this.prisma.invoice.groupBy({
      by: ['status'],
      where: { type: 'TUITION', periodMonth: month, periodYear: year },
      _count: { _all: true },
      _sum: { total: true },
    });
    const collected = await this.prisma.paymentTransaction.aggregate({
      where: {
        status: 'SUCCESS',
        invoice: { type: 'TUITION', periodMonth: month, periodYear: year },
      },
      _sum: { amount: true },
    });
    return {
      month,
      year,
      byStatus: byStatus.map((row) => ({
        status: row.status,
        invoices: row._count._all,
        totalVnd: row._sum.total ?? 0,
      })),
      collectedVnd: collected._sum.amount ?? 0,
    };
  }

  // ── Discount codes ("khuyến mãi", matrix row 23) ─────────────────────────────

  async createDiscountCode(
    caller: AuthenticatedUser,
    dto: CreateDiscountCodeDto,
  ): Promise<Record<string, unknown>> {
    if ((dto.percentOff === undefined) === (dto.amountOff === undefined)) {
      throw new BadRequestException('Set exactly one of percentOff or amountOff');
    }
    if (dto.validUntil.getTime() <= dto.validFrom.getTime()) {
      throw new BadRequestException('validUntil must be after validFrom');
    }
    try {
      const row = await this.prisma.discountCode.create({
        data: {
          code: dto.code.toUpperCase(),
          description: dto.description,
          percentOff: dto.percentOff,
          amountOff: dto.amountOff,
          validFrom: dto.validFrom,
          validUntil: dto.validUntil,
        },
      });
      this.audit.record({
        userId: caller.id,
        event: 'discount_code_created',
        success: true,
        detail: `code:${row.code}`,
      });
      return this.serializeDiscountCode(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Discount code already exists');
      }
      throw error;
    }
  }

  async listDiscountCodes(page: number, limit: number): Promise<Record<string, unknown>> {
    const safeLimit = Math.min(limit, 100);
    const [total, items] = await this.prisma.$transaction([
      this.prisma.discountCode.count(),
      this.prisma.discountCode.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * safeLimit,
        take: safeLimit,
      }),
    ]);
    return {
      items: items.map((row) => this.serializeDiscountCode(row)),
      total,
      page,
      limit: safeLimit,
    };
  }

  async updateDiscountCode(
    caller: AuthenticatedUser,
    id: string,
    dto: UpdateDiscountCodeDto,
  ): Promise<Record<string, unknown>> {
    const existing = await this.prisma.discountCode.findUnique({ where: { id } });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    const row = await this.prisma.discountCode.update({
      where: { id },
      data: {
        ...(dto.description === undefined ? {} : { description: dto.description }),
        ...(dto.validUntil === undefined ? {} : { validUntil: dto.validUntil }),
        ...(dto.isActive === undefined ? {} : { isActive: dto.isActive }),
      },
    });
    this.audit.record({
      userId: caller.id,
      event: 'discount_code_updated',
      success: true,
      detail: `code:${row.code} active:${row.isActive}`,
    });
    return this.serializeDiscountCode(row);
  }

  /** Codes are config, not financial records — the invoice keeps its discount amount. */
  async deleteDiscountCode(
    caller: AuthenticatedUser,
    id: string,
  ): Promise<Record<string, unknown>> {
    const existing = await this.prisma.discountCode.findUnique({ where: { id } });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    await this.prisma.discountCode.delete({ where: { id } });
    this.audit.record({
      userId: caller.id,
      event: 'discount_code_deleted',
      success: true,
      detail: `code:${existing.code}`,
    });
    return { id, deleted: true };
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private async createV20TuitionInvoice(
    caller: AuthenticatedUser,
    dto: CreateInvoiceDto,
  ): Promise<Record<string, unknown>> {
    if (dto.classId === undefined || dto.period === undefined) {
      throw new BadRequestException('Both classId and period are required for class tuition');
    }
    if (dto.type !== undefined && dto.type !== 'TUITION') {
      throw new BadRequestException('Class-based invoices must have type TUITION');
    }
    if (
      dto.items !== undefined ||
      dto.discount !== undefined ||
      (dto.discountCode !== undefined && dto.discountCode !== '') ||
      dto.periodMonth !== undefined ||
      dto.periodYear !== undefined
    ) {
      throw new BadRequestException(
        'V20 tuition invoices derive pricing server-side and forbid client items, discounts, or periodMonth/periodYear',
      );
    }

    const override = this.resolveCreateOverride(
      caller,
      dto.adjustedBaseAmount,
      dto.priceOverrideReason,
    );
    const normalized = normalizeBillingPeriod(dto.period);
    const dueDate =
      dto.dueDate !== undefined ? parseInvoiceDueDate(dto.dueDate) : this.defaultDueDate();

    await this.scope.assertCanAccessClass(caller, dto.classId);
    await this.scope.assertCanAccessStudent(caller, dto.studentId);

    const profile = await this.prisma.studentProfile.findFirst({
      where: { id: dto.studentId, deletedAt: null },
      select: { id: true, status: true, user: { select: { id: true, email: true } } },
    });
    if (profile === null) {
      throw new NotFoundException('Not found');
    }

    const cls = await this.prisma.class.findUnique({
      where: { id: dto.classId },
      select: {
        id: true,
        name: true,
        defaultTuition: true,
        club: { select: { monthlyTuition: true } },
      },
    });
    if (cls === null) {
      throw new NotFoundException('Not found');
    }

    await this.assertStudentEnrolledInMonth(dto.studentId, dto.classId, normalized);

    const { baseAmount, tuitionRateId } = await this.resolveClassTuitionSource(
      this.prisma,
      cls,
      normalized.periodDate,
    );

    const existingInvoice = await this.prisma.invoice.findFirst({
      where: {
        studentId: dto.studentId,
        classId: dto.classId,
        period: normalized.periodDate,
        type: 'TUITION',
      },
      select: { id: true },
    });
    if (existingInvoice !== null) {
      throw new ConflictException(
        'A tuition invoice already exists for this student, class, and period',
      );
    }

    const approvedRelief = await this.prisma.tuitionRelief.findFirst({
      where: {
        studentId: dto.studentId,
        classId: dto.classId,
        period: normalized.periodDate,
        status: ReviewState.APPROVED,
      },
      select: { id: true, percent: true },
    });

    const pricing = computeTuitionPricing({
      baseAmount,
      adjustedBaseAmount: override.adjustedBaseAmount,
      reliefPercent: approvedRelief !== null ? Number(approvedRelief.percent) : 0,
    });
    const status = pricing.total === 0 ? 'WAIVED' : 'UNPAID';
    const note = dto.note?.trim() ?? `Tuition ${normalized.month}/${normalized.year} — ${cls.name}`;

    let created!: InvoiceLike;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        created = await this.prisma.$transaction(async (tx) => {
          const invoice = await tx.invoice.create({
            data: {
              invoiceNo: await this.nextInvoiceNo(tx, normalized.year),
              studentId: dto.studentId,
              type: 'TUITION',
              classId: dto.classId,
              period: normalized.periodDate,
              periodMonth: normalized.month,
              periodYear: normalized.year,
              tuitionRateId,
              reliefId: approvedRelief?.id ?? null,
              reliefPercent: pricing.reliefPercent,
              baseAmount: pricing.baseAmount,
              adjustedBaseAmount: pricing.adjustedBaseAmount,
              priceOverrideReason: override.priceOverrideReason,
              subtotal: pricing.subtotal,
              discount: pricing.discount,
              total: pricing.total,
              status,
              dueDate,
              note,
              createdBy: caller.id,
            },
            include: INVOICE_INCLUDE,
          });
          const item = await tx.invoiceItem.create({
            data: {
              invoiceId: invoice.id,
              description: `Tuition ${normalized.month}/${normalized.year} — ${cls.name}`,
              quantity: 1,
              unitAmount: pricing.subtotal,
              amount: pricing.subtotal,
            },
          });
          if (profile.user !== null) {
            const summary = `Invoice ${invoice.invoiceNo} (TUITION) issued — total ${invoice.total} VND, due ${formatUtcDate(dueDate)}`;
            await this.outbox.enqueueInApp(tx, {
              userId: profile.user.id,
              templateCode: 'invoice_issued',
              payload: { message: summary },
            });
            await this.outbox.enqueue(tx, {
              userId: profile.user.id,
              channel: 'EMAIL',
              templateCode: 'invoice_issued',
              payload: { message: summary, email: profile.user.email },
            });
          }
          return { ...invoice, items: [item] };
        });
        break;
      } catch (error) {
        if (isInvoiceNoUniqueError(error) && attempt < 4) {
          continue;
        }
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException(
            'A tuition invoice already exists for this student, class, and period',
          );
        }
        throw error;
      }
    }

    this.audit.record({
      userId: caller.id,
      event: 'invoice_created',
      success: true,
      detail: `invoice:${created.id} student:${dto.studentId} class:${dto.classId} period:${normalized.periodYmd} status:${created.status}`,
    });
    return this.serializeInvoice(created, true);
  }

  private async createLegacyManualInvoice(
    caller: AuthenticatedUser,
    dto: CreateInvoiceDto,
  ): Promise<Record<string, unknown>> {
    if (caller.role !== 'ADMIN') {
      throw new ForbiddenException('Only ADMIN can create manual line-item invoices');
    }
    if (dto.adjustedBaseAmount !== undefined || dto.priceOverrideReason !== undefined) {
      throw new BadRequestException(
        'adjustedBaseAmount and priceOverrideReason require classId and period',
      );
    }
    if (dto.type === undefined || dto.items === undefined || dto.items.length === 0) {
      throw new BadRequestException(
        'Manual invoices require type and items (or supply classId and period for tuition)',
      );
    }

    const profile = await this.prisma.studentProfile.findFirst({
      where: { id: dto.studentId, deletedAt: null },
      select: { id: true, status: true, user: { select: { id: true, email: true } } },
    });
    if (profile === null) {
      throw new NotFoundException('Not found');
    }
    if (dto.type === 'TUITION') {
      if (dto.periodMonth === undefined || dto.periodYear === undefined) {
        throw new BadRequestException('Tuition invoices need a billing period');
      }
    } else if (dto.periodMonth !== undefined || dto.periodYear !== undefined) {
      throw new BadRequestException('Only tuition invoices carry a billing period');
    }

    const subtotal = dto.items.reduce(
      (sum, item) => assertMoneyAmount(sum + assertMoneyAmount(item.quantity * item.unitAmount)),
      0,
    );
    let discount = dto.discount ?? 0;
    let appliedCode: string | null = null;
    if (dto.discountCode !== undefined && dto.discountCode !== '') {
      const codeDiscount = await this.resolveDiscountCode(dto.discountCode, subtotal);
      discount = assertMoneyAmount(discount + codeDiscount);
      appliedCode = dto.discountCode.toUpperCase();
    }
    if (discount > subtotal) {
      throw new BadRequestException('Discount cannot exceed the subtotal');
    }
    const dueDate = dto.dueDate === undefined ? this.defaultDueDate() : new Date(dto.dueDate);

    let created!: InvoiceLike;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        created = await this.prisma.$transaction(async (tx) => {
          const invoice = await tx.invoice.create({
            data: {
              invoiceNo: await this.nextInvoiceNo(tx, new Date().getUTCFullYear()),
              studentId: dto.studentId,
              type: dto.type!,
              periodMonth: dto.periodMonth,
              periodYear: dto.periodYear,
              subtotal,
              discount,
              total: subtotal - discount,
              status: 'UNPAID',
              dueDate,
              note: dto.note,
              createdBy: caller.id,
            },
          });
          await tx.invoiceItem.createMany({
            data: dto.items!.map((item) => ({
              invoiceId: invoice.id,
              description: item.description,
              quantity: item.quantity,
              unitAmount: item.unitAmount,
              amount: item.quantity * item.unitAmount,
            })),
          });
          if (profile.user) {
            const summary = `Invoice ${invoice.invoiceNo} (${dto.type}) issued — total ${invoice.total} VND, due ${dueDate.toISOString().slice(0, 10)}`;
            await this.outbox.enqueueInApp(tx, {
              userId: profile.user.id,
              templateCode: 'invoice_issued',
              payload: { message: summary },
            });
            await this.outbox.enqueue(tx, {
              userId: profile.user.id,
              channel: 'EMAIL',
              templateCode: 'invoice_issued',
              payload: { message: summary, email: profile.user.email },
            });
          }
          return invoice;
        });
        break;
      } catch (error) {
        if (isInvoiceNoUniqueError(error) && attempt < 4) {
          continue;
        }
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException(
            'A tuition invoice already exists for this student and period',
          );
        }
        throw error;
      }
    }
    this.audit.record({
      event: 'invoice_created',
      success: true,
      detail: `invoice:${created.id} student:${dto.studentId}${appliedCode === null ? '' : ` discount_code:${appliedCode}`}`,
    });
    return this.serializeInvoice(created, true);
  }

  private resolveCreateOverride(
    caller: AuthenticatedUser,
    adjustedBaseAmount: number | undefined,
    priceOverrideReason: string | undefined,
  ): { adjustedBaseAmount: number | null; priceOverrideReason: string | null } {
    if (adjustedBaseAmount === undefined && priceOverrideReason === undefined) {
      return { adjustedBaseAmount: null, priceOverrideReason: null };
    }
    if (caller.role !== 'ADMIN') {
      throw new ForbiddenException('Only ADMIN can override base tuition amount');
    }
    const reason = priceOverrideReason?.trim() ?? '';
    if (adjustedBaseAmount === undefined || reason === '') {
      throw new BadRequestException(
        'adjustedBaseAmount and priceOverrideReason must be provided together',
      );
    }
    return {
      adjustedBaseAmount: assertMoneyAmount(adjustedBaseAmount),
      priceOverrideReason: reason,
    };
  }

  private resolveUpdateOverride(
    dto: UpdateInvoiceDto,
    existingAdjustedBase: number | null,
  ): { adjustedBaseAmount: number | null; priceOverrideReason: string | null } | null {
    if (dto.adjustedBaseAmount === undefined && dto.priceOverrideReason === undefined) {
      return null;
    }
    if (dto.adjustedBaseAmount === null) {
      if (dto.priceOverrideReason !== undefined && dto.priceOverrideReason !== null) {
        throw new BadRequestException(
          'priceOverrideReason must be null or omitted when clearing adjustedBaseAmount',
        );
      }
      return { adjustedBaseAmount: null, priceOverrideReason: null };
    }
    if (dto.adjustedBaseAmount !== undefined) {
      const reason =
        typeof dto.priceOverrideReason === 'string' ? dto.priceOverrideReason.trim() : '';
      if (reason === '') {
        throw new BadRequestException(
          'adjustedBaseAmount and priceOverrideReason must be provided together',
        );
      }
      return {
        adjustedBaseAmount: assertMoneyAmount(dto.adjustedBaseAmount),
        priceOverrideReason: reason,
      };
    }
    if (dto.priceOverrideReason === null && existingAdjustedBase === null) {
      return { adjustedBaseAmount: null, priceOverrideReason: null };
    }
    throw new BadRequestException(
      'adjustedBaseAmount and priceOverrideReason must be provided together',
    );
  }

  private async resolveClassTuitionSource(
    db: Pick<PrismaService, 'tuitionRate'>,
    cls: {
      id: string;
      defaultTuition: number | null;
      club: { monthlyTuition: number | null } | null;
    },
    periodDate: Date,
  ): Promise<{ baseAmount: number; tuitionRateId: string | null }> {
    const activeRate = await db.tuitionRate.findFirst({
      where: { classId: cls.id, period: periodDate, status: ActivityState.ACTIVE },
      select: { id: true, amount: true },
    });
    if (activeRate !== null) {
      return { baseAmount: activeRate.amount, tuitionRateId: activeRate.id };
    }
    const fallback = cls.defaultTuition ?? cls.club?.monthlyTuition ?? null;
    if (fallback === null) {
      throw new ConflictException(
        'No active tuition rate or default tuition is configured for this class',
      );
    }
    return { baseAmount: fallback, tuitionRateId: null };
  }

  private async assertStudentEnrolledInMonth(
    studentId: string,
    classId: string,
    period: NormalizedBillingPeriod,
  ): Promise<void> {
    const enrollments = await this.prisma.enrollment.findMany({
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

  private async readTuitionExemptMinLevel(provinceId: string | null): Promise<number | null> {
    if (provinceId === null) {
      return null;
    }
    const setting = await this.prisma.systemSetting.findUnique({
      where: { provinceId_name: { provinceId, name: 'tuition_exempt_min_level' } },
      select: { value: true, status: true },
    });
    if (setting === null || setting.status !== ActivityState.ACTIVE) {
      return null;
    }
    if (typeof setting.value === 'number' && Number.isFinite(setting.value)) {
      return setting.value;
    }
    return null;
  }

  private buildInvoiceScopeWhere(
    callerId: string,
    scope: CallerScope,
  ): Prisma.InvoiceWhereInput | null {
    if (scope.level === 'ASSIGNED') {
      return null;
    }
    if (scope.level === 'SELF') {
      if (scope.studentIds.length === 0) {
        return null;
      }
      return { studentId: { in: scope.studentIds } };
    }
    if (scope.level === 'PROVINCE' && scope.provinceId === null) {
      return {};
    }
    const classWhere = buildStaffClassScopeWhere(callerId, scope);
    if (classWhere === null) {
      return null;
    }
    const studentWhere = this.scope.buildStudentWhere(callerId, scope);
    return {
      OR: [{ class: classWhere }, { classId: null, student: studentWhere }],
    };
  }

  private async loadAccessibleInvoice(
    caller: AuthenticatedUser,
    invoiceId: string,
    withItems: boolean,
  ): Promise<InvoiceLike> {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: { ...INVOICE_INCLUDE, ...(withItems ? { items: true } : {}) },
    });
    if (invoice === null) {
      throw new NotFoundException('Not found');
    }
    const callerScope = await this.scope.resolve(caller);
    if (callerScope.level === 'ASSIGNED') {
      // INSTRUCTOR never sees invoices (plan 7.4, AD-06).
      throw new NotFoundException('Not found');
    }
    if (callerScope.level === 'SELF') {
      if (!callerScope.studentIds.includes(invoice.studentId)) {
        throw new NotFoundException('Not found');
      }
      return invoice;
    }
    if (invoice.classId !== null) {
      await this.scope.assertCanAccessClass(caller, invoice.classId);
    } else {
      await this.scope.assertCanAccessStudent(caller, invoice.studentId);
    }
    return invoice;
  }

  private defaultDueDate(): Date {
    const due = new Date();
    due.setUTCDate(due.getUTCDate() + 14);
    return due;
  }

  private serializeInvoice(invoice: InvoiceLike, withItems = false): Record<string, unknown> {
    const period =
      invoice.period !== null && invoice.period !== undefined
        ? formatUtcDate(invoice.period)
        : null;
    const base: Record<string, unknown> = {
      id: invoice.id,
      invoiceNo: invoice.invoiceNo,
      code: invoice.invoiceNo,
      studentId: invoice.studentId,
      studentName: invoice.student?.fullName ?? null,
      studentCode: invoice.student?.studentCode ?? null,
      type: invoice.type,
      title: invoice.title ?? null,
      classId: invoice.classId ?? null,
      className: invoice.class?.name ?? null,
      period,
      periodMonth: invoice.periodMonth ?? null,
      periodYear: invoice.periodYear ?? null,
      tuitionRateId: invoice.tuitionRateId ?? null,
      reliefId: invoice.reliefId ?? null,
      reliefPercent:
        invoice.reliefPercent !== null && invoice.reliefPercent !== undefined
          ? Number(invoice.reliefPercent)
          : 0,
      baseAmount: invoice.baseAmount ?? invoice.subtotal,
      adjustedBaseAmount: invoice.adjustedBaseAmount ?? null,
      priceOverrideReason: invoice.priceOverrideReason ?? null,
      subtotal: invoice.subtotal,
      discount: invoice.discount,
      total: invoice.total,
      amount: invoice.total,
      status: invoice.status,
      dueDate: invoice.dueDate,
      issuedAt: invoice.issuedAt,
      issuedBy: invoice.createdBy,
      note: invoice.note ?? null,
    };
    return withItems
      ? {
          ...base,
          items: (invoice.items ?? []).map((item) => ({
            id: item.id,
            description: item.description,
            quantity: item.quantity,
            unitAmount: item.unitAmount,
            amount: item.amount,
          })),
        }
      : base;
  }

  /** Resolves a code to the extra discount it grants right now (400 when unusable). */
  private async resolveDiscountCode(code: string, subtotal: number): Promise<number> {
    const row = await this.prisma.discountCode.findUnique({ where: { code: code.toUpperCase() } });
    const now = new Date();
    if (
      row === null ||
      !row.isActive ||
      row.validFrom.getTime() > now.getTime() ||
      row.validUntil.getTime() < now.getTime()
    ) {
      throw new BadRequestException('Discount code is not valid');
    }
    return row.percentOff !== null && row.percentOff !== undefined
      ? Math.floor((subtotal * row.percentOff) / 100)
      : (row.amountOff ?? 0);
  }

  private serializeDiscountCode(row: {
    id: string;
    code: string;
    description: string | null;
    percentOff: number | null;
    amountOff: number | null;
    validFrom: Date;
    validUntil: Date;
    isActive: boolean;
  }): Record<string, unknown> {
    return {
      id: row.id,
      code: row.code,
      description: row.description,
      percentOff: row.percentOff,
      amountOff: row.amountOff,
      validFrom: row.validFrom,
      validUntil: row.validUntil,
      isActive: row.isActive,
    };
  }
}
