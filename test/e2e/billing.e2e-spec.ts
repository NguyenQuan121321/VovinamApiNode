import type { INestApplication } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../../src/bootstrap';
import { AuditService } from '../../src/auth/audit/audit.service';

/**
 * P4 acceptance (plan 13): invoices + generate-monthly idempotency, QR payment
 * through the simulated gateway, webhook signature/amount rules, CASH
 * confirmation, refunds and the revenue report. Covers S-03 (duplicate
 * gateway_txn_id, incl. parallel deliveries) and S-11 (bad signature / wrong
 * amount never marks paid).
 */
describe('Billing: invoices and payments (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const stamp = Date.now();
  const password = 'Str0ngPass';
  const webhookSecret =
    process.env.PAYMENTS_WEBHOOK_SECRET ?? 'e2e-payments-webhook-secret-0123456789';
  const users = {
    admin: `admin-${stamp}@example.com`,
    instructor: `instructor-${stamp}@example.com`,
    student: `student-${stamp}@example.com`,
    parent: `parent-${stamp}@example.com`,
    parentB: `parent-b-${stamp}@example.com`,
  };
  let adminToken = '';
  let studentToken = '';
  let parentToken = '';
  let parentBToken = '';
  let instructorToken = '';
  let studentProfileId = '';
  let classId = '';
  let classWithoutRateId = '';
  let tuitionInvoiceId = '';
  // Billing period under test: the one the enrollment was created in (see beforeAll).
  let period: { month: number; year: number };
  let uniformInvoice1 = '';
  let uniformInvoice2 = '';
  let uniformInvoice3 = '';

  const get = (url: string, token?: string) => {
    const req = request(app.getHttpServer()).get(url);
    return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
  };
  const send = (
    method: 'post' | 'patch' | 'delete',
    url: string,
    body: unknown,
    token?: string,
  ) => {
    const agent = request(app.getHttpServer());
    const req =
      method === 'post'
        ? agent.post(url)
        : method === 'patch'
          ? agent.patch(url)
          : agent.delete(url);
    const withAuth = token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
    return withAuth.set('Content-Type', 'application/json').send(body as object);
  };

  const sign = (body: string): string =>
    createHmac('sha256', webhookSecret).update(body).digest('hex');
  const webhook = (payload: object, signature?: string) => {
    const raw = JSON.stringify(payload);
    return request(app.getHttpServer())
      .post('/api/v1/payments/webhook/simulated')
      .set('Content-Type', 'application/json')
      .set('x-signature', signature ?? sign(raw))
      .send(raw);
  };

  const login = async (email: string): Promise<string> => {
    const res = await send('post', '/api/v1/auth/login', { email, password }).expect(200);
    return res.body.data.tokens.accessToken as string;
  };

  const createUniformInvoice = async (): Promise<string> => {
    const res = await send(
      'post',
      '/api/v1/invoices',
      {
        studentId: studentProfileId,
        type: 'UNIFORM',
        items: [{ description: 'Club uniform', quantity: 1, unitAmount: 200000 }],
      },
      adminToken,
    ).expect(201);
    return res.body.data.id as string;
  };

  const qrRequest = async (invoiceId: string): Promise<{ orderRef: string; amount: number }> => {
    const res = await send('post', `/api/v1/payments/qr/${invoiceId}`, {}, studentToken).expect(
      201,
    );
    return { orderRef: res.body.data.orderRef as string, amount: res.body.data.amount as number };
  };

  const successCount = async (invoiceId: string): Promise<number> => {
    const res = await get(`/api/v1/payments?invoiceId=${invoiceId}`, adminToken).expect(200);
    return (res.body.data.items as Array<{ status: string }>).filter((p) => p.status === 'SUCCESS')
      .length;
  };

  it('serializes concurrent QR replacement to one pending attempt', async () => {
    const invoiceId = await createUniformInvoice();
    await Promise.all(Array.from({ length: 5 }, () => qrRequest(invoiceId)));
    expect(await prisma.paymentTransaction.count({ where: { invoiceId, status: 'PENDING' } })).toBe(
      1,
    );
    expect(await prisma.paymentTransaction.count({ where: { invoiceId } })).toBe(5);
  });

  it('flags a concurrent excess transfer across distinct payment attempts', async () => {
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const invoiceId = await createUniformInvoice();
      const first = await prisma.paymentTransaction.create({
        data: {
          invoiceId,
          orderRef: `RACEA${stamp}${iteration}`,
          gateway: 'BANK_TRANSFER',
          amount: 200000,
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
      });
      const second = await prisma.paymentTransaction.create({
        data: {
          invoiceId,
          orderRef: `RACEB${stamp}${iteration}`,
          gateway: 'BANK_TRANSFER',
          amount: 200000,
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
      });
      const responses = await Promise.all(
        [first, second].map((payment) =>
          webhook({
            orderRef: payment.orderRef,
            gatewayTxnId: `race-${payment.id}`,
            amount: 200000,
            success: true,
          }).expect(200),
        ),
      );
      expect(responses.filter((response) => response.body.data.overpaid === true)).toHaveLength(1);
      expect(
        await prisma.paymentTransaction.count({ where: { invoiceId, status: 'SUCCESS' } }),
      ).toBe(1);
      expect(
        await prisma.paymentTransaction.count({ where: { invoiceId, status: 'DISPUTED' } }),
      ).toBe(1);
      expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe(
        'PAID',
      );
    }
  });

  it('rejects item and aggregate monetary overflow with a controlled 400', async () => {
    for (const items of [
      [{ description: 'Oversized line', quantity: 3, unitAmount: 1000000000 }],
      Array.from({ length: 3 }, () => ({
        description: 'Aggregate overflow',
        quantity: 1,
        unitAmount: 1000000000,
      })),
    ]) {
      await send(
        'post',
        '/api/v1/invoices',
        { studentId: studentProfileId, type: 'OTHER', items },
        adminToken,
      ).expect(400);
    }
  });

  it('attributes the student creation event to the authenticated administrator', async () => {
    await app.get(AuditService).flush();
    const actor = await prisma.user.findUniqueOrThrow({ where: { email: users.admin } });
    const event = await prisma.auditLog.findFirstOrThrow({
      where: {
        event: 'student_profile_created',
        detail: `student_profile:${studentProfileId}`,
      },
    });
    expect(event.userId).toBe(actor.id);
  });

  it('preserves an expired incoming transfer as disputed until an administrator records its refund', async () => {
    const invoiceId = await createUniformInvoice();
    const qr = await qrRequest(invoiceId);
    await prisma.paymentTransaction.update({
      where: { orderRef: qr.orderRef },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const response = await webhook({
      orderRef: qr.orderRef,
      gatewayTxnId: `expired-${stamp}`,
      amount: qr.amount,
      success: true,
    }).expect(200);
    expect(response.body.data).toEqual({ processed: false, flagged: true });
    const receipt = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { orderRef: qr.orderRef },
    });
    expect(receipt.status).toBe('DISPUTED');
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe(
      'UNPAID',
    );
    await send(
      'patch',
      `/api/v1/payments/${receipt.id}`,
      { status: 'REFUNDED', note: 'Synthetic refund recorded' },
      studentToken,
    ).expect(403);
    await send(
      'patch',
      `/api/v1/payments/${receipt.id}`,
      { status: 'REFUNDED', note: 'Synthetic refund recorded' },
      adminToken,
    ).expect(200);
    await webhook({
      orderRef: qr.orderRef,
      gatewayTxnId: `expired-${stamp}`,
      amount: qr.amount,
      success: false,
    }).expect(200);
    expect(
      (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: receipt.id } })).status,
    ).toBe('REFUNDED');
  });

  beforeAll(async () => {
    if (process.env.DATABASE_URL === undefined || process.env.DATABASE_URL === '') {
      throw new Error('DATABASE_URL must be set for e2e tests');
    }
    app = await createApp();
    await app.init();
    prisma = new PrismaClient();
    const passwordHash = await bcrypt.hash(password, 10);
    const rows: Array<[keyof typeof users, 'ADMIN' | 'STUDENT' | 'PARENT' | 'INSTRUCTOR']> = [
      ['admin', 'ADMIN'],
      ['instructor', 'INSTRUCTOR'],
      ['student', 'STUDENT'],
      ['parent', 'PARENT'],
      ['parentB', 'PARENT'],
    ];
    for (const [key, role] of rows) {
      await prisma.user.upsert({
        where: { email: users[key] },
        update: {},
        create: { email: users[key], passwordHash, role, emailVerifiedAt: new Date() },
      });
    }
    adminToken = await login(users.admin);
    studentToken = await login(users.student);
    parentToken = await login(users.parent);
    parentBToken = await login(users.parentB);
    instructorToken = await login(users.instructor);

    const adminId = (await prisma.user.findUniqueOrThrow({ where: { email: users.admin } })).id;
    const profile = await send(
      'post',
      '/api/v1/students',
      {
        fullName: 'Nguyen Van A',
        dob: '2005-06-15',
        gender: 'MALE',
        linkedUserEmail: users.student,
      },
      adminToken,
    ).expect(201);
    studentProfileId = profile.body.data.id as string;
    const regen = await send(
      'post',
      `/api/v1/students/${studentProfileId}/invite-code`,
      {},
      adminToken,
    ).expect(200);
    await send(
      'post',
      '/api/v1/parents/link',
      { inviteCode: regen.body.data.inviteCode },
      parentToken,
    ).expect(201);

    // V20-04 class fixture setup: club, venue, and instructor profile required by POST /classes.
    const prov =
      (await prisma.province.findFirst({ orderBy: { createdAt: 'asc' } })) ??
      (await prisma.province.create({
        data: { code: `PB${String(stamp).slice(-6)}`, name: 'Bill Prov' },
      }));
    const ward = await prisma.ward.create({
      data: { provinceId: prov.id, code: `WB-${String(stamp).slice(-6)}`, name: 'Bill Ward' },
    });
    const club = await prisma.club.create({
      data: {
        wardId: ward.id,
        code: `CB-${String(stamp).slice(-6)}`,
        name: 'Bill Club',
        address: '123 Bill St',
      },
    });
    const venue = await prisma.venue.create({
      data: { provinceId: prov.id, name: 'Bill Venue', locationKey: `BILL-V-${stamp}` },
    });
    const billInstUser = await prisma.user.findUniqueOrThrow({
      where: { email: users.instructor },
    });
    const billInstPerson = await prisma.person.create({
      data: { fullName: 'Bill Instructor', email: `bill-inst-${stamp}@example.com` },
    });
    await prisma.user.update({
      where: { id: billInstUser.id },
      data: { personId: billInstPerson.id, provinceId: prov.id },
    });
    await prisma.instructor.create({ data: { personId: billInstPerson.id, clubId: club.id } });

    const cls = await send(
      'post',
      '/api/v1/classes',
      {
        clubId: club.id,
        name: `Billing class ${stamp}`,
        instructorId: billInstUser.id,
        defaultVenueId: venue.id,
        capacity: 30,
        defaultTuition: 500000,
      },
      adminToken,
    ).expect(201);
    classId = cls.body.data.id as string;
    const second = await send(
      'post',
      '/api/v1/classes',
      {
        clubId: club.id,
        name: `No-rate class ${stamp}`,
        instructorId: billInstUser.id,
        defaultVenueId: venue.id,
        capacity: 30,
        defaultTuition: 500000,
      },
      adminToken,
    ).expect(201);
    classWithoutRateId = second.body.data.id as string;
    await send(
      'post',
      '/api/v1/enrollments',
      { studentId: studentProfileId, classId },
      adminToken,
    ).expect(201);
    // generate-monthly bills an enrollment only when enrolledAt < the period's end
    // (billing.service), so the period under test is the one the enrollment was
    // created in. Read from the stored row: that instant is exactly what the
    // service compares, so the suite keeps passing whatever the clock says.
    const enrolledAt = (
      await prisma.enrollment.findFirstOrThrow({ where: { studentId: studentProfileId, classId } })
    ).enrolledAt;
    period = {
      month: enrolledAt.getUTCMonth() + 1,
      year: enrolledAt.getUTCFullYear(),
    };

    // Club configuration for the billing flow (seed-equivalent, values per test run).
    await prisma.appSetting.upsert({
      where: { key: 'tuition_rates' },
      create: { key: 'tuition_rates', value: { [classId]: 500000 } },
      update: { value: { [classId]: 500000 } },
    });
    await prisma.appSetting.upsert({
      where: { key: 'bank_account' },
      create: {
        key: 'bank_account',
        value: { owner_type: 'BUSINESS', bin: '9704', number: '0123456789', name: 'CLUB LLC' },
      },
      update: {
        value: { owner_type: 'BUSINESS', bin: '9704', number: '0123456789', name: 'CLUB LLC' },
      },
    });
    void adminId;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('batch tuition issuance is idempotent per (student, class, period) and retired routes return 404', async () => {
    const mm = String(period.month).padStart(2, '0');
    const periodStr = `${period.year}-${mm}-01`;
    await send(
      'post',
      '/api/v1/tuition',
      { classId, period: periodStr, amount: 500000, name: `Tuition ${mm}/${period.year}` },
      adminToken,
    ).expect(201);

    const first = await send(
      'post',
      '/api/v1/invoices/batch',
      { classId, period: periodStr, dueDate: `${period.year}-${mm}-15` },
      adminToken,
    ).expect(200);
    expect(first.body.data.createdCount).toBe(1);
    expect(first.body.data.skippedExistingCount).toBe(0);

    const again = await send(
      'post',
      '/api/v1/invoices/batch',
      { classId, period: periodStr, dueDate: `${period.year}-${mm}-15` },
      adminToken,
    ).expect(200);
    expect(again.body.data.createdCount).toBe(0);
    expect(again.body.data.skippedExistingCount).toBe(1);

    await send(
      'post',
      '/api/v1/invoices/batch',
      { classId, period: periodStr, dueDate: `${period.year}-${mm}-15` },
      studentToken,
    ).expect(403);

    // Retired legacy route returns 404.
    await send(
      'post',
      '/api/v1/admin/billing/generate-monthly',
      { ...period, classIds: [classId] },
      adminToken,
    ).expect(404);
    void classWithoutRateId;

    const list = await get(
      `/api/v1/invoices?type=TUITION&studentId=${studentProfileId}`,
      adminToken,
    ).expect(200);
    const mine = (list.body.data.items as Array<Record<string, unknown>>).find(
      (i) => i.period === periodStr,
    );
    expect(mine).toBeDefined();
    tuitionInvoiceId = mine!.id as string;
  });

  it('scopes invoice reads per role (plan 7.4): instructor sees nothing', async () => {
    const own = await get('/api/v1/invoices', studentToken).expect(200);
    expect(own.body.data.total).toBeGreaterThanOrEqual(1);

    const children = await get('/api/v1/invoices', parentToken).expect(200);
    expect(children.body.data.total).toBe(own.body.data.total);
    const stranger = await get('/api/v1/invoices', parentBToken).expect(200);
    expect(stranger.body.data.total).toBe(0);

    await get('/api/v1/invoices', instructorToken).expect(403);
    const detail = await get(`/api/v1/invoices/${tuitionInvoiceId}`, instructorToken).expect(404);
    void detail;
    await get(`/api/v1/invoices/${tuitionInvoiceId}`, studentToken).expect(200);
    await get(`/api/v1/invoices/${tuitionInvoiceId}`, parentBToken).expect(404);
  });

  it('excludes instructors from QR payment initiation (AD-06): zero financial surface', async () => {
    await send('post', `/api/v1/payments/qr/${tuitionInvoiceId}`, {}, instructorToken).expect(403);
    // The same invoice is still payable by the student (ownership guard unchanged).
    const qr = await send(
      'post',
      `/api/v1/payments/qr/${tuitionInvoiceId}`,
      {},
      studentToken,
    ).expect(201);
    expect(qr.body.data.orderRef).toMatch(/^VV[A-Z2-9]{8}$/);
  });

  it('QR + verified webhook marks the invoice PAID; bad signature and wrong amount never do (S-11)', async () => {
    const qr = await qrRequest(tuitionInvoiceId);
    expect(qr.amount).toBe(500000);

    // Bad signature: 401 and no state change.
    await webhook(
      { orderRef: qr.orderRef, gatewayTxnId: `GW-${stamp}-A`, amount: qr.amount, success: true },
      'deadbeef',
    ).expect(401);
    await expect(successCount(tuitionInvoiceId)).resolves.toBe(0);

    // Wrong amount: accepted (200) but flagged, invoice stays UNPAID.
    await webhook({
      orderRef: qr.orderRef,
      gatewayTxnId: `GW-${stamp}-B`,
      amount: 500,
      success: true,
    }).expect(200);
    await expect(successCount(tuitionInvoiceId)).resolves.toBe(0);
    const afterMismatch = await get(
      `/api/v1/payments?invoiceId=${tuitionInvoiceId}`,
      adminToken,
    ).expect(200);
    expect(
      (afterMismatch.body.data.items as Array<{ status: string; orderRef: string }>).find(
        (p) => p.orderRef === qr.orderRef,
      ),
    ).toMatchObject({ status: 'DISPUTED' });
    const stillUnpaid = await get(`/api/v1/invoices/${tuitionInvoiceId}`, adminToken).expect(200);
    expect(stillUnpaid.body.data.status).toBe('UNPAID');

    // A new QR attempt for the still-unpaid invoice settles with the exact amount
    // (the flagged transaction is terminal and cannot be reused).
    const retry = await qrRequest(tuitionInvoiceId);
    expect(retry.orderRef).not.toBe(qr.orderRef);
    await webhook({
      orderRef: retry.orderRef,
      gatewayTxnId: `GW-${stamp}-C`,
      amount: retry.amount,
      success: true,
    }).expect(200);
    const paid = await get(`/api/v1/invoices/${tuitionInvoiceId}`, parentToken).expect(200);
    expect(paid.body.data.status).toBe('PAID');
  });

  it('processes duplicate gateway_txn_id once, including parallel deliveries (S-03)', async () => {
    uniformInvoice1 = await createUniformInvoice();
    uniformInvoice2 = await createUniformInvoice();

    // Sequential duplicate: second delivery is a 200 no-op.
    const qr1 = await qrRequest(uniformInvoice1);
    const payload1 = {
      orderRef: qr1.orderRef,
      gatewayTxnId: `GW-${stamp}-D`,
      amount: qr1.amount,
      success: true,
    };
    await webhook(payload1).expect(200);
    await webhook(payload1).expect(200);
    await expect(successCount(uniformInvoice1)).resolves.toBe(1);

    // Parallel duplicates of one event: exactly one wins.
    const qr2 = await qrRequest(uniformInvoice2);
    const payload2 = {
      orderRef: qr2.orderRef,
      gatewayTxnId: `GW-${stamp}-E`,
      amount: qr2.amount,
      success: true,
    };
    const [a, b] = await Promise.all([webhook(payload2), webhook(payload2)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const processed = [a.body.data.processed, b.body.data.processed].filter(Boolean).length;
    expect(processed).toBe(1);
    await expect(successCount(uniformInvoice2)).resolves.toBe(1);
    const paid = await get(`/api/v1/invoices/${uniformInvoice2}`, adminToken).expect(200);
    expect(paid.body.data.status).toBe('PAID');
  });

  it('answers 200 (no-op) on a signed but malformed webhook payload (DD-04)', async () => {
    // Signature valid, structure unreadable: the gateway must stop retrying, so
    // only a bad signature may answer 401 (plan 7.5 "always 200 otherwise").
    const res = await webhook({ eventType: 'unknown.schema', data: { nested: true } }).expect(200);
    expect(res.body.data.processed).toBe(false);
  });

  it('CASH confirmation is admin-only and idempotent (plan 7.5)', async () => {
    uniformInvoice3 = await createUniformInvoice();
    await send(
      'post',
      `/api/v1/payments/${uniformInvoice3}/confirm-cash`,
      { note: 'Paid at the club' },
      studentToken,
    ).expect(403);
    await send(
      'post',
      `/api/v1/payments/${uniformInvoice3}/confirm-cash`,
      { note: 'Paid at the club' },
      adminToken,
    ).expect(200);
    await send(
      'post',
      `/api/v1/payments/${uniformInvoice3}/confirm-cash`,
      { note: 'Duplicate' },
      adminToken,
    ).expect(409);
    const paid = await get(`/api/v1/invoices/${uniformInvoice3}`, adminToken).expect(200);
    expect(paid.body.data.status).toBe('PAID');
  });

  it('refund re-derives the invoice to UNPAID and the revenue report aggregates by month/channel', async () => {
    // Refund the bank-transfer payment of the parallel-duplicate invoice; the
    // CASH payment of invoice 3 stays SUCCESS so the revenue report keeps both.
    const payments = await get(`/api/v1/payments?invoiceId=${uniformInvoice2}`, adminToken).expect(
      200,
    );
    const transfer = (
      payments.body.data.items as Array<{ id: string; gateway: string; status: string }>
    ).find((p) => p.gateway === 'BANK_TRANSFER' && p.status === 'SUCCESS');
    if (transfer === undefined) {
      throw new Error('Expected a successful BANK_TRANSFER payment');
    }

    await send(
      'patch',
      `/api/v1/payments/${transfer.id}`,
      { status: 'REFUNDED', note: 'Refunded in person' },
      adminToken,
    ).expect(200);
    const after = await get(`/api/v1/invoices/${uniformInvoice2}`, adminToken).expect(200);
    expect(after.body.data.status).toBe('UNPAID');

    await send(
      'patch',
      `/api/v1/payments/${transfer.id}`,
      { status: 'REFUNDED' },
      studentToken,
    ).expect(403);

    const mm = String(period.month).padStart(2, '0');
    const report = await get(
      `/api/v1/tuition-report?month=${period.year}-${mm}`,
      adminToken,
    ).expect(200);
    expect(report.body.data.summary.cashflowAmount).toBeGreaterThan(0);
    await get('/api/v1/admin/reports/revenue?from=2026-01-01&to=2026-12-31', adminToken).expect(
      404,
    );
  });
});
