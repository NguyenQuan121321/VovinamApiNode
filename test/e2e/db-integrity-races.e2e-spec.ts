import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../../src/bootstrap';

/**
 * DB baseline §12 regression coverage (TASK-04): the three check-then-act
 * races (enrollment capacity, exam capacity, invite-code claim) are closed by
 * row locks / claim-first rotation, and a stale exam PASS can no longer
 * downgrade a belt (G-2 / DD-05). The race tests are deterministic after the
 * fix: the lock serializes the transactions, so exactly one writer wins.
 */
describe('Database integrity: capacity races, invite-code claim, rank regression (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const stamp = Date.now();
  const password = 'Str0ngPass';
  const users = {
    admin: `admin-${stamp}@example.com`,
    instructor: `instructor-${stamp}@example.com`,
    student1: `student1-${stamp}@example.com`,
    student2: `student2-${stamp}@example.com`,
    parent1: `parent1-${stamp}@example.com`,
    parent2: `parent2-${stamp}@example.com`,
  };
  let adminToken = '';
  let student1Token = '';
  let student2Token = '';
  let parent1Token = '';
  let parent2Token = '';
  let profile1Id = '';
  let profile2Id = '';
  let instructorId = '';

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
    const rows: Array<[keyof typeof users, 'ADMIN' | 'STUDENT' | 'PARENT' | 'INSTRUCTOR']> = [
      ['admin', 'ADMIN'],
      ['instructor', 'INSTRUCTOR'],
      ['student1', 'STUDENT'],
      ['student2', 'STUDENT'],
      ['parent1', 'PARENT'],
      ['parent2', 'PARENT'],
    ];
    for (const [key, role] of rows) {
      await prisma.user.upsert({
        where: { email: users[key] },
        update: {},
        create: { email: users[key], passwordHash, role, emailVerifiedAt: new Date() },
      });
    }
    adminToken = await login(users.admin);
    student1Token = await login(users.student1);
    student2Token = await login(users.student2);
    parent1Token = await login(users.parent1);
    parent2Token = await login(users.parent2);
    const instructorUser = await prisma.user.findUnique({ where: { email: users.instructor } });
    if (instructorUser === null) {
      throw new Error('instructor user missing');
    }
    instructorId = instructorUser.id;
    // Two ACTIVE profiles with accounts: both students can self-scope via guard 7.3.
    const first = await send(
      'post',
      '/api/v1/students',
      {
        fullName: 'Race Student One',
        dob: '2005-06-15',
        gender: 'MALE',
        linkedUserEmail: users.student1,
      },
      adminToken,
    ).expect(201);
    profile1Id = first.body.data.id as string;
    const second = await send(
      'post',
      '/api/v1/students',
      {
        fullName: 'Race Student Two',
        dob: '2005-06-16',
        gender: 'FEMALE',
        linkedUserEmail: users.student2,
      },
      adminToken,
    ).expect(201);
    profile2Id = second.body.data.id as string;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('serializes concurrent enrollments so a full class is never overbooked', async () => {
    const prov =
      (await prisma.province.findFirst({ orderBy: { createdAt: 'asc' } })) ??
      (await prisma.province.create({
        data: { code: `PR${String(stamp).slice(-6)}`, name: 'Race Prov' },
      }));
    const ward = await prisma.ward.create({
      data: { provinceId: prov.id, code: `WR-${String(stamp).slice(-6)}`, name: 'Race Ward' },
    });
    const club = await prisma.club.create({
      data: {
        wardId: ward.id,
        code: `CR-${String(stamp).slice(-6)}`,
        name: 'Race Club',
        address: '123 Race St',
      },
    });
    const venue = await prisma.venue.create({
      data: { provinceId: prov.id, name: 'Race Venue', locationKey: `RACE-V-${stamp}` },
    });
    const instPerson = await prisma.person.create({
      data: { fullName: 'Race Instructor', email: `race-inst-${stamp}@example.com` },
    });
    await prisma.user.update({
      where: { id: instructorId },
      data: { personId: instPerson.id, provinceId: prov.id },
    });
    await prisma.instructor.create({ data: { personId: instPerson.id, clubId: club.id } });

    const cls = await send(
      'post',
      '/api/v1/classes',
      {
        clubId: club.id,
        name: `Race class ${stamp}`,
        capacity: 1,
        instructorId,
        defaultVenueId: venue.id,
        defaultTuition: 300000,
      },
      adminToken,
    ).expect(201);
    const classId = cls.body.data.id as string;

    const [first, second] = await Promise.all([
      send('post', '/api/v1/enrollments', { studentId: profile1Id, classId }, adminToken),
      send('post', '/api/v1/enrollments', { studentId: profile2Id, classId }, adminToken),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(await prisma.enrollment.count({ where: { classId, leftAt: null } })).toBe(1);
  });

  it('serializes concurrent exam candidate additions so capacity is never exceeded', async () => {
    const rankBase = 7000 + (stamp % 900);
    const rank = await send(
      'post',
      '/api/v1/belt-ranks',
      { code: `R${stamp}_M`, name: 'Race Mid', rankGroup: 'DO', orderIndex: rankBase },
      adminToken,
    ).expect(201);
    const exam = await send(
      'post',
      '/api/v1/belt-exams',
      {
        title: `Race exam ${stamp}`,
        examDate: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
        targetRankId: rank.body.data.id,
        feeAmount: 100000,
        capacity: 1,
        registrationDeadline: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10),
      },
      adminToken,
    ).expect(201);
    await send(
      'post',
      `/api/v1/belt-exams/${exam.body.data.id}/actions/approve`,
      { expectedVersion: 1 },
      adminToken,
    ).expect(200);

    const [first, second] = await Promise.all([
      send(
        'post',
        `/api/v1/belt-exams/${exam.body.data.id}/candidates`,
        { studentIds: [profile1Id] },
        adminToken,
      ),
      send(
        'post',
        `/api/v1/belt-exams/${exam.body.data.id}/candidates`,
        { studentIds: [profile2Id] },
        adminToken,
      ),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(
      await prisma.examCandidate.count({
        where: { examId: exam.body.data.id, approvalStatus: { not: 'REJECTED' } },
      }),
    ).toBe(1);
    void student1Token;
    void student2Token;
  });

  it('hands a single-use invite code to exactly one of two racing parents', async () => {
    const created = await send(
      'post',
      '/api/v1/students',
      {
        fullName: 'Race Minor',
        dob: '2016-02-02',
        gender: 'MALE',
        parentName: 'Parent Race',
        parentPhone: '0907778889',
      },
      adminToken,
    ).expect(201);
    const inviteCode = created.body.data.inviteCode as string;

    const [first, second] = await Promise.all([
      send('post', '/api/v1/parents/link', { inviteCode }, parent1Token),
      send('post', '/api/v1/parents/link', { inviteCode }, parent2Token),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 404]);
    const links = await prisma.parentStudentLink.findMany({
      where: { studentId: created.body.data.id },
    });
    expect(links).toHaveLength(1);
    // The consumed code was rotated away by the winner: the loser's code no longer matches.
    const profile = await prisma.studentProfile.findUnique({
      where: { id: created.body.data.id },
    });
    expect(profile?.inviteCode).not.toBe(inviteCode);
  });

  it('prevents a stale PASS from downgrading a promoted belt (G-2)', async () => {
    const rankBase = 7900 + (stamp % 900);
    const low = await send(
      'post',
      '/api/v1/belt-ranks',
      { code: `R${stamp}_L`, name: 'Race Low', rankGroup: 'LAM', orderIndex: rankBase },
      adminToken,
    ).expect(201);
    const high = await send(
      'post',
      '/api/v1/belt-ranks',
      { code: `R${stamp}_H`, name: 'Race High', rankGroup: 'DO', orderIndex: rankBase + 1 },
      adminToken,
    ).expect(201);
    const stalePassCls = await prisma.class.create({
      data: { name: `Stale pass class ${stamp}`, instructorId, capacity: 10 },
    });
    await prisma.enrollment.create({
      data: {
        studentId: profile1Id,
        classId: stalePassCls.id,
        enrolledAt: new Date('2025-01-01'),
      },
    });

    const makeExam = async (targetRankId: number, title: string): Promise<string> => {
      const exam = await send(
        'post',
        '/api/v1/belt-exams',
        {
          title,
          examDate: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
          targetRankId,
          feeAmount: 100000,
          registrationDeadline: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10),
        },
        adminToken,
      ).expect(201);
      const id = exam.body.data.id as string;
      await send(
        'post',
        `/api/v1/belt-exams/${id}/actions/approve`,
        { expectedVersion: 1 },
        adminToken,
      ).expect(200);
      await send(
        'post',
        `/api/v1/belt-exams/${id}/candidates`,
        { studentIds: [profile1Id] },
        adminToken,
      ).expect(201);
      await send('post', `/api/v1/belt-exams/${id}/complete`, {}, adminToken).expect(200);
      return id;
    };
    const examLowId = await makeExam(low.body.data.id, `Stale PASS low ${stamp}`);
    const examHighId = await makeExam(high.body.data.id, `Stale PASS high ${stamp}`);

    const resLow = await send(
      'post',
      '/api/v1/exam-results',
      {
        examId: examLowId,
        studentId: profile1Id,
        classId: stalePassCls.id,
        quyenScore: 8,
        theoryFitnessScore: 8,
        basicScore: 8,
        sparringScore: 8,
      },
      adminToken,
    ).expect(201);
    const resHigh = await send(
      'post',
      '/api/v1/exam-results',
      {
        examId: examHighId,
        studentId: profile1Id,
        classId: stalePassCls.id,
        quyenScore: 8,
        theoryFitnessScore: 8,
        basicScore: 8,
        sparringScore: 8,
      },
      adminToken,
    ).expect(201);

    // The high exam's PASS promotes first…
    await send(
      'post',
      `/api/v1/exam-results/${resHigh.body.data.id}/actions/approve`,
      { expectedVersion: 1, outcome: 'PASS' },
      adminToken,
    ).expect(200);
    // …then the stale low PASS records historical belt_history without downgrading currentBeltRankId.
    await send(
      'post',
      `/api/v1/exam-results/${resLow.body.data.id}/actions/approve`,
      { expectedVersion: 1, outcome: 'PASS' },
      adminToken,
    ).expect(200);
    const profile = await prisma.studentProfile.findUnique({ where: { id: profile1Id } });
    expect(profile?.currentBeltRankId).toBe(high.body.data.id);
    expect(await prisma.beltHistory.count({ where: { studentId: profile1Id } })).toBe(2);
  });
});
