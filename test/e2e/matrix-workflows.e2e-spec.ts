import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../../src/bootstrap';

/**
 * Matrix workflows (rows 11/12/14/23/26/27/28): leave requests with approval,
 * promotion proposals, instructor evaluations, discount codes on invoices, and
 * the attendance/tuition/belt reports with their role scoping.
 */
describe('Matrix workflows (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const stamp = Date.now();
  const password = 'Str0ngPass';
  const users: Record<'admin' | 'student' | 'instructor' | 'parent', string> = {
    admin: `admin-${stamp}@example.com`,
    student: `student-${stamp}@example.com`,
    instructor: `instructor-${stamp}@example.com`,
    parent: `parent-${stamp}@example.com`,
  };
  let adminToken = '';
  let studentToken = '';
  let instructorToken = '';
  let parentToken = '';
  let classId = '';
  let otherClassId = '';
  let venueId = '';
  let futureScheduleId = '';
  let futureSchedule2Id = '';
  let otherFutureScheduleId = '';
  let reportScheduleId = '';
  let studentProfileId = '';
  let childProfileId = '';
  let month = 1;
  let year = 2026;
  let currentRank = { id: 0 };
  let targetRank = { id: 0 };
  let midRank = { id: 0 };

  const get = (url: string, token?: string) => {
    const req = request(app.getHttpServer()).get(url);
    return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
  };
  const send = (
    method: 'post' | 'patch' | 'put' | 'delete',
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
          : method === 'put'
            ? agent.put(url)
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
    for (const [email, role] of [
      [users.admin, 'ADMIN'],
      [users.student, 'STUDENT'],
      [users.instructor, 'INSTRUCTOR'],
      [users.parent, 'PARENT'],
    ] as const) {
      await prisma.user.upsert({
        where: { email },
        update: {},
        create: { email, passwordHash, role, emailVerifiedAt: new Date() },
      });
    }
    adminToken = await login(users.admin);
    studentToken = await login(users.student);
    instructorToken = await login(users.instructor);
    parentToken = await login(users.parent);

    const instructorId = (
      await prisma.user.findUniqueOrThrow({ where: { email: users.instructor } })
    ).id;
    const province =
      (await prisma.province.findFirst({ orderBy: { createdAt: 'asc' } })) ??
      (await prisma.province.create({
        data: { code: `MW${String(stamp).slice(-6)}`, name: 'Workflow Prov' },
      }));
    const venue = await prisma.venue.create({
      data: {
        provinceId: province.id,
        name: `Workflow Venue ${stamp}`,
        locationKey: `wf-venue-${stamp}`,
      },
    });
    venueId = venue.id;

    classId = (
      await prisma.class.create({
        data: {
          name: `Workflow class ${stamp}`,
          instructorId,
          defaultVenueId: venueId,
          capacity: 30,
        },
      })
    ).id;
    const foreignInstructor = await prisma.user.create({
      data: {
        email: `foreign-${stamp}@example.com`,
        passwordHash,
        role: 'INSTRUCTOR',
        emailVerifiedAt: new Date(),
      },
    });
    otherClassId = (
      await prisma.class.create({
        data: {
          name: `Foreign class ${stamp}`,
          instructorId: foreignInstructor.id,
          defaultVenueId: venueId,
          capacity: 30,
        },
      })
    ).id;

    const nowMs = Date.now();
    const futureDate1 = new Date(nowMs + 5 * 86_400_000);
    const futureDate2 = new Date(nowMs + 6 * 86_400_000);
    const dateOnly = (d: Date) => new Date(`${d.toISOString().slice(0, 10)}T00:00:00.000Z`);
    const future1Start = new Date(dateOnly(futureDate1).getTime() + 11 * 3_600_000);
    const future2Start = new Date(dateOnly(futureDate2).getTime() + 11 * 3_600_000);
    futureScheduleId = (
      await prisma.trainingSchedule.create({
        data: {
          classId,
          instructorId,
          venueId,
          sessionDate: dateOnly(futureDate1),
          startsAt: future1Start,
          endsAt: new Date(future1Start.getTime() + 5_400_000),
          status: 'SCHEDULED',
        },
      })
    ).id;
    futureSchedule2Id = (
      await prisma.trainingSchedule.create({
        data: {
          classId,
          instructorId,
          venueId,
          sessionDate: dateOnly(futureDate2),
          startsAt: future2Start,
          endsAt: new Date(future2Start.getTime() + 5_400_000),
          status: 'SCHEDULED',
        },
      })
    ).id;
    otherFutureScheduleId = (
      await prisma.trainingSchedule.create({
        data: {
          classId: otherClassId,
          instructorId: foreignInstructor.id,
          venueId,
          sessionDate: dateOnly(futureDate1),
          startsAt: new Date(future1Start.getTime() + 7_200_000),
          endsAt: new Date(future1Start.getTime() + 12_600_000),
          status: 'SCHEDULED',
        },
      })
    ).id;
    const reportDate = dateOnly(new Date(nowMs));
    reportScheduleId = (
      await prisma.trainingSchedule.create({
        data: {
          classId,
          instructorId,
          venueId,
          sessionDate: reportDate,
          startsAt: new Date(nowMs - 2 * 3_600_000),
          endsAt: new Date(nowMs - 3_600_000),
          status: 'SCHEDULED',
        },
      })
    ).id;

    // CI runs the e2e suite against a migrate-deploy-only database (no seed), so the
    // suite creates its own rank ladder instead of relying on seeded catalog rows.
    const rankBase =
      (await prisma.beltRank.aggregate({ _max: { orderIndex: true } }))._max.orderIndex ?? 0;
    currentRank = await prisma.beltRank.create({
      data: {
        code: `W${stamp}_1`,
        name: 'Workflow White',
        rankGroup: 'LAM',
        orderIndex: rankBase + 1,
      },
    });
    midRank = await prisma.beltRank.create({
      data: {
        code: `W${stamp}_2`,
        name: 'Workflow Blue',
        rankGroup: 'LAM',
        orderIndex: rankBase + 2,
      },
    });
    targetRank = await prisma.beltRank.create({
      data: {
        code: `W${stamp}_3`,
        name: 'Workflow Yellow',
        rankGroup: 'VANG',
        orderIndex: rankBase + 3,
      },
    });

    studentProfileId = (
      await prisma.studentProfile.create({
        data: {
          userId: (await prisma.user.findUniqueOrThrow({ where: { email: users.student } })).id,
          fullName: 'Le Van Tuan',
          dob: new Date('2006-03-12'),
          gender: 'MALE',
          inviteCode: ('' + stamp).slice(-8).padStart(8, 'B'),
          status: 'ACTIVE',
          currentBeltRankId: currentRank.id,
        },
      })
    ).id;
    childProfileId = (
      await prisma.studentProfile.create({
        data: {
          fullName: 'Nguyen Thi Bong',
          dob: new Date('2014-07-20'),
          gender: 'FEMALE',
          inviteCode: ('' + (stamp + 1)).slice(-8).padStart(8, 'C'),
          status: 'ACTIVE',
        },
      })
    ).id;
    await prisma.parentStudentLink.create({
      data: {
        parentUserId: (await prisma.user.findUniqueOrThrow({ where: { email: users.parent } })).id,
        studentId: childProfileId,
        verified: true,
      },
    });
    await prisma.enrollment.createMany({
      data: [
        {
          studentId: studentProfileId,
          classId,
          enrolledAt: new Date(Date.now() - 86_400_000),
        },
        {
          studentId: childProfileId,
          classId,
          enrolledAt: new Date(Date.now() - 86_400_000),
        },
      ],
    });

    const now = new Date();
    month = now.getUTCMonth() + 1;
    year = now.getUTCFullYear();
    // One TUITION invoice for the current period backs the tuition report test.
    await send(
      'post',
      '/api/v1/invoices',
      {
        studentId: studentProfileId,
        type: 'TUITION',
        periodMonth: month,
        periodYear: year,
        items: [{ description: 'Tuition', quantity: 1, unitAmount: 400000 }],
      },
      adminToken,
    ).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('leave requests: student creates, instructor approves, parent views (row 11)', async () => {
    const created = await send(
      'post',
      '/api/v1/leaves',
      {
        studentId: studentProfileId,
        classId,
        scheduleId: futureScheduleId,
        reason: 'School exam',
      },
      studentToken,
    ).expect(201);
    const leaveId = created.body.data.id as string;
    expect(created.body.data.status).toBe('PENDING');
    expect(created.body.data.version).toBe(1);

    await send(
      'post',
      '/api/v1/leaves',
      {
        studentId: studentProfileId,
        classId,
        scheduleId: futureScheduleId,
        reason: 'Again',
      },
      studentToken,
    ).expect(409);

    const parentCreated = await send(
      'post',
      '/api/v1/leaves',
      {
        studentId: childProfileId,
        classId,
        scheduleId: futureSchedule2Id,
        reason: 'Family matter',
      },
      parentToken,
    ).expect(201);

    await send(
      'post',
      '/api/v1/leaves',
      {
        studentId: studentProfileId,
        classId: otherClassId,
        scheduleId: otherFutureScheduleId,
        reason: 'Not enrolled',
      },
      studentToken,
    ).expect(409);

    // Mismatched scheduleId and classId -> 400
    await send(
      'post',
      '/api/v1/leaves',
      {
        studentId: studentProfileId,
        classId,
        scheduleId: otherFutureScheduleId,
        reason: 'Mismatch',
      },
      studentToken,
    ).expect(400);

    const instructorList = await get('/api/v1/leaves?status=PENDING', instructorToken).expect(200);
    expect(instructorList.body.data.total).toBe(2);

    const foreignInstructorLogin = await send('post', '/api/v1/auth/login', {
      email: `foreign-${stamp}@example.com`,
      password,
    }).expect(200);
    await get('/api/v1/leaves', foreignInstructorLogin.body.data.tokens.accessToken as string)
      .expect(200)
      .then((res) => expect(res.body.data.total).toBe(0));

    // Stale expectedVersion -> 409
    await send(
      'post',
      `/api/v1/leaves/${leaveId}/actions/approve`,
      { expectedVersion: 99, note: 'Stale' },
      instructorToken,
    ).expect(409);

    await send(
      'post',
      `/api/v1/leaves/${leaveId}/actions/approve`,
      { expectedVersion: 1, note: 'OK, study well' },
      instructorToken,
    ).expect(200);
    await send(
      'post',
      `/api/v1/leaves/${leaveId}/actions/reject`,
      { expectedVersion: 2, reason: 'Too late' },
      instructorToken,
    ).expect(409);

    await send(
      'post',
      `/api/v1/leaves/${parentCreated.body.data.id}/cancel`,
      {},
      parentToken,
    ).expect(200);

    const parentView = await get('/api/v1/leaves', parentToken).expect(200);
    // The parent's verified-link scope covers only their own child's request.
    expect(parentView.body.data.total).toBe(1);
    await get('/api/v1/leaves', studentToken).expect(200);
  });

  it('promotion proposals: instructor proposes, admin approves (row 14)', async () => {
    const created = await send(
      'post',
      '/api/v1/promotions',
      {
        studentId: studentProfileId,
        classId,
        proposedRankId: targetRank.id,
        note: 'Technically ready',
      },
      instructorToken,
    ).expect(201);
    const proposalId = created.body.data.id as string;
    expect(created.body.data.version).toBe(1);

    await send(
      'post',
      '/api/v1/promotions',
      { studentId: studentProfileId, classId, proposedRankId: targetRank.id },
      instructorToken,
    ).expect(409);

    // A rank at or below the student's current rank is not a promotion (409).
    await send(
      'post',
      '/api/v1/promotions',
      { studentId: studentProfileId, classId, proposedRankId: midRank.id },
      instructorToken,
    ).expect(409);

    const own = await get('/api/v1/promotions', studentToken).expect(200);
    expect(own.body.data.total).toBe(1);

    await send(
      'post',
      `/api/v1/promotions/${proposalId}/actions/approve`,
      { expectedVersion: 1 },
      instructorToken,
    ).expect(403);
    await send(
      'post',
      `/api/v1/promotions/${proposalId}/actions/approve`,
      { expectedVersion: 99 },
      adminToken,
    ).expect(409);
    await send(
      'post',
      `/api/v1/promotions/${proposalId}/actions/approve`,
      { expectedVersion: 1 },
      adminToken,
    ).expect(200);
    await send(
      'post',
      `/api/v1/promotions/${proposalId}/actions/reject`,
      { expectedVersion: 2, reason: 'Too late' },
      adminToken,
    ).expect(409);
  });

  it('evaluations: instructor writes per period, student reads (row 12)', async () => {
    const mm = String(month).padStart(2, '0');
    const period = `${year}-${mm}-01`;
    const created = await send(
      'post',
      '/api/v1/evaluations',
      {
        studentId: studentProfileId,
        classId,
        period: `${year}-${mm}-15`,
        rating: 8.5,
        comment: 'Good progress',
      },
      instructorToken,
    ).expect(201);
    expect(created.body.data.rating).toBe(8.5);
    expect(created.body.data.period).toBe(period);

    await send(
      'post',
      '/api/v1/evaluations',
      { studentId: studentProfileId, classId, period, rating: 5 },
      instructorToken,
    ).expect(409);

    const listed = await get(
      `/api/v1/evaluations?studentId=${studentProfileId}`,
      studentToken,
    ).expect(200);
    expect(listed.body.data.items).toHaveLength(1);
    await get(`/api/v1/evaluations/${created.body.data.id}`, studentToken).expect(200);
    await get(`/api/v1/evaluations?studentId=${childProfileId}`, parentToken)
      .expect(200)
      .then((res) => expect(res.body.data.total).toBe(0));

    await send(
      'patch',
      `/api/v1/evaluations/${created.body.data.id}`,
      { rating: 9.25 },
      instructorToken,
    ).expect(200);

    // A well-formed but unknown class id answers the uniform 404 instead of a
    // raw FK violation (500) — regression for the classId validation.
    await send(
      'post',
      '/api/v1/evaluations',
      {
        studentId: studentProfileId,
        classId: '00000000-0000-4000-8000-000000000000',
        period,
        rating: 7,
      },
      instructorToken,
    ).expect(404);

    // An instructor evaluating for a foreign class answers uniform 404 (finding N3 regression).
    await send(
      'post',
      '/api/v1/evaluations',
      {
        studentId: studentProfileId,
        classId: otherClassId,
        period,
        rating: 7,
      },
      instructorToken,
    ).expect(404);

    // Admin cannot evaluate when student is not enrolled in otherClassId for that month -> 409.
    await send(
      'post',
      '/api/v1/evaluations',
      {
        studentId: studentProfileId,
        classId: otherClassId,
        period,
        rating: 9,
        comment: 'Admin evaluation for un-enrolled class',
      },
      adminToken,
    ).expect(409);
  });

  it('discount codes: CRUD, validation, and application on invoices (row 23)', async () => {
    const discountCode = `E2E${String(stamp).slice(-6)}`;
    const created = await send(
      'post',
      '/api/v1/discounts',
      {
        code: discountCode,
        description: '10% off',
        percentOff: 10,
        validFrom: '2026-01-01',
        validUntil: '2030-01-01',
      },
      adminToken,
    ).expect(201);
    const discountId = created.body.data.id as string;

    await send(
      'post',
      '/api/v1/discounts',
      {
        code: 'BOTH',
        percentOff: 10,
        amountOff: 50000,
        validFrom: '2026-01-01',
        validUntil: '2030-01-01',
      },
      adminToken,
    ).expect(400);
    await send(
      'post',
      '/api/v1/discounts',
      { code: discountCode, percentOff: 5, validFrom: '2026-01-01', validUntil: '2030-01-01' },
      adminToken,
    ).expect(409);

    const invoiced = await send(
      'post',
      '/api/v1/invoices',
      {
        studentId: studentProfileId,
        type: 'UNIFORM',
        items: [{ description: 'Uniform', quantity: 1, unitAmount: 500000 }],
        discountCode: discountCode.toLowerCase(),
      },
      adminToken,
    ).expect(201);
    expect(invoiced.body.data.discount).toBe(50000);
    expect(invoiced.body.data.total).toBe(450000);

    await send(
      'post',
      '/api/v1/invoices',
      {
        studentId: studentProfileId,
        type: 'OTHER',
        items: [{ description: 'X', quantity: 1, unitAmount: 100000 }],
        discountCode: 'NOSUCHCODE',
      },
      adminToken,
    ).expect(400);

    await send('patch', `/api/v1/discounts/${discountId}`, { isActive: false }, adminToken).expect(
      200,
    );
    await send('delete', `/api/v1/discounts/${discountId}`, {}, adminToken).expect(200);
    await get('/api/v1/discounts', instructorToken).expect(403);
  });

  it('reports: attendance, tuition, belts with role scoping (rows 26/27/28)', async () => {
    await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${reportScheduleId}/present`,
      { studentIds: [studentProfileId], status: 'PRESENT' },
      instructorToken,
    ).expect(200);
    await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${reportScheduleId}/present`,
      { studentIds: [childProfileId], status: 'LATE' },
      instructorToken,
    ).expect(200);

    const mm = String(month).padStart(2, '0');
    const attendance = await get(
      `/api/v1/admin/reports/attendance?month=${year}-${mm}`,
      adminToken,
    ).expect(200);
    const ownClassRow = (attendance.body.data as Array<Record<string, unknown>>).find(
      (row) => row.classId === classId,
    );
    expect(ownClassRow).toMatchObject({ sessionsHeld: 1, PRESENT: 1, LATE: 1 });

    const instructorAttendance = await get(
      `/api/v1/admin/reports/attendance?month=${year}-${mm}`,
      instructorToken,
    ).expect(200);
    const instructorRows = instructorAttendance.body.data as Array<Record<string, unknown>>;
    expect(instructorRows.some((row) => row.classId === otherClassId)).toBe(false);

    const tuition = await get(
      `/api/v1/admin/reports/tuition?month=${month}&year=${year}`,
      adminToken,
    ).expect(200);
    const unpaid = (tuition.body.data.byStatus as Array<{ status: string; invoices: number }>).find(
      (row) => row.status === 'UNPAID',
    );
    expect(unpaid?.invoices).toBeGreaterThanOrEqual(1);

    const belts = await get('/api/v1/admin/reports/belts', adminToken).expect(200);
    // The suite creates its own rank ladder on a CI-unseeded database.
    expect(
      (belts.body.data.distribution as Array<Record<string, unknown>>).length,
    ).toBeGreaterThanOrEqual(3);
    await get('/api/v1/admin/reports/belts', instructorToken).expect(200);
    await get('/api/v1/admin/reports/belts', studentToken).expect(403);
    await get(`/api/v1/admin/reports/tuition?month=${month}&year=${year}`, studentToken).expect(
      403,
    );
  });
});
