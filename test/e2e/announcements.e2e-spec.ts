import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../../src/bootstrap';

/**
 * V20-08 Announcements lifecycle & audience scoping (plan sections 6, 8; UC-31):
 * - POST /announcements creates a DRAFT (author/ADMIN only; hidden from STUDENT/PARENT).
 * - PATCH/DELETE only allowed on DRAFT (409 after publish).
 * - POST /announcements/:id/actions/process checks expectedVersion, transitions
 *   DRAFT -> PUBLISHED, creates a notification, and fans out notification_recipients.
 */
describe('Announcements (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const stamp = Date.now();
  const password = 'Str0ngPass';
  const users = {
    admin: `admin-${stamp}@example.com`,
    instructor: `instructor-${stamp}@example.com`,
    instructorB: `instructor-b-${stamp}@example.com`,
    student: `student-${stamp}@example.com`,
    studentB: `student-b-${stamp}@example.com`,
    parent: `parent-${stamp}@example.com`,
    parentB: `parent-b-${stamp}@example.com`,
  };
  let adminToken = '';
  let studentToken = '';
  let studentBToken = '';
  let parentToken = '';
  let parentBToken = '';
  let instructorToken = '';
  let classId = '';
  let otherClassId = '';
  let clubWideId = '';
  let classAnnouncementId = '';
  let draftOnlyId = '';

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
    const rows: Array<[keyof typeof users, 'ADMIN' | 'STUDENT' | 'PARENT' | 'INSTRUCTOR']> = [
      ['admin', 'ADMIN'],
      ['instructor', 'INSTRUCTOR'],
      ['instructorB', 'INSTRUCTOR'],
      ['student', 'STUDENT'],
      ['studentB', 'STUDENT'],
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

    const instructorId = (
      await prisma.user.findUniqueOrThrow({ where: { email: users.instructor } })
    ).id;
    const suffix = `${stamp}`.slice(-6);
    const inviteCode = (tag: string): string => `${stamp}`.slice(-4).padStart(4, '0') + tag;

    const enrolled = await prisma.studentProfile.create({
      data: {
        userId: (await prisma.user.findUniqueOrThrow({ where: { email: users.student } })).id,
        fullName: 'Enrolled Student',
        dob: new Date('2006-01-01'),
        gender: 'MALE',
        status: 'ACTIVE',
        inviteCode: inviteCode('EN'),
        parentLinks: {
          create: {
            parentUserId: (await prisma.user.findUniqueOrThrow({ where: { email: users.parent } }))
              .id,
            verified: true,
          },
        },
      },
    });
    await prisma.studentProfile.create({
      data: {
        userId: (await prisma.user.findUniqueOrThrow({ where: { email: users.studentB } })).id,
        fullName: 'Other Student',
        dob: new Date('2007-01-01'),
        gender: 'FEMALE',
        status: 'ACTIVE',
        inviteCode: inviteCode('OT'),
      },
    });

    const cls = await prisma.class.create({
      data: { name: `Announcement class ${suffix}`, instructorId, capacity: 30 },
    });
    classId = cls.id;
    const other = await prisma.class.create({
      data: {
        name: `Other class ${suffix}`,
        instructorId: (await prisma.user.findUniqueOrThrow({ where: { email: users.instructorB } }))
          .id,
        capacity: 30,
      },
    });
    otherClassId = other.id;
    await prisma.enrollment.create({
      data: { studentId: enrolled.id, classId },
    });

    adminToken = await login(users.admin);
    instructorToken = await login(users.instructor);
    studentToken = await login(users.student);
    studentBToken = await login(users.studentB);
    parentToken = await login(users.parent);
    parentBToken = await login(users.parentB);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('creates a DRAFT club-wide announcement and rejects non-admin writers', async () => {
    const res = await send(
      'post',
      '/api/v1/announcements',
      {
        title: 'Club trip',
        body: 'A picnic next month. Sign up at the front desk.',
        audience: 'ALL',
      },
      adminToken,
    ).expect(201);
    expect(res.body.data).toMatchObject({
      audience: 'ALL',
      classId: null,
      className: null,
      status: 'DRAFT',
      version: 1,
    });
    clubWideId = res.body.data.id as string;

    // Students do not see DRAFT announcements in feed or detail.
    await get(`/api/v1/announcements/${clubWideId}`, studentToken).expect(404);

    await send(
      'post',
      '/api/v1/announcements',
      { title: 'Nope', body: 'Students cannot post', audience: 'ALL' },
      studentToken,
    ).expect(403);
    await send('post', '/api/v1/announcements', {
      title: 'Nope',
      body: 'Anonymous',
      audience: 'ALL',
    }).expect(401);
  });

  it('creates a class announcement and enforces audience/classId consistency', async () => {
    const res = await send(
      'post',
      '/api/v1/announcements',
      {
        title: 'Schedule change',
        body: 'Thursday training moves to 18:30 this week only.',
        audience: 'CLASS',
        classId,
      },
      adminToken,
    ).expect(201);
    expect(res.body.data).toMatchObject({
      audience: 'CLASS',
      classId,
      className: expect.any(String),
      status: 'DRAFT',
    });
    classAnnouncementId = res.body.data.id as string;

    await send(
      'post',
      '/api/v1/announcements',
      { title: 'X', body: 'Y', audience: 'ALL', classId },
      adminToken,
    ).expect(400);
    await send(
      'post',
      '/api/v1/announcements',
      { title: 'X', body: 'Y', audience: 'CLASS' },
      adminToken,
    ).expect(400);
    await send(
      'post',
      '/api/v1/announcements',
      { title: 'X', body: 'Y', audience: 'CLASS', classId: 'not-a-uuid' },
      adminToken,
    ).expect(400);
    await send(
      'post',
      '/api/v1/announcements',
      {
        title: 'X',
        body: 'Y',
        audience: 'CLASS',
        classId: '00000000-0000-4000-8000-000000000000',
      },
      adminToken,
    ).expect(404);
  });

  it('updates and deletes DRAFT announcements before publishing', async () => {
    const draft = await send(
      'post',
      '/api/v1/announcements',
      { title: 'Temp draft', body: 'To be edited then deleted', audience: 'ALL' },
      adminToken,
    ).expect(201);
    draftOnlyId = draft.body.data.id as string;

    const updated = await send(
      'patch',
      `/api/v1/announcements/${draftOnlyId}`,
      { title: 'Temp draft edited' },
      adminToken,
    ).expect(200);
    expect(updated.body.data).toMatchObject({ title: 'Temp draft edited', version: 2 });

    await send('delete', `/api/v1/announcements/${draftOnlyId}`, {}, studentToken).expect(403);
    await send('delete', `/api/v1/announcements/${draftOnlyId}`, {}, adminToken).expect(200);
    await send('delete', `/api/v1/announcements/${draftOnlyId}`, {}, adminToken).expect(404);
  });

  it('publishes drafts via actions/process and scopes published feeds (plan 8)', async () => {
    const otherRes = await send(
      'post',
      '/api/v1/announcements',
      {
        title: 'Other class only',
        body: 'Secret for the other class.',
        audience: 'CLASS',
        classId: otherClassId,
      },
      adminToken,
    ).expect(201);
    const otherAnnId = otherRes.body.data.id as string;

    // Publish all three announcements with optimistic-lock expectedVersion = 1.
    await send(
      'post',
      `/api/v1/announcements/${clubWideId}/actions/process`,
      { expectedVersion: 99 },
      adminToken,
    ).expect(409);

    const pubAll = await send(
      'post',
      `/api/v1/announcements/${clubWideId}/actions/process`,
      { expectedVersion: 1 },
      adminToken,
    ).expect(200);
    expect(pubAll.body.data).toMatchObject({ status: 'PUBLISHED', version: 2 });

    await send(
      'post',
      `/api/v1/announcements/${classAnnouncementId}/actions/process`,
      { expectedVersion: 1 },
      adminToken,
    ).expect(200);
    await send(
      'post',
      `/api/v1/announcements/${otherAnnId}/actions/process`,
      { expectedVersion: 1 },
      adminToken,
    ).expect(200);

    // Post-publish edit or delete answers 409 Conflict.
    await send(
      'patch',
      `/api/v1/announcements/${clubWideId}`,
      { title: 'Too late' },
      adminToken,
    ).expect(409);
    await send('delete', `/api/v1/announcements/${clubWideId}`, {}, adminToken).expect(409);

    const ids = async (token: string): Promise<string[]> => {
      const res = await get('/api/v1/announcements?limit=100', token).expect(200);
      return (res.body.data.items as Array<{ id: string }>).map((i) => i.id);
    };

    const adminFeed = await ids(adminToken);
    expect(adminFeed).toContain(clubWideId);
    expect(adminFeed).toContain(classAnnouncementId);

    for (const token of [instructorToken, studentToken, parentToken]) {
      const feed = await ids(token);
      expect(feed).toContain(clubWideId);
      expect(feed).toContain(classAnnouncementId);
      expect(feed).not.toContain(otherAnnId);
    }

    for (const token of [studentBToken, parentBToken]) {
      const feed = await ids(token);
      expect(feed).toContain(clubWideId);
      expect(feed).not.toContain(classAnnouncementId);
    }
  });

  it('paginates the feed with the standard envelope', async () => {
    const res = await get('/api/v1/announcements?page=1&limit=1', studentToken).expect(200);
    expect(res.body.data.total).toBeGreaterThanOrEqual(2);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.page).toBe(1);
    expect(res.body.data.limit).toBe(1);
  });
});
