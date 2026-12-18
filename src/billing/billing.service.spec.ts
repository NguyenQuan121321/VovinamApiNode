import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ActivityState, Prisma } from '@prisma/client';
import { BillingService, type Tx } from './billing.service';
import { AuditService } from '../auth/audit/audit.service';
import type { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';

const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;
const student = {
  id: 'u-student',
  role: 'STUDENT',
  sessionId: 's',
  jti: 'j',
} as AuthenticatedUser;
const parent = { id: 'u-parent', role: 'PARENT', sessionId: 's', jti: 'j' } as AuthenticatedUser;

const invoice = {
  id: 'inv-1',
  invoiceNo: 'INV-2026-0001',
  studentId: 'sp-1',
  type: 'TUITION',
  refExamRegistrationId: null,
  periodMonth: 9,
  periodYear: 2026,
  subtotal: 500000,
  discount: 0,
  total: 500000,
  status: 'UNPAID',
  dueDate: new Date('2026-09-10'),
  issuedAt: new Date(),
  note: null,
  createdBy: 'admin-1',
  createdAt: new Date(),
  updatedAt: new Date(),
  items: [],
};

const exam = {
  code: 'EXAM-2026-03',
  title: 'Mid-term grading',
  feeAmount: 300000,
  examDate: new Date('2026-03-20'),
};

function makePrismaMock() {
  return {
    invoice: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(),
      groupBy: jest.fn(),
    },
    invoiceItem: { create: jest.fn(), createMany: jest.fn(), deleteMany: jest.fn() },
    studentProfile: { findFirst: jest.fn(), findMany: jest.fn() },
    parentStudentLink: { findMany: jest.fn(), findFirst: jest.fn() },
    appSetting: { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn() },
    systemSetting: { findUnique: jest.fn() },
    tuitionRate: { findFirst: jest.fn() },
    tuitionRelief: { findFirst: jest.fn(), findMany: jest.fn() },
    enrollment: { findMany: jest.fn() },
    paymentTransaction: { findMany: jest.fn(), aggregate: jest.fn(), count: jest.fn() },
    examCandidate: { count: jest.fn() },
    class: { count: jest.fn(), findUnique: jest.fn() },
    discountCode: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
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
  const outbox = {
    enqueue: jest.fn().mockResolvedValue({ id: 'notif-email' }),
    enqueueInApp: jest.fn().mockResolvedValue({ id: 'notif-inapp' }),
  };
  const scope = {
    resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: null }),
    assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
    assertCanAccessStudent: jest.fn().mockResolvedValue(undefined),
    buildStudentWhere: jest.fn().mockReturnValue({}),
  };
  const service = new BillingService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    outbox as never,
    scope as unknown as ScopeService,
  );
  return { service, auditRecord: audit.record as jest.Mock, outbox, scope };
}

describe('BillingService', () => {
  let prisma: PrismaMock;
  let service: BillingService;
  let auditRecord: jest.Mock;
  let scopeMock: {
    resolve: jest.Mock;
    assertCanAccessClass: jest.Mock;
    assertCanAccessStudent: jest.Mock;
    buildStudentWhere: jest.Mock;
  };

  beforeEach(() => {
    prisma = makePrismaMock();
    ({ service, auditRecord, scope: scopeMock } = makeService(prisma));
    prisma.invoice.findMany.mockResolvedValue([{ invoiceNo: 'INV-2026-0007' }]);
    prisma.invoice.create.mockImplementation(
      ({ data }: { data: { invoiceNo: string; total: number } }) =>
        Promise.resolve({
          ...invoice,
          invoiceNo: data.invoiceNo,
          total: data.total,
          status: 'UNPAID',
        }),
    );
  });

  describe('exam fee invoices (P3 flow, unchanged)', () => {
    it('issues a sequential invoice with one correct line item', async () => {
      const tx = prisma as unknown as Tx;
      const created = await service.createExamFeeInvoice(tx, {
        studentId: 'sp-1',
        exam,
        examRegistrationId: 'reg-1',
        createdBy: 'admin-1',
      });
      expect(created).toMatchObject({
        invoiceNo: 'INV-2026-0008',
        total: 300000,
        status: 'UNPAID',
      });
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'invoice_issued', success: true }),
      );
    });

    it('retries on a conflicting invoice_no and then succeeds', async () => {
      prisma.invoice.create
        .mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError('duplicate', {
            code: 'P2002',
            clientVersion: '6.12.0',
            meta: { target: ['invoice_no'] },
          }),
        )
        .mockResolvedValueOnce({
          id: 'inv-2',
          invoiceNo: 'INV-2026-0003',
          total: 5,
          status: 'UNPAID',
        });
      const created = await service.createExamFeeInvoice(prisma as unknown as Tx, {
        studentId: 'sp-1',
        exam,
        examRegistrationId: 'reg-1',
        createdBy: 'admin-1',
      });
      expect(created.invoiceNo).toBe('INV-2026-0003');
      expect(prisma.invoice.create).toHaveBeenCalledTimes(2);
    });
  });

  describe('list and detail (plan 7.4 scoping)', () => {
    it('admin sees everything, students only their own, parents only linked children', async () => {
      prisma.invoice.findMany.mockResolvedValue([invoice]);
      prisma.invoice.count.mockResolvedValue(1);

      await service.list(admin, { page: 1, limit: 20 });
      expect(prisma.invoice.findMany.mock.calls[0][0].where).toEqual({ AND: [{}] });

      scopeMock.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: null,
        personId: null,
        studentIds: ['sp-1'],
      });
      await service.list(student, { page: 1, limit: 20 });
      expect(prisma.invoice.findMany.mock.calls[1][0].where).toEqual({
        AND: [{ studentId: { in: ['sp-1'] } }],
      });

      scopeMock.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: null,
        personId: null,
        studentIds: [],
      });
      await expect(service.list(student, { page: 1, limit: 20 })).resolves.toMatchObject({
        items: [],
        total: 0,
      });

      scopeMock.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: null,
        personId: null,
        studentIds: ['sp-1', 'sp-2'],
      });
      await service.list(parent, { page: 1, limit: 20 });
      expect(prisma.invoice.findMany.mock.calls[2][0].where).toEqual({
        AND: [{ studentId: { in: ['sp-1', 'sp-2'] } }],
      });
    });

    it('guards detail through ownership and includes the items', async () => {
      prisma.invoice.findUnique.mockResolvedValue({ ...invoice, items: [{ id: 'it-1' }] });
      scopeMock.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: null,
        personId: null,
        studentIds: ['sp-1'],
      });
      const detail = await service.getById(student, 'inv-1');
      expect(detail).toMatchObject({ invoiceNo: 'INV-2026-0001' });
      expect(Array.isArray(detail.items)).toBe(true);

      scopeMock.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: null,
        personId: null,
        studentIds: [],
      });
      await expect(service.getById(student, 'inv-1')).rejects.toBeInstanceOf(NotFoundException);

      prisma.invoice.findUnique.mockResolvedValue(null);
      await expect(service.getById(student, 'missing')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('answers 404 for instructors (plan 7.4) and parents via verified links (plan 7.3)', async () => {
      const instructor = {
        id: 'u-inst',
        role: 'INSTRUCTOR',
        sessionId: 's',
        jti: 'j',
      } as AuthenticatedUser;
      prisma.invoice.findUnique.mockResolvedValue(invoice);
      scopeMock.resolve.mockResolvedValueOnce({
        level: 'ASSIGNED',
        provinceId: null,
        clubIds: [],
        classIds: [],
      });
      await expect(service.getById(instructor, 'inv-1')).rejects.toBeInstanceOf(NotFoundException);

      const linkedParent = {
        id: 'u-parent',
        role: 'PARENT',
        sessionId: 's',
        jti: 'j',
      } as AuthenticatedUser;
      scopeMock.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: null,
        personId: null,
        studentIds: ['sp-1'],
      });
      await expect(service.getById(linkedParent, 'inv-1')).resolves.toBeDefined();

      scopeMock.resolve.mockResolvedValueOnce({
        level: 'SELF',
        provinceId: null,
        personId: null,
        studentIds: [],
      });
      await expect(service.getById(linkedParent, 'inv-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('create (admin manual invoice)', () => {
    const dto = {
      studentId: 'sp-1',
      type: 'UNIFORM' as const,
      items: [{ description: 'Uniform', quantity: 2, unitAmount: 150000 }],
      discount: 50000,
    };

    it('computes totals, requires a period for tuition, and caps discounts', async () => {
      prisma.studentProfile.findFirst.mockResolvedValue({ id: 'sp-1', status: 'ACTIVE' });
      await expect(service.create(admin, { ...dto, type: 'TUITION' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(
        service.create(admin, { ...dto, periodMonth: 9, periodYear: 2026 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.create(admin, { ...dto, discount: 999999999 })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      prisma.invoice.create.mockResolvedValue({ ...invoice, total: 250000 });
      const created = await service.create(admin, dto);
      expect(created).toMatchObject({ total: 250000 });
      const data = prisma.invoice.create.mock.calls.at(-1)?.[0].data;
      expect(data).toMatchObject({ subtotal: 300000, discount: 50000, total: 250000 });
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'invoice_created', success: true }),
      );
    });

    it('404s unknown students', async () => {
      prisma.studentProfile.findFirst.mockResolvedValue(null);
      await expect(service.create(admin, dto)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('writes outbox rows atomically for students with an account (plan 7.6)', async () => {
      prisma.studentProfile.findFirst.mockResolvedValue({
        id: 'sp-1',
        status: 'ACTIVE',
        user: { id: 'u-student', email: 'student@example.com' },
      });
      prisma.invoice.create.mockResolvedValue({ ...invoice, total: 250000 });
      const { service: hooked, outbox } = makeService(prisma);
      await hooked.create(admin, dto);
      expect(outbox.enqueueInApp).toHaveBeenCalledWith(
        prisma,
        expect.objectContaining({ userId: 'u-student', templateCode: 'invoice_issued' }),
      );
      expect(outbox.enqueue).toHaveBeenCalledWith(
        prisma,
        expect.objectContaining({
          userId: 'u-student',
          channel: 'EMAIL',
          payload: expect.objectContaining({ email: 'student@example.com' }),
        }),
      );
    });

    it('skips notifications for profiles without a user account (no-account minors)', async () => {
      prisma.studentProfile.findFirst.mockResolvedValue({
        id: 'sp-1',
        status: 'ACTIVE',
        user: null,
      });
      prisma.invoice.create.mockResolvedValue({ ...invoice, total: 250000 });
      const { service: hooked, outbox } = makeService(prisma);
      await hooked.create(admin, dto);
      expect(outbox.enqueueInApp).not.toHaveBeenCalled();
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });
  });

  describe('discount codes on manual invoices', () => {
    const codeRow = {
      id: 'd-1',
      code: 'E2E10',
      description: '10% off',
      percentOff: 10,
      amountOff: null,
      validFrom: new Date('2026-01-01'),
      validUntil: new Date('2030-01-01'),
      isActive: true,
    };

    it('applies an active percent code at invoice creation and rejects unusable codes', async () => {
      prisma.studentProfile.findFirst.mockResolvedValue({
        id: 'sp-1',
        status: 'ACTIVE',
        user: null,
      });
      prisma.invoice.findMany.mockResolvedValue([{ invoiceNo: 'INV-2026-0009' }]);
      prisma.invoice.create.mockResolvedValue({ ...invoice, invoiceNo: 'INV-2026-0009' });
      prisma.discountCode.findUnique.mockResolvedValue(codeRow);

      await service.create(admin, {
        studentId: 'sp-1',
        type: 'UNIFORM',
        items: [{ description: 'Uniform', quantity: 1, unitAmount: 500000 }],
        discountCode: 'e2e10',
      });
      const created = prisma.invoice.create.mock.calls.at(-1)?.[0] as {
        data: { discount: number };
      };
      expect(created.data.discount).toBe(50000);

      prisma.discountCode.findUnique.mockResolvedValue({ ...codeRow, isActive: false });
      await expect(
        service.create(admin, {
          studentId: 'sp-1',
          type: 'OTHER',
          items: [{ description: 'X', quantity: 1, unitAmount: 100000 }],
          discountCode: 'E2E10',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.discountCode.findUnique.mockResolvedValue(null);
      await expect(
        service.create(admin, {
          studentId: 'sp-1',
          type: 'OTHER',
          items: [{ description: 'X', quantity: 1, unitAmount: 100000 }],
          discountCode: 'GHOST',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('V20-07 tuition invoice creation, batch, other-fees, update, and delete', () => {
    const master = {
      id: 'master-1',
      role: 'MASTER',
      sessionId: 's',
      jti: 'j',
    } as AuthenticatedUser;
    const classObj = {
      id: 'c-1',
      name: 'Cơ bản A1',
      defaultTuition: 400_000,
      club: { monthlyTuition: 350_000, ward: { provinceId: 'prov-1' } },
    };

    it('creates server-priced class TUITION invoice with approved relief and auto-WAIVED on 0 VND', async () => {
      prisma.studentProfile.findFirst.mockResolvedValue({
        id: 'sp-1',
        status: 'ACTIVE',
        user: null,
      });
      prisma.class.findUnique.mockResolvedValue(classObj);
      prisma.enrollment.findMany.mockResolvedValue([
        { enrolledAt: new Date('2026-10-01T00:00:00Z'), leftAt: null, cancelledAt: null },
      ]);
      prisma.tuitionRate.findFirst.mockResolvedValue({ id: 'tr-1', amount: 500_000 });
      prisma.invoice.findFirst.mockResolvedValue(null);
      prisma.tuitionRelief.findFirst.mockResolvedValue({
        id: 'rel-1',
        percent: new Prisma.Decimal(100),
      });
      prisma.invoiceItem.create.mockResolvedValue({
        id: 'item-1',
        description: 'Tuition 10/2026',
        quantity: 1,
        unitAmount: 500_000,
        amount: 500_000,
      });
      prisma.invoice.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...invoice, ...data, id: 'inv-v20' }),
      );

      const waived = await service.create(admin, {
        studentId: 'sp-1',
        classId: 'c-1',
        period: '2026-10-15',
      });
      expect(waived).toMatchObject({
        status: 'WAIVED',
        baseAmount: 500_000,
        reliefPercent: 100,
        discount: 500_000,
        total: 0,
      });

      // MASTER cannot override base amount
      await expect(
        service.create(master, {
          studentId: 'sp-1',
          classId: 'c-1',
          period: '2026-10',
          adjustedBaseAmount: 300_000,
          priceOverrideReason: 'Reason',
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // ADMIN must pair adjustedBaseAmount and priceOverrideReason
      await expect(
        service.create(admin, {
          studentId: 'sp-1',
          classId: 'c-1',
          period: '2026-10',
          adjustedBaseAmount: 300_000,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('runs batch tuition creation respecting system_settings.tuition_exempt_min_level', async () => {
      prisma.class.findUnique.mockResolvedValue(classObj);
      prisma.tuitionRate.findFirst.mockResolvedValue({ id: 'tr-1', amount: 500_000 });
      prisma.systemSetting.findUnique.mockResolvedValue({
        value: 6,
        status: ActivityState.ACTIVE,
      });
      prisma.enrollment.findMany.mockResolvedValue([
        {
          studentId: 'sp-1',
          enrolledAt: new Date('2026-10-01T00:00:00Z'),
          leftAt: null,
          cancelledAt: null,
          student: {
            id: 'sp-1',
            status: 'ACTIVE',
            deletedAt: null,
            currentBeltRank: { orderIndex: 2 },
            user: null,
          },
        },
        {
          studentId: 'sp-2',
          enrolledAt: new Date('2026-10-01T00:00:00Z'),
          leftAt: null,
          cancelledAt: null,
          student: {
            id: 'sp-2',
            status: 'ACTIVE',
            deletedAt: null,
            currentBeltRank: { orderIndex: 6 },
            user: null,
          },
        },
        {
          studentId: 'sp-3',
          enrolledAt: new Date('2026-10-01T00:00:00Z'),
          leftAt: null,
          cancelledAt: null,
          student: {
            id: 'sp-3',
            status: 'ACTIVE',
            deletedAt: null,
            currentBeltRank: { orderIndex: 1 },
            user: null,
          },
        },
      ]);
      prisma.invoice.findMany
        .mockResolvedValueOnce([{ studentId: 'sp-3' }])
        .mockResolvedValueOnce([{ invoiceNo: 'INV-2026-0010' }]);
      prisma.tuitionRelief.findMany.mockResolvedValue([
        { id: 'rel-1', studentId: 'sp-1', percent: new Prisma.Decimal(20) },
      ]);
      prisma.invoice.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...invoice, ...data, id: 'inv-batch-1' }),
      );

      const summary = await service.createBatch(admin, {
        classId: 'c-1',
        period: '2026-10',
        dueDate: '2026-10-10',
      });
      expect(summary).toMatchObject({
        createdCount: 1,
        waivedCount: 0,
        skippedExistingCount: 1,
        skippedBeltExemptCount: 1,
      });
      expect((summary.created as Array<Record<string, unknown>>)[0]).toMatchObject({
        studentId: 'sp-1',
        total: 400_000,
      });
    });

    it('creates other-fees invoices without tuition-period conflict or belt exemption', async () => {
      prisma.enrollment.findMany.mockResolvedValue([
        {
          studentId: 'sp-2',
          enrolledAt: new Date('2026-10-01T00:00:00Z'),
          leftAt: null,
          cancelledAt: null,
        },
      ]);
      prisma.studentProfile.findMany.mockResolvedValue([{ id: 'sp-2', user: null }]);
      prisma.invoice.findMany.mockResolvedValue([{ invoiceNo: 'INV-2026-0012' }]);
      prisma.invoice.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...invoice, ...data, id: 'inv-other-1' }),
      );

      const res = await service.createOtherFees(master, {
        title: 'Club Uniform 2026',
        feeType: 'UNIFORM',
        amount: 350_000,
        dueDate: '2026-12-25',
        classId: 'c-1',
        note: 'Size M',
      });
      expect(res).toMatchObject({ createdCount: 1, totalAmount: 350_000 });
    });

    it('blocks update and delete on PAID or pending-payment invoices and allows repricing UNPAID', async () => {
      const v20Invoice = {
        ...invoice,
        classId: 'c-1',
        period: new Date('2026-10-01T00:00:00Z'),
        baseAmount: 400_000,
        adjustedBaseAmount: null,
        priceOverrideReason: null,
        class: classObj,
        items: [],
      };
      prisma.invoice.findUnique
        .mockResolvedValueOnce({ ...v20Invoice, status: 'PAID' })
        .mockResolvedValueOnce({ ...v20Invoice, status: 'PAID' });
      await expect(
        service.update(admin, 'inv-1', { dueDate: '2026-10-20' }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.invoice.findUnique.mockResolvedValueOnce(v20Invoice).mockResolvedValueOnce(v20Invoice);
      prisma.paymentTransaction.count.mockResolvedValueOnce(1);
      await expect(
        service.update(admin, 'inv-1', { dueDate: '2026-10-20' }),
      ).rejects.toBeInstanceOf(ConflictException);

      // Reprice UNPAID with ADMIN override
      prisma.invoice.findUnique.mockResolvedValueOnce(v20Invoice).mockResolvedValueOnce(v20Invoice);
      prisma.paymentTransaction.count.mockResolvedValueOnce(0);
      prisma.enrollment.findMany.mockResolvedValue([
        { enrolledAt: new Date('2026-10-01T00:00:00Z'), leftAt: null, cancelledAt: null },
      ]);
      prisma.tuitionRate.findFirst.mockResolvedValue({ id: 'tr-1', amount: 500_000 });
      prisma.tuitionRelief.findFirst.mockResolvedValue({
        id: 'rel-1',
        percent: new Prisma.Decimal(10),
      });
      prisma.invoice.update.mockResolvedValue({ ...v20Invoice, subtotal: 300_000, total: 270_000 });
      await expect(
        service.update(admin, 'inv-1', {
          adjustedBaseAmount: 300_000,
          priceOverrideReason: 'Late start',
        }),
      ).resolves.toMatchObject({ total: 270_000 });

      // Delete blocked when payment exists, succeeds when clean
      prisma.invoice.findUnique.mockResolvedValueOnce(v20Invoice).mockResolvedValueOnce(v20Invoice);
      prisma.paymentTransaction.count.mockResolvedValueOnce(1);
      await expect(service.remove(admin, 'inv-1')).rejects.toBeInstanceOf(ConflictException);

      prisma.invoice.findUnique.mockResolvedValueOnce(v20Invoice).mockResolvedValueOnce(v20Invoice);
      prisma.paymentTransaction.count.mockResolvedValueOnce(0);
      prisma.examCandidate.count.mockResolvedValueOnce(0);
      prisma.invoice.delete.mockResolvedValue(v20Invoice);
      await expect(service.remove(admin, 'inv-1')).resolves.toEqual({ id: 'inv-1', deleted: true });
    });

    it('covers list filters, scope isolation, v20 create validations, batch explicit studentIds, other-fees validations, and update/delete edge guards', async () => {
      // List filters & WARD 0-ward empty
      prisma.invoice.findMany.mockResolvedValue([]);
      prisma.invoice.count.mockResolvedValue(0);
      await service.list(admin, {
        page: 1,
        limit: 20,
        status: 'UNPAID',
        type: 'TUITION',
        studentId: 'sp-1',
        classId: 'c-1',
        period: '2026-10',
        search: 'INV',
      });
      scopeMock.resolve.mockResolvedValueOnce({
        level: 'WARD',
        provinceId: 'prov-1',
        wardIds: [],
      });
      await expect(service.list(master, { page: 1, limit: 20 })).resolves.toMatchObject({
        items: [],
        total: 0,
      });

      // V20 create validation errors: missing period, wrong type, client items, duplicate invoice, missing enrollment, no tuition rate
      await expect(
        service.create(admin, { studentId: 'sp-1', classId: 'c-1' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.create(admin, {
          studentId: 'sp-1',
          classId: 'c-1',
          period: '2026-10',
          type: 'UNIFORM',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.create(admin, {
          studentId: 'sp-1',
          classId: 'c-1',
          period: '2026-10',
          items: [{ description: 'x', quantity: 1, unitAmount: 100 }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.studentProfile.findFirst.mockResolvedValue({
        id: 'sp-1',
        status: 'ACTIVE',
        user: { id: 'u-1', email: 's1@example.com' },
      });
      prisma.class.findUnique.mockResolvedValue({
        id: 'c-1',
        name: 'C1',
        defaultTuition: null,
        club: { monthlyTuition: null },
      });
      prisma.enrollment.findMany.mockResolvedValue([]);
      await expect(
        service.create(admin, { studentId: 'sp-1', classId: 'c-1', period: '2026-10' }),
      ).rejects.toBeInstanceOf(ConflictException);

      prisma.enrollment.findMany.mockResolvedValue([
        { enrolledAt: new Date('2026-10-01T00:00:00Z'), leftAt: null, cancelledAt: null },
      ]);
      prisma.tuitionRate.findFirst.mockResolvedValue(null);
      await expect(
        service.create(admin, { studentId: 'sp-1', classId: 'c-1', period: '2026-10' }),
      ).rejects.toBeInstanceOf(ConflictException);

      // Batch with explicit studentIds covering missing, inactive, not enrolled
      prisma.class.findUnique.mockResolvedValue(classObj);
      prisma.tuitionRate.findFirst.mockResolvedValue(null);
      prisma.systemSetting.findUnique.mockResolvedValue(null);
      prisma.enrollment.findMany.mockResolvedValue([]);
      prisma.studentProfile.findMany.mockResolvedValue([
        { id: 'sp-paused', status: 'PAUSED', deletedAt: null, currentBeltRank: null, user: null },
      ]);
      prisma.invoice.findMany.mockResolvedValue([]);
      prisma.tuitionRelief.findMany.mockResolvedValue([]);
      const batchSkipped = await service.createBatch(admin, {
        classId: 'c-1',
        period: '2026-10',
        dueDate: '2026-10-10',
        studentIds: ['sp-missing', 'sp-paused'],
      });
      expect(batchSkipped).toMatchObject({
        createdCount: 0,
        skippedOtherCount: 2,
      });

      // Other-fees validation branches
      await expect(
        service.createOtherFees(admin, {
          title: 'A',
          feeType: 'OTHER',
          amount: 1000,
          dueDate: '2026-12-25',
          classId: 'c-1',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.createOtherFees(admin, {
          title: 'Valid fee',
          feeType: 'OTHER',
          amount: 1000,
          dueDate: '2026-12-25',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      prisma.studentProfile.findMany.mockResolvedValue([]);
      await expect(
        service.createOtherFees(admin, {
          title: 'Valid fee',
          feeType: 'OTHER',
          amount: 1000,
          dueDate: '2026-12-25',
          studentIds: ['sp-1'],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Update edge branches: empty body 400, MASTER override 403, clearing override with null, non-tuition update
      await expect(service.update(admin, 'inv-1', {})).rejects.toBeInstanceOf(BadRequestException);
      const v20Inv = {
        ...invoice,
        classId: 'c-1',
        period: new Date('2026-10-01T00:00:00Z'),
        baseAmount: 400_000,
        adjustedBaseAmount: 300_000,
        priceOverrideReason: 'Old',
        class: classObj,
        items: [],
      };
      prisma.invoice.findUnique.mockResolvedValue(v20Inv);
      await expect(
        service.update(master, 'inv-1', { adjustedBaseAmount: null, priceOverrideReason: null }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      prisma.paymentTransaction.count.mockResolvedValue(0);
      prisma.enrollment.findMany.mockResolvedValue([
        { enrolledAt: new Date('2026-10-01T00:00:00Z'), leftAt: null, cancelledAt: null },
      ]);
      prisma.tuitionRate.findFirst.mockResolvedValue(null);
      prisma.tuitionRelief.findFirst.mockResolvedValue(null);
      prisma.invoice.update.mockResolvedValue({
        ...v20Inv,
        adjustedBaseAmount: null,
        priceOverrideReason: null,
        total: 400_000,
      });
      await expect(
        service.update(admin, 'inv-1', {
          adjustedBaseAmount: null,
          priceOverrideReason: null,
          note: null,
        }),
      ).resolves.toMatchObject({ total: 400_000 });

      // Non-tuition invoice allows dueDate/note update and rejects override
      prisma.invoice.findUnique.mockResolvedValue({ ...invoice, type: 'UNIFORM', classId: null });
      await expect(service.update(admin, 'inv-1', { reprice: true })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      prisma.invoice.update.mockResolvedValue({ ...invoice, type: 'UNIFORM', note: 'Updated' });
      await expect(
        service.update(admin, 'inv-1', { dueDate: '2026-10-25', note: 'Updated' }),
      ).resolves.toMatchObject({ note: 'Updated' });

      // Remove guards: non-UNPAID, examCandidate reference, PG18 23001 FK restrict
      prisma.invoice.findUnique.mockResolvedValue({ ...invoice, status: 'WAIVED' });
      await expect(service.remove(admin, 'inv-1')).rejects.toBeInstanceOf(ConflictException);

      prisma.invoice.findUnique.mockResolvedValue(invoice);
      prisma.paymentTransaction.count.mockResolvedValue(0);
      prisma.examCandidate.count.mockResolvedValue(1);
      await expect(service.remove(admin, 'inv-1')).rejects.toBeInstanceOf(ConflictException);

      prisma.examCandidate.count.mockResolvedValue(0);
      prisma.invoice.delete.mockRejectedValueOnce(
        new Prisma.PrismaClientUnknownRequestError('SQLSTATE 23001 restrict', {
          clientVersion: '6.12.0',
        }),
      );
      await expect(service.remove(admin, 'inv-1')).rejects.toBeInstanceOf(ConflictException);

      // v20 TUITION update with reprice:false updates dueDate/note without repricing items or allowing overrides
      prisma.invoice.findUnique.mockResolvedValue(v20Inv);
      prisma.paymentTransaction.count.mockResolvedValue(0);
      prisma.invoice.update.mockResolvedValue({ ...v20Inv, note: 'Keep price' });
      await expect(
        service.update(admin, 'inv-1', { reprice: false, note: 'Keep price' }),
      ).resolves.toMatchObject({ note: 'Keep price' });
      expect(prisma.invoice.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: { note: 'Keep price' } }),
      );
      await expect(
        service.update(admin, 'inv-1', {
          reprice: false,
          adjustedBaseAmount: 200_000,
          priceOverrideReason: 'Conflict',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      // blocking payment check includes DISPUTED
      prisma.paymentTransaction.count.mockResolvedValueOnce(1);
      await expect(service.update(admin, 'inv-1', { note: 'X' })).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.paymentTransaction.count).toHaveBeenLastCalledWith({
        where: { invoiceId: 'inv-1', status: { in: ['PENDING', 'SUCCESS', 'DISPUTED'] } },
      });

      // legacy manual invoice enforces student scope
      scopeMock.assertCanAccessStudent.mockRejectedValueOnce(new NotFoundException('Not found'));
      await expect(
        service.create(admin, {
          studentId: 'sp-foreign',
          type: 'OTHER',
          items: [{ description: 'Misc', quantity: 1, unitAmount: 10000 }],
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
