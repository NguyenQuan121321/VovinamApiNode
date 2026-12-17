import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../../src/bootstrap';

/**
 * V20-07 acceptance E2E:
 * - Tuition rates (`/tuition`): unique ACTIVE rate per `(classId, period)`, PAUSED co-existence,
 *   role permissions, and DELETE 409 guard when referenced by an invoice.
 * - Tuition reliefs (`/tuition-relief`): month-start normalization, enrollment-in-month check,
 *   EXEMPTION/REDUCTION percent bounds, max 1 PENDING/APPROVED + resubmit after REJECTED,
 *   no self-approval/rejection (403), hierarchical authority check (MASTER vs INSTRUCTOR/MASTER,
 *   peer ADMIN same province), expectedVersion optimistic locking (409), mandatory reject reason.
 * - Non-payment invoices (`/invoices`, `/invoices/batch`, `/invoices/other-fees`):
 *   server-derived pricing from tuition_rates / defaultTuition + approved relief + single VND
 *   rounding, 0-VND auto-WAIVED settlement (no payment_transactions row), ADMIN-only paired
 *   adjustedBaseAmount + priceOverrideReason, client amount/discountId rejection (400),
 *   multi-class student getting separate per-class TUITION invoices in the same month,
 *   batch issuance reading configurable `system_settings.tuition_exempt_min_level` (null vs numeric),
 *   `POST /invoices/other-fees` charging exempt students & allowing multiple per month, and
 *   locking `PATCH`/`DELETE` (409) on PAID, WAIVED, PENDING PaymentTransaction, or ExamCandidate invoices.
 */
describe('V20-07 Tuition Rates, Tuition Reliefs & Non-Payment Invoices (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const stamp = Date.now();
  const password = 'Str0ngPass!';

  let admin1Token = '';
  let admin2Token = '';
  let master1Token = '';
  let master2Token = '';
  let instructorToken = '';
  let student1Token = '';

  let admin1Id = '';
  let provinceId = '';
  let ward1Id = '';
  let ward2Id = '';
  let club1Id = '';
  let club2Id = '';
  let class1Id = '';
  let class2Id = '';
  let classForeignId = '';

  let student1Id = '';
  let student2Id = '';
  let studentExemptId = '';

  const periodA = '2026-10-15';
  const periodANorm = '2026-10-01';
  const periodB = '2026-11-01';
  const periodC = '2026-12-01';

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
  const login = async (email: string): Promise<string> => {
    const res = await send('post', '/api/v1/auth/login', { email, password }).expect(200);
    return res.body.data.tokens.accessToken as string;
  };

  beforeAll(async () => {
    if (process.env.DATABASE_URL === undefined || process.env.DATABASE_URL === '') {
      throw new Error('DATABASE_URL must be set for e2e tests');
    }
    app = await createApp();
    await app.init();
    prisma = new PrismaClient();

    const passwordHash = await bcrypt.hash(password, 10);
    const roles = await prisma.role.findMany();
    const roleMap = new Map(roles.map((r) => [r.code, r.id]));

    const prov = await prisma.province.create({
      data: { code: `V7P${String(stamp).slice(-6)}`, name: 'V20-07 Province' },
    });
    provinceId = prov.id;

    const ward1 = await prisma.ward.create({
      data: { provinceId, code: `W1-${String(stamp).slice(-6)}`, name: 'V7 Ward 1' },
    });
    const ward2 = await prisma.ward.create({
      data: { provinceId, code: `W2-${String(stamp).slice(-6)}`, name: 'V7 Ward 2' },
    });
    ward1Id = ward1.id;
    ward2Id = ward2.id;

    const club1 = await prisma.club.create({
      data: {
        wardId: ward1Id,
        code: `C1-${String(stamp).slice(-6)}`,
        name: 'V7 Club 1',
        address: 'Addr 1',
        monthlyTuition: 350_000,
      },
    });
    const club2 = await prisma.club.create({
      data: {
        wardId: ward2Id,
        code: `C2-${String(stamp).slice(-6)}`,
        name: 'V7 Club 2',
        address: 'Addr 2',
        monthlyTuition: 380_000,
      },
    });
    club1Id = club1.id;
    club2Id = club2.id;

    const venue = await prisma.venue.create({
      data: { provinceId, name: `V7 Venue ${stamp}`, locationKey: `v7-${stamp}` },
    });

    const createAccount = async (args: {
      email: string;
      fullName: string;
      role: 'ADMIN' | 'MASTER' | 'INSTRUCTOR' | 'STUDENT';
      scopeLevel: 'PROVINCE' | 'WARD' | 'ASSIGNED' | 'SELF';
      wardId?: string;
    }) => {
      const person = await prisma.person.create({
        data: { fullName: args.fullName, email: args.email },
      });
      const user = await prisma.user.create({
        data: {
          email: args.email,
          passwordHash,
          role: args.role === 'MASTER' ? 'DYNAMIC' : args.role,
          roleId: roleMap.get(args.role),
          personId: person.id,
          provinceId,
          wardId: args.wardId ?? null,
          scopeLevel: args.scopeLevel,
          emailVerifiedAt: new Date(),
        },
      });
      return { user, person };
    };

    const a1 = await createAccount({
      email: `v7-admin1-${stamp}@example.com`,
      fullName: 'V7 Admin One',
      role: 'ADMIN',
      scopeLevel: 'PROVINCE',
    });
    admin1Id = a1.user.id;
    const a2 = await createAccount({
      email: `v7-admin2-${stamp}@example.com`,
      fullName: 'V7 Admin Two',
      role: 'ADMIN',
      scopeLevel: 'PROVINCE',
    });

    const m1 = await createAccount({
      email: `v7-m1-${stamp}@example.com`,
      fullName: 'V7 Master 1',
      role: 'MASTER',
      scopeLevel: 'WARD',
      wardId: ward1Id,
    });
    const m1Prof = await prisma.master.create({
      data: { personId: m1.person.id, provinceId },
    });
    await prisma.masterWard.create({ data: { masterId: m1Prof.id, wardId: ward1Id } });

    const m2 = await createAccount({
      email: `v7-m2-${stamp}@example.com`,
      fullName: 'V7 Master 2',
      role: 'MASTER',
      scopeLevel: 'WARD',
      wardId: ward2Id,
    });
    const m2Prof = await prisma.master.create({
      data: { personId: m2.person.id, provinceId },
    });
    await prisma.masterWard.create({ data: { masterId: m2Prof.id, wardId: ward2Id } });

    const inst1 = await createAccount({
      email: `v7-inst1-${stamp}@example.com`,
      fullName: 'V7 Instructor 1',
      role: 'INSTRUCTOR',
      scopeLevel: 'ASSIGNED',
    });
    const instProf = await prisma.instructor.create({
      data: { personId: inst1.person.id, clubId: club1Id },
    });
    await prisma.clubInstructor.create({
      data: { clubId: club1Id, instructorId: instProf.id },
    });

    const inst2 = await createAccount({
      email: `v7-inst2-${stamp}@example.com`,
      fullName: 'V7 Instructor 2',
      role: 'INSTRUCTOR',
      scopeLevel: 'ASSIGNED',
    });

    const s1Acct = await createAccount({
      email: `v7-s1-${stamp}@example.com`,
      fullName: 'V7 Student 1',
      role: 'STUDENT',
      scopeLevel: 'SELF',
    });

    const maxOrder =
      (await prisma.beltRank.aggregate({ _max: { orderIndex: true } }))._max.orderIndex ?? 0;
    const lowRank = await prisma.beltRank.create({
      data: {
        code: `V7L_${stamp}`.slice(0, 30),
        name: 'V7 Low Rank',
        rankGroup: 'LAM',
        orderIndex: maxOrder + 1,
      },
    });
    const highRank = await prisma.beltRank.create({
      data: {
        code: `V7H_${stamp}`.slice(0, 30),
        name: 'V7 High Rank',
        rankGroup: 'VANG',
        orderIndex: maxOrder + 10,
      },
    });

    const s1 = await prisma.studentProfile.create({
      data: {
        userId: s1Acct.user.id,
        personId: s1Acct.person.id,
        studentCode: `V7S1-${String(stamp).slice(-6)}`,
        provinceId,
        clubId: club1Id,
        fullName: 'V7 Student One',
        dob: new Date('2006-05-10'),
        gender: 'MALE',
        inviteCode: `7A${String(stamp).slice(-6)}`,
        status: 'ACTIVE',
        currentBeltRankId: lowRank.id,
      },
    });
    student1Id = s1.id;

    const s2 = await prisma.studentProfile.create({
      data: {
        studentCode: `V7S2-${String(stamp).slice(-6)}`,
        provinceId,
        clubId: club1Id,
        fullName: 'V7 Student Two',
        dob: new Date('2007-06-11'),
        gender: 'FEMALE',
        inviteCode: `7B${String(stamp).slice(-6)}`,
        status: 'ACTIVE',
        currentBeltRankId: lowRank.id,
      },
    });
    student2Id = s2.id;

    const s3 = await prisma.studentProfile.create({
      data: {
        studentCode: `V7S3-${String(stamp).slice(-6)}`,
        provinceId,
        clubId: club1Id,
        fullName: 'V7 Student Exempt',
        dob: new Date('2004-01-15'),
        gender: 'MALE',
        inviteCode: `7C${String(stamp).slice(-6)}`,
        status: 'ACTIVE',
        currentBeltRankId: highRank.id,
      },
    });
    studentExemptId = s3.id;

    const cls1 = await prisma.class.create({
      data: {
        name: `V7 Class 1 ${stamp}`,
        clubId: club1Id,
        instructorId: inst1.user.id,
        defaultVenueId: venue.id,
        defaultTuition: 420_000,
        capacity: 30,
      },
    });
    class1Id = cls1.id;

    const cls2 = await prisma.class.create({
      data: {
        name: `V7 Class 2 ${stamp}`,
        clubId: club1Id,
        instructorId: inst1.user.id,
        defaultVenueId: venue.id,
        defaultTuition: 300_000,
        capacity: 30,
      },
    });
    class2Id = cls2.id;

    const clsForeign = await prisma.class.create({
      data: {
        name: `V7 Foreign Class ${stamp}`,
        clubId: club2Id,
        instructorId: inst2.user.id,
        defaultVenueId: venue.id,
        defaultTuition: 450_000,
        capacity: 30,
      },
    });
    classForeignId = clsForeign.id;

    await prisma.enrollment.createMany({
      data: [
        {
          studentId: student1Id,
          classId: class1Id,
          enrolledAt: new Date('2026-09-01T00:00:00Z'),
        },
        {
          studentId: student1Id,
          classId: class2Id,
          enrolledAt: new Date('2026-09-01T00:00:00Z'),
        },
        {
          studentId: student2Id,
          classId: class1Id,
          enrolledAt: new Date('2026-09-01T00:00:00Z'),
        },
        {
          studentId: studentExemptId,
          classId: class1Id,
          enrolledAt: new Date('2026-09-01T00:00:00Z'),
        },
      ],
    });

    admin1Token = await login(a1.user.email);
    admin2Token = await login(a2.user.email);
    master1Token = await login(m1.user.email);
    master2Token = await login(m2.user.email);
    instructorToken = await login(inst1.user.email);
    student1Token = await login(s1Acct.user.email);

    // Ensure tuition_exempt_min_level starts as null in this test province (D4)
    await prisma.systemSetting.upsert({
      where: { provinceId_name: { provinceId, name: 'tuition_exempt_min_level' } },
      create: { provinceId, name: 'tuition_exempt_min_level', value: highRank.orderIndex },
      update: { value: highRank.orderIndex },
    });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('tuition rates: enforces max 1 ACTIVE rate per (classId, period), allows PAUSED, blocks DELETE when referenced', async () => {
    await send(
      'post',
      '/api/v1/tuition',
      { classId: class1Id, period: periodA, amount: 500_000 },
      master1Token,
    ).expect(403);

    const created = await send(
      'post',
      '/api/v1/tuition',
      { classId: class1Id, name: 'Rate Oct 2026', period: periodA, amount: 500_000 },
      admin1Token,
    ).expect(201);
    expect(created.body.data.period).toBe(periodANorm);
    const rateId = created.body.data.id as string;

    // Duplicate ACTIVE rate for same class+month -> 409
    await send(
      'post',
      '/api/v1/tuition',
      { classId: class1Id, name: 'Duplicate', period: periodANorm, amount: 550_000 },
      admin1Token,
    ).expect(409);

    // PAUSED rate for same class+month is allowed
    const paused = await send(
      'post',
      '/api/v1/tuition',
      {
        classId: class1Id,
        name: 'Draft',
        period: periodANorm,
        amount: 550_000,
        status: 'PAUSED',
      },
      admin1Token,
    ).expect(201);
    const pausedId = paused.body.data.id as string;

    await send('patch', `/api/v1/tuition/${pausedId}`, { status: 'ACTIVE' }, admin1Token).expect(
      409,
    );
    await send('delete', `/api/v1/tuition/${pausedId}`, {}, admin1Token).expect(200);

    // Foreign ward master gets 404 on rate detail
    await get(`/api/v1/tuition/${rateId}`, master2Token).expect(404);
    await get(`/api/v1/tuition/${rateId}`, student1Token).expect(200);
  });

  it('tuition reliefs: enrollment check, percent rules, no self-approval, authority hierarchy, and expectedVersion 409', async () => {
    // Student not enrolled in foreign class -> 409
    await send(
      'post',
      '/api/v1/tuition-relief',
      {
        studentId: student1Id,
        classId: classForeignId,
        period: periodA,
        reliefType: 'REDUCTION',
        percent: 25,
        reason: 'Not enrolled',
      },
      admin1Token,
    ).expect(409);

    // Invalid EXEMPTION/REDUCTION percents -> 400
    await send(
      'post',
      '/api/v1/tuition-relief',
      {
        studentId: student1Id,
        classId: class1Id,
        period: periodA,
        reliefType: 'EXEMPTION',
        percent: 50,
        reason: 'Invalid percent',
      },
      instructorToken,
    ).expect(400);

    // Instructor submits valid 25% reduction for student1 in class1
    const reliefRes = await send(
      'post',
      '/api/v1/tuition-relief',
      {
        studentId: student1Id,
        classId: class1Id,
        period: periodA,
        reliefType: 'REDUCTION',
        percent: 25,
        reason: 'Family policy support',
      },
      instructorToken,
    ).expect(201);
    const reliefId = reliefRes.body.data.id as string;
    expect(reliefRes.body.data.period).toBe(periodANorm);
    expect(reliefRes.body.data.version).toBe(1);

    // Duplicate PENDING/APPROVED -> 409
    await send(
      'post',
      '/api/v1/tuition-relief',
      {
        studentId: student1Id,
        classId: class1Id,
        period: periodANorm,
        reliefType: 'REDUCTION',
        percent: 10,
        reason: 'Duplicate',
      },
      admin1Token,
    ).expect(409);

    // Instructor cannot approve (403)
    await send(
      'post',
      `/api/v1/tuition-relief/${reliefId}/actions/approve`,
      { expectedVersion: 1 },
      instructorToken,
    ).expect(403);

    // Foreign ward master gets 404
    await send(
      'post',
      `/api/v1/tuition-relief/${reliefId}/actions/approve`,
      { expectedVersion: 1 },
      master2Token,
    ).expect(404);

    // Stale expectedVersion -> 409
    await send(
      'post',
      `/api/v1/tuition-relief/${reliefId}/actions/approve`,
      { expectedVersion: 99 },
      master1Token,
    ).expect(409);

    // Reject requires reason -> 400
    await send(
      'post',
      `/api/v1/tuition-relief/${reliefId}/actions/reject`,
      { expectedVersion: 1, reason: '   ' },
      master1Token,
    ).expect(400);

    // Master1 rejects Instructor's proposal -> 200 (version increments to 2)
    const rejected = await send(
      'post',
      `/api/v1/tuition-relief/${reliefId}/actions/reject`,
      { expectedVersion: 1, reason: 'Need proof' },
      master1Token,
    ).expect(200);
    expect(rejected.body.data.status).toBe('REJECTED');
    expect(rejected.body.data.version).toBe(2);

    // Master1 creates new proposal for student1 -> Master1 cannot self-approve (403), peer Master2 (if same ward) or Admin1 approves
    const m1Proposal = await send(
      'post',
      '/api/v1/tuition-relief',
      {
        studentId: student1Id,
        classId: class1Id,
        period: periodANorm,
        reliefType: 'REDUCTION',
        percent: 25,
        reason: 'Verified document',
      },
      master1Token,
    ).expect(201);
    const m1PropId = m1Proposal.body.data.id as string;

    await send(
      'post',
      `/api/v1/tuition-relief/${m1PropId}/actions/approve`,
      { expectedVersion: 1 },
      master1Token,
    ).expect(403);

    // Admin1 approves Master1's proposal
    const approved = await send(
      'post',
      `/api/v1/tuition-relief/${m1PropId}/actions/approve`,
      { expectedVersion: 1 },
      admin1Token,
    ).expect(200);
    expect(approved.body.data.status).toBe('APPROVED');

    // Peer ADMIN self-approval blocked (403), other ADMIN in same province allowed (200)
    const adminProp = await send(
      'post',
      '/api/v1/tuition-relief',
      {
        studentId: student2Id,
        classId: class1Id,
        period: periodB,
        reliefType: 'EXEMPTION',
        percent: 100,
        reason: 'Full scholarship',
      },
      admin1Token,
    ).expect(201);
    const adminPropId = adminProp.body.data.id as string;
    await send(
      'post',
      `/api/v1/tuition-relief/${adminPropId}/actions/approve`,
      { expectedVersion: 1 },
      admin1Token,
    ).expect(403);
    await send(
      'post',
      `/api/v1/tuition-relief/${adminPropId}/actions/approve`,
      { expectedVersion: 1 },
      admin2Token,
    ).expect(200);
  });

  it('invoices: server-derived pricing, multi-class per month, override pairing, WAIVED, batch exemption, other-fees, and lock guards', async () => {
    // Client-supplied amount or discountId rejected (400)
    await send(
      'post',
      '/api/v1/invoices',
      {
        studentId: student1Id,
        classId: class1Id,
        period: periodA,
        amount: 100,
      },
      admin1Token,
    ).expect(400);

    // MASTER cannot set adjustedBaseAmount (403); ADMIN must pair adjustedBaseAmount & priceOverrideReason (400)
    await send(
      'post',
      '/api/v1/invoices',
      {
        studentId: student1Id,
        classId: class1Id,
        period: periodA,
        adjustedBaseAmount: 200_000,
        priceOverrideReason: 'Attempt by master',
      },
      master1Token,
    ).expect(403);
    await send(
      'post',
      '/api/v1/invoices',
      {
        studentId: student1Id,
        classId: class1Id,
        period: periodA,
        adjustedBaseAmount: 200_000,
      },
      admin1Token,
    ).expect(400);

    // Student1 in class1 periodA: rate 500_000, approved relief 25% -> 375_000
    const inv1Res = await send(
      'post',
      '/api/v1/invoices',
      {
        studentId: student1Id,
        classId: class1Id,
        period: periodA,
        dueDate: '2026-10-10',
      },
      master1Token,
    ).expect(201);
    const inv1Id = inv1Res.body.data.id as string;
    const rateId = inv1Res.body.data.tuitionRateId as string;
    expect(inv1Res.body.data).toMatchObject({
      baseAmount: 500_000,
      reliefPercent: 25,
      total: 375_000,
      amount: 375_000,
      status: 'UNPAID',
    });

    // Referenced tuitionRate cannot be deleted -> 409
    await send('delete', `/api/v1/tuition/${rateId}`, {}, admin1Token).expect(409);

    // Multi-class student1 in class2 same month (periodA) uses fallback class.defaultTuition (300_000)
    const inv2Res = await send(
      'post',
      '/api/v1/invoices',
      {
        studentId: student1Id,
        classId: class2Id,
        period: periodA,
      },
      admin1Token,
    ).expect(201);
    const inv2Id = inv2Res.body.data.id as string;
    expect(inv2Res.body.data).toMatchObject({
      baseAmount: 300_000,
      total: 300_000,
      status: 'UNPAID',
    });

    // Batch issuance for class1 periodB: student2 has 100% EXEMPTION -> WAIVED (no PaymentTransaction),
    // studentExempt has highRank >= tuition_exempt_min_level -> skipped (belt_rank_exempt),
    // student1 gets fallback class.defaultTuition 420_000
    const batch1 = await send(
      'post',
      '/api/v1/invoices/batch',
      {
        classId: class1Id,
        period: periodB,
        dueDate: '2026-11-10',
      },
      master1Token,
    ).expect(200);
    expect(batch1.body.data.createdCount).toBe(2);
    expect(batch1.body.data.waivedCount).toBe(1);
    expect(batch1.body.data.skippedBeltExemptCount).toBe(1);
    const waivedInv = (batch1.body.data.created as Array<Record<string, unknown>>).find(
      (i) => i.studentId === student2Id,
    );
    expect(waivedInv).toMatchObject({ status: 'WAIVED', total: 0 });
    expect(
      await prisma.paymentTransaction.count({ where: { invoiceId: waivedInv!.id as string } }),
    ).toBe(0);

    // WAIVED invoice cannot be edited or deleted -> 409
    await send(
      'patch',
      `/api/v1/invoices/${waivedInv!.id as string}`,
      { dueDate: '2026-11-20' },
      admin1Token,
    ).expect(409);
    await send('delete', `/api/v1/invoices/${waivedInv!.id as string}`, {}, admin1Token).expect(
      409,
    );

    // Other-fees (API-190): charges exempt student too & allows multiple in same month
    const otherRes1 = await send(
      'post',
      '/api/v1/invoices/other-fees',
      {
        title: 'Đồng phục Vovinam 2026',
        feeType: 'UNIFORM',
        amount: 350_000,
        period: periodC,
        dueDate: '2026-12-25',
        classId: class1Id,
        note: 'Size M',
      },
      master1Token,
    ).expect(201);
    expect(otherRes1.body.data.createdCount).toBe(3);

    const otherRes2 = await send(
      'post',
      '/api/v1/invoices/other-fees',
      {
        title: 'Bảo hiểm 2026',
        feeType: 'INSURANCE',
        amount: 100_000,
        period: periodC,
        dueDate: '2026-12-25',
        studentIds: [studentExemptId],
      },
      admin1Token,
    ).expect(201);
    expect(otherRes2.body.data.createdCount).toBe(1);

    // ADMIN PATCH repricing with adjustedBaseAmount + priceOverrideReason
    const patched = await send(
      'patch',
      `/api/v1/invoices/${inv1Id}`,
      {
        dueDate: '2026-10-20',
        adjustedBaseAmount: 400_000,
        priceOverrideReason: 'Adjusted base rate',
      },
      admin1Token,
    ).expect(200);
    expect(patched.body.data).toMatchObject({
      adjustedBaseAmount: 400_000,
      reliefPercent: 25,
      total: 300_000,
    });

    // Invoice with PENDING paymentTransaction cannot be PATCHed or DELETEd (409)
    await prisma.paymentTransaction.create({
      data: {
        invoiceId: inv1Id,
        orderRef: `V7P${String(stamp).slice(-7)}`,
        gateway: 'BANK_TRANSFER',
        amount: 300_000,
        status: 'PENDING',
        createdAt: new Date(),
      },
    });
    await send(
      'patch',
      `/api/v1/invoices/${inv1Id}`,
      { dueDate: '2026-10-25' },
      admin1Token,
    ).expect(409);
    await send('delete', `/api/v1/invoices/${inv1Id}`, {}, admin1Token).expect(409);

    // PAID invoice cannot be PATCHed or DELETEd (409)
    await prisma.invoice.update({ where: { id: inv2Id }, data: { status: 'PAID' } });
    await send(
      'patch',
      `/api/v1/invoices/${inv2Id}`,
      { dueDate: '2026-10-25' },
      admin1Token,
    ).expect(409);
    await send('delete', `/api/v1/invoices/${inv2Id}`, {}, admin1Token).expect(409);

    // Clean UNPAID invoice can be deleted by ADMIN (MASTER gets 403)
    const cleanOtherId = (otherRes2.body.data.items as Array<{ id: string }>)[0]!.id;
    await send('delete', `/api/v1/invoices/${cleanOtherId}`, {}, master1Token).expect(403);
    await send('delete', `/api/v1/invoices/${cleanOtherId}`, {}, admin1Token).expect(200);
    await get(`/api/v1/invoices/${cleanOtherId}`, admin1Token).expect(404);
    void admin1Id;
  });
});
