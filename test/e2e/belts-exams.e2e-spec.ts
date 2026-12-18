import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../../src/bootstrap';

/**
 * P3 acceptance (plan 13): open exam -> register (EXAM_FEE invoice issued) ->
 * RESULT_PASS -> current_belt_rank_id promoted. Also covers the ownership guard
 * for parent registrations (S-01) and exam capacity.
 */
describe('Belt ranks and exams (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const stamp = Date.now();
  const password = 'Str0ngPass';
  const users = {
    admin: `admin-${stamp}@example.com`,
    instructor: `instructor-${stamp}@example.com`,
    instructor2: `instructor2-${stamp}@example.com`,
    student: `student-${stamp}@example.com`,
    parent: `parent-${stamp}@example.com`,
  };
  let adminToken = '';
  let instructorToken = '';
  let instructor2Token = '';
  let instructorUserId = '';
  let studentToken = '';
  let parentToken = '';
  let studentProfileId = '';
  let secondProfileId = '';
  let rankLowId = 0;
  let rankHighId = 0;
  let exam1Id = '';
  let exam2Id = '';
  let resultClassId = '';
  let resultId1 = '';
  let resultId2 = '';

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

  const isoDate = (offsetDays: number): string =>
    new Date(stamp + offsetDays * 86_400_000).toISOString().slice(0, 10);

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
      ['instructor2', 'INSTRUCTOR'],
      ['student', 'STUDENT'],
      ['parent', 'PARENT'],
    ];
    for (const [key, role] of rows) {
      await prisma.user.upsert({
        where: { email: users[key] },
        update: {},
        create: { email: users[key], passwordHash, role, emailVerifiedAt: new Date() },
      });
    }
    adminToken = await login(users.admin);
    instructorToken = await login(users.instructor);
    instructor2Token = await login(users.instructor2);
    studentToken = await login(users.student);
    parentToken = await login(users.parent);

    instructorUserId = (
      await prisma.user.findUniqueOrThrow({
        where: { email: users.instructor },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('admin manages the belt rank catalog; members can read it', async () => {
    const rankBase = 500 + (stamp % 9000);
    const low = await send(
      'post',
      '/api/v1/belt-ranks',
      { code: `T${stamp}_L`, name: 'Test White', rankGroup: 'LAM', orderIndex: rankBase },
      adminToken,
    ).expect(201);
    const high = await send(
      'post',
      '/api/v1/belt-ranks',
      { code: `T${stamp}_H`, name: 'Test Yellow', rankGroup: 'VANG', orderIndex: rankBase + 1 },
      adminToken,
    ).expect(201);
    rankLowId = low.body.data.id as number;
    rankHighId = high.body.data.id as number;

    const list = await get('/api/v1/belt-ranks', studentToken).expect(200);
    const codes = (list.body.data as Array<Record<string, unknown>>).map((r) => r.code);
    expect(codes).toContain(`T${stamp}_L`);
    expect(codes).toContain(`T${stamp}_H`);

    // Duplicate code conflicts; students cannot write the catalog.
    await send(
      'post',
      '/api/v1/belt-ranks',
      { code: `T${stamp}_L`, name: 'Dup', rankGroup: 'LAM', orderIndex: rankBase + 2 },
      adminToken,
    ).expect(409);
    await send(
      'post',
      '/api/v1/belt-ranks',
      { code: 'X', name: 'Nope', rankGroup: 'LAM', orderIndex: rankBase + 3 },
      studentToken,
    ).expect(403);

    // Admin edits a rank; a malformed id answers 400, never a 500 (P2023 leak).
    await send(
      'patch',
      `/api/v1/belt-ranks/${rankLowId}`,
      { name: 'Test White I' },
      adminToken,
    ).expect(200);
    await send('patch', '/api/v1/belt-ranks/not-an-int', { name: 'X' }, adminToken).expect(400);
  });

  it('admin creates a student, links the parent, and opens an exam', async () => {
    const created = await send(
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
    studentProfileId = created.body.data.id as string;

    const second = await send(
      'post',
      '/api/v1/students',
      {
        fullName: 'Tran Thi B',
        dob: '2013-03-03',
        gender: 'FEMALE',
        parentName: 'Tran Van B',
        parentPhone: '0902223334',
      },
      adminToken,
    ).expect(201);
    secondProfileId = second.body.data.id as string;

    // Both students train in the instructor's class: exam results are scoped
    // by guard 7.3, so the recording instructor must currently teach them.
    const resultClass = await prisma.class.create({
      data: { name: `Result class ${stamp}`, instructorId: instructorUserId, capacity: 10 },
    });
    resultClassId = resultClass.id;
    await prisma.enrollment.createMany({
      data: [studentProfileId, secondProfileId].map((studentId) => ({
        studentId,
        classId: resultClass.id,
      })),
    });

    for (const profileId of [studentProfileId, secondProfileId]) {
      const regen = await send(
        'post',
        `/api/v1/students/${profileId}/invite-code`,
        {},
        adminToken,
      ).expect(200);
      await send(
        'post',
        '/api/v1/parents/link',
        { inviteCode: regen.body.data.inviteCode },
        parentToken,
      ).expect(201);
    }

    const exam = await send(
      'post',
      '/api/v1/belt-exams',
      {
        title: 'Mid-term grading',
        examDate: isoDate(30),
        targetRankId: rankHighId,
        feeAmount: 300000,
        capacity: 1,
        registrationDeadline: isoDate(10),
      },
      adminToken,
    ).expect(201);
    exam1Id = exam.body.data.id as string;
    expect(exam.body.data.code).toMatch(/^EXAM-\d{4}-\d{2}$/);
    expect(exam.body.data.status).toBe('DRAFT');

    // Retired v3 routes return 404; v20 approves exam before candidate entry.
    await send(
      'post',
      `/api/v1/belt-exams/${exam1Id}/register`,
      { studentId: studentProfileId },
      studentToken,
    ).expect(404);
    await send(
      'post',
      `/api/v1/belt-exams/${exam1Id}/actions/approve`,
      { expectedVersion: 1 },
      adminToken,
    ).expect(200);

    // Members browse the exam list and detail (any authenticated role, plan 8).
    const examList = await get('/api/v1/belt-exams', studentToken).expect(200);
    expect((examList.body.data.items as Array<Record<string, unknown>>).map((e) => e.id)).toContain(
      exam1Id,
    );
    const detail = await get(`/api/v1/belt-exams/${exam1Id}`, studentToken).expect(200);
    expect(detail.body.data).toMatchObject({
      approvalStatus: 'APPROVED',
      feeAmount: 300000,
      candidateCount: 0,
    });
  });

  it('adds exam candidate, issues EXAM_FEE invoice, and rejects duplicates/over-capacity', async () => {
    const added = await send(
      'post',
      `/api/v1/belt-exams/${exam1Id}/candidates`,
      { studentIds: [studentProfileId] },
      adminToken,
    ).expect(201);
    expect(added.body.data.addedCount).toBe(1);

    const fees = await send(
      'post',
      `/api/v1/belt-exams/${exam1Id}/send-fees`,
      {},
      adminToken,
    ).expect(200);
    expect(fees.body.data.createdCount).toBe(1);

    // Duplicate candidate or exceeding capacity=1 -> 409
    await send(
      'post',
      `/api/v1/belt-exams/${exam1Id}/candidates`,
      { studentIds: [studentProfileId] },
      adminToken,
    ).expect(409);
    await send(
      'post',
      `/api/v1/belt-exams/${exam1Id}/candidates`,
      { studentIds: [secondProfileId] },
      adminToken,
    ).expect(409);
  });

  it('prepares second exam, enters scores after completion, and enforces ADMIN PASS/FAIL governance', async () => {
    const exam2 = await send(
      'post',
      '/api/v1/belt-exams',
      {
        title: 'Beginner grading',
        examDate: isoDate(45),
        targetRankId: rankLowId,
        feeAmount: 200000,
        registrationDeadline: isoDate(20),
      },
      adminToken,
    ).expect(201);
    exam2Id = exam2.body.data.id as string;
    await send(
      'post',
      `/api/v1/belt-exams/${exam2Id}/actions/approve`,
      { expectedVersion: 1 },
      adminToken,
    ).expect(200);
    await send(
      'post',
      `/api/v1/belt-exams/${exam2Id}/candidates`,
      { studentIds: [secondProfileId] },
      adminToken,
    ).expect(201);
    await send('post', `/api/v1/belt-exams/${exam1Id}/complete`, {}, adminToken).expect(200);
    await send('post', `/api/v1/belt-exams/${exam2Id}/complete`, {}, adminToken).expect(200);

    const res1 = await send(
      'post',
      '/api/v1/exam-results',
      {
        examId: exam1Id,
        studentId: studentProfileId,
        classId: resultClassId,
        quyenScore: 8,
        theoryFitnessScore: 8,
        basicScore: 8.5,
        sparringScore: 8,
        note: 'Clean technique',
      },
      adminToken,
    ).expect(201);
    resultId1 = res1.body.data.id as string;

    const res2 = await send(
      'post',
      '/api/v1/exam-results',
      {
        examId: exam2Id,
        studentId: secondProfileId,
        classId: resultClassId,
        quyenScore: 4,
        theoryFitnessScore: 4,
        basicScore: 4,
        sparringScore: 4,
      },
      adminToken,
    ).expect(201);
    resultId2 = res2.body.data.id as string;
  });

  it('records PASS and promotes the rank only on ADMIN approve', async () => {
    await send(
      'post',
      `/api/v1/exam-results/${resultId1}/actions/approve`,
      { expectedVersion: 1, outcome: 'PASS' },
      studentToken,
    ).expect(403);
    await send(
      'post',
      `/api/v1/exam-results/${resultId1}/actions/approve`,
      { expectedVersion: 1, outcome: 'PASS' },
      adminToken,
    ).expect(200);

    const profile = await get(`/api/v1/students/${studentProfileId}`, adminToken).expect(200);
    expect(profile.body.data.currentBeltRankId).toBe(rankHighId);

    // Results are final once decided.
    await send(
      'post',
      `/api/v1/exam-results/${resultId1}/actions/approve`,
      { expectedVersion: 2, outcome: 'FAIL', reason: 'Late' },
      adminToken,
    ).expect(409);
  });

  it('answers 403 on write and uniform 404 on read when a foreign instructor accesses an unowned exam result', async () => {
    await send(
      'post',
      '/api/v1/exam-results',
      {
        examId: exam2Id,
        studentId: secondProfileId,
        classId: resultClassId,
        quyenScore: 7,
        theoryFitnessScore: 7,
        basicScore: 7,
        sparringScore: 7,
      },
      instructor2Token,
    ).expect(403);
    await get(`/api/v1/exam-results/${resultId2}`, instructorToken).expect(200);
    await get(`/api/v1/exam-results/${resultId2}`, instructor2Token).expect(404);
  });

  it('records FAIL without touching the rank', async () => {
    await send(
      'post',
      `/api/v1/exam-results/${resultId2}/actions/approve`,
      { expectedVersion: 1, outcome: 'FAIL', reason: 'Not ready' },
      adminToken,
    ).expect(200);

    const profile = await get(`/api/v1/students/${secondProfileId}`, adminToken).expect(200);
    expect(profile.body.data.currentBeltRankId).toBeNull();
  });
});
