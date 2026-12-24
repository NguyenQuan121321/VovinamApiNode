import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { createApp } from '../../src/bootstrap';

describe('V20-04 Students, Classes, Enrollments & Training Schedules (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const stamp = Date.now();
  const password = 'Str0ngPass';

  let provinceAId = '';
  let provinceBId = '';
  let wardAId = '';
  let wardBId = '';
  let clubAId = '';
  let clubBId = '';
  let venueA1Id = '';
  let venueA2Id = '';
  let foreignVenueId = '';
  let rankId = 0;

  let adminToken = '';
  let masterAToken = '';
  let instructor1Token = '';
  let studentUserToken = '';

  let instructor1UserId = '';
  let instructor2UserId = '';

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
    const res = await send('post', '/api/v1/auth/login', { identifier: email, password }).expect(
      200,
    );
    return res.body.data.tokens.accessToken as string;
  };

  beforeAll(async () => {
    if (process.env.DATABASE_URL === undefined || process.env.DATABASE_URL === '') {
      throw new Error('DATABASE_URL must be set for e2e tests');
    }
    app = await createApp();
    await app.init();
    prisma = new PrismaClient();

    const [provA, provB] = await Promise.all([
      prisma.province.create({
        data: { code: `S4A${String(stamp).slice(-5)}`, name: 'V20-04 Prov A' },
      }),
      prisma.province.create({
        data: { code: `S4B${String(stamp).slice(-5)}`, name: 'V20-04 Prov B' },
      }),
    ]);
    provinceAId = provA.id;
    provinceBId = provB.id;

    const [wardA, wardB] = await Promise.all([
      prisma.ward.create({
        data: { provinceId: provinceAId, code: `WA-${String(stamp).slice(-5)}`, name: 'Ward A' },
      }),
      prisma.ward.create({
        data: { provinceId: provinceAId, code: `WB-${String(stamp).slice(-5)}`, name: 'Ward B' },
      }),
    ]);
    wardAId = wardA.id;
    wardBId = wardB.id;

    const [clubA, clubB] = await Promise.all([
      prisma.club.create({
        data: {
          wardId: wardAId,
          code: `CA-${String(stamp).slice(-5)}`,
          name: 'Club A',
          address: '10 Ward A St',
          scheduleSlots: [{ weekday: 2, startTime: '19:00', endTime: '20:30' }],
        },
      }),
      prisma.club.create({
        data: {
          wardId: wardBId,
          code: `CB-${String(stamp).slice(-5)}`,
          name: 'Club B',
          address: '20 Ward B St',
        },
      }),
    ]);
    clubAId = clubA.id;
    clubBId = clubB.id;

    const [vA1, vA2, vB] = await Promise.all([
      prisma.venue.create({
        data: { provinceId: provinceAId, name: 'Venue A1', locationKey: `VA1-${stamp}` },
      }),
      prisma.venue.create({
        data: { provinceId: provinceAId, name: 'Venue A2', locationKey: `VA2-${stamp}` },
      }),
      prisma.venue.create({
        data: { provinceId: provinceBId, name: 'Foreign Venue', locationKey: `VB-${stamp}` },
      }),
    ]);
    venueA1Id = vA1.id;
    venueA2Id = vA2.id;
    foreignVenueId = vB.id;

    const rank = await prisma.beltRank.create({
      data: {
        code: `V2004_${String(stamp).slice(-5)}`,
        name: 'V20-04 Rank',
        rankGroup: 'LAM',
        orderIndex: 80000 + (stamp % 10000),
      },
    });
    rankId = rank.id;

    const passwordHash = await bcrypt.hash(password, 10);
    const [adminRole, masterRole, instRole, studentRole] = await Promise.all([
      prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN' } }),
      prisma.role.findUniqueOrThrow({ where: { code: 'MASTER' } }),
      prisma.role.findUniqueOrThrow({ where: { code: 'INSTRUCTOR' } }),
      prisma.role.findUniqueOrThrow({ where: { code: 'STUDENT' } }),
    ]);

    const adminEmail = `v2004-admin-${stamp}@example.com`;
    const masterEmail = `v2004-master-${stamp}@example.com`;
    const inst1Email = `v2004-inst1-${stamp}@example.com`;
    const inst2Email = `v2004-inst2-${stamp}@example.com`;
    const studentEmail = `v2004-student-${stamp}@example.com`;

    const [adminP, masterP, inst1P, inst2P, studentP] = await Promise.all([
      prisma.person.create({ data: { fullName: 'Admin 04', email: adminEmail } }),
      prisma.person.create({ data: { fullName: 'Master A', email: masterEmail } }),
      prisma.person.create({ data: { fullName: 'Inst 1', email: inst1Email } }),
      prisma.person.create({ data: { fullName: 'Inst 2', email: inst2Email } }),
      prisma.person.create({ data: { fullName: 'Adult Self', email: studentEmail } }),
    ]);

    await prisma.user.create({
      data: {
        email: adminEmail,
        passwordHash,
        role: 'ADMIN',
        roleId: adminRole.id,
        personId: adminP.id,
        provinceId: provinceAId,
        scopeLevel: 'PROVINCE',
        emailVerifiedAt: new Date(),
      },
    });

    const masterProfile = await prisma.master.create({
      data: { personId: masterP.id, provinceId: provinceAId },
    });
    await prisma.masterWard.create({
      data: { masterId: masterProfile.id, wardId: wardAId },
    });
    await prisma.user.create({
      data: {
        email: masterEmail,
        passwordHash,
        role: 'DYNAMIC',
        roleId: masterRole.id,
        personId: masterP.id,
        provinceId: provinceAId,
        wardId: wardAId,
        scopeLevel: 'WARD',
        emailVerifiedAt: new Date(),
      },
    });

    await prisma.instructor.create({ data: { personId: inst1P.id, clubId: clubAId } });
    await prisma.instructor.create({ data: { personId: inst2P.id, clubId: clubAId } });

    const inst1User = await prisma.user.create({
      data: {
        email: inst1Email,
        passwordHash,
        role: 'INSTRUCTOR',
        roleId: instRole.id,
        personId: inst1P.id,
        provinceId: provinceAId,
        scopeLevel: 'ASSIGNED',
        emailVerifiedAt: new Date(),
      },
    });
    const inst2User = await prisma.user.create({
      data: {
        email: inst2Email,
        passwordHash,
        role: 'INSTRUCTOR',
        roleId: instRole.id,
        personId: inst2P.id,
        provinceId: provinceAId,
        scopeLevel: 'ASSIGNED',
        emailVerifiedAt: new Date(),
      },
    });
    instructor1UserId = inst1User.id;
    instructor2UserId = inst2User.id;

    await prisma.user.create({
      data: {
        email: studentEmail,
        passwordHash,
        role: 'STUDENT',
        roleId: studentRole.id,
        personId: studentP.id,
        provinceId: provinceAId,
        scopeLevel: 'SELF',
        emailVerifiedAt: new Date(),
      },
    });

    adminToken = await login(adminEmail);
    masterAToken = await login(masterEmail);
    instructor1Token = await login(inst1Email);
    studentUserToken = await login(studentEmail);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('validates <18 parent fields, optional email, immutable PATCH fields, and ScopeService', async () => {
    // Minor without parentName/parentPhone -> 400
    await send(
      'post',
      '/api/v1/students',
      { fullName: 'Minor No Parent', dob: '2014-05-01', gender: 'MALE', clubId: clubAId },
      adminToken,
    ).expect(400);

    // Client-supplied studentCode is rejected by global whitelist (400)
    await send(
      'post',
      '/api/v1/students',
      {
        fullName: 'Bad Code',
        dob: '2000-01-01',
        gender: 'MALE',
        clubId: clubAId,
        studentCode: 'VS-FAKE1',
      },
      adminToken,
    ).expect(400);

    // Minor with parentName/parentPhone and empty email succeeds
    const minorRes = await send(
      'post',
      '/api/v1/students',
      {
        fullName: 'Minor Valid',
        dob: '2014-05-01',
        gender: 'FEMALE',
        email: '',
        parentName: 'Parent Name',
        parentPhone: '+84901234567',
        clubId: clubAId,
      },
      masterAToken,
    ).expect(201);
    expect(minorRes.body.data.studentCode).toMatch(/^VS-/);
    expect(minorRes.body.data.parentPhone).toBe('0901234567');

    // Foreign-ward student (Club B) is invisible (404) to Master A
    const wardBStudent = await send(
      'post',
      '/api/v1/students',
      {
        fullName: 'Ward B Adult',
        dob: '1999-02-02',
        gender: 'MALE',
        clubId: clubBId,
      },
      adminToken,
    ).expect(201);
    await get(`/api/v1/students/${wardBStudent.body.data.id}`, masterAToken).expect(404);

    // PATCH preserves studentCode, personId, and currentBeltRankId (rejected by whitelist -> 400)
    await send(
      'patch',
      `/api/v1/students/${minorRes.body.data.id}`,
      { currentBeltRankId: rankId },
      adminToken,
    ).expect(400);
    await send(
      'patch',
      `/api/v1/students/${minorRes.body.data.id}`,
      { studentCode: 'VS-HACK' },
      adminToken,
    ).expect(400);

    // Adult self-linked student profile via linkedUserEmail
    const selfEmail = `v2004-student-${stamp}@example.com`;
    const adultRes = await send(
      'post',
      '/api/v1/students',
      {
        fullName: 'Adult Self',
        dob: '2000-01-15',
        gender: 'MALE',
        clubId: clubAId,
        linkedUserEmail: selfEmail,
      },
      adminToken,
    ).expect(201);
    const meList = await get('/api/v1/students', studentUserToken).expect(200);
    expect(meList.body.data.total).toBe(1);
    expect(meList.body.data.items[0].id).toBe(adultRes.body.data.id);
  });

  it('creates classes with required club/venue/instructor/tuition, guards capacity shrink, and handles DELETE', async () => {
    // Foreign-province venue -> 404
    await send(
      'post',
      '/api/v1/classes',
      {
        clubId: clubAId,
        name: 'Bad Venue Class',
        instructorId: instructor1UserId,
        defaultVenueId: foreignVenueId,
        capacity: 10,
        defaultTuition: 300000,
      },
      adminToken,
    ).expect(404);

    // Valid class with capacity 1 and per-class scheduleSlots
    const cls1Res = await send(
      'post',
      '/api/v1/classes',
      {
        clubId: clubAId,
        name: `Class One ${stamp}`,
        instructorId: instructor1UserId,
        defaultVenueId: venueA1Id,
        capacity: 1,
        defaultTuition: 400000,
        scheduleSlots: [{ weekday: 1, startTime: '18:00', endTime: '19:30' }],
      },
      masterAToken,
    ).expect(201);
    const class1Id = cls1Res.body.data.id as string;

    // Unused class deletes cleanly (200)
    const unusedCls = await send(
      'post',
      '/api/v1/classes',
      {
        clubId: clubAId,
        name: `Unused Class ${stamp}`,
        instructorId: instructor2UserId,
        defaultVenueId: venueA2Id,
        capacity: 5,
        defaultTuition: 350000,
      },
      adminToken,
    ).expect(201);
    await send('delete', `/api/v1/classes/${unusedCls.body.data.id}`, {}, adminToken).expect(200);

    // Atomic student + enrollment succeeds for 1st student
    const atomicOk = await send(
      'post',
      '/api/v1/students',
      {
        fullName: 'Atomic Student 1',
        dob: '2001-03-01',
        gender: 'MALE',
        classId: class1Id,
        rankId,
        joinedOn: '2026-12-20',
      },
      adminToken,
    ).expect(201);
    expect(atomicOk.body.data.enrollment.classId).toBe(class1Id);

    // Atomic student + enrollment rolls back cleanly when class capacity (1) is full
    const beforeCount = await prisma.studentProfile.count({
      where: { fullName: 'Atomic Rollback Student' },
    });
    expect(beforeCount).toBe(0);
    await send(
      'post',
      '/api/v1/students',
      {
        fullName: 'Atomic Rollback Student',
        dob: '2001-03-02',
        gender: 'FEMALE',
        classId: class1Id,
        joinedOn: '2026-12-21',
      },
      adminToken,
    ).expect(409);
    const afterCount = await prisma.studentProfile.count({
      where: { fullName: 'Atomic Rollback Student' },
    });
    expect(afterCount).toBe(0);

    // Instructor 1 reads own student without contact fields (7.4)
    const instView = await get(
      `/api/v1/students/${atomicOk.body.data.id}`,
      instructor1Token,
    ).expect(200);
    expect(instView.body.data).not.toHaveProperty('phone');
    expect(instView.body.data).not.toHaveProperty('parentPhone');

    // Class with enrollment cannot be deleted (409)
    await send('delete', `/api/v1/classes/${class1Id}`, {}, adminToken).expect(409);
  });

  it('enforces enrollment interval capacity, GiST overlap, leftOn cutoff, future cancel, and batch-transfer', async () => {
    const clsA = await send(
      'post',
      '/api/v1/classes',
      {
        clubId: clubAId,
        name: `Enroll Src ${stamp}`,
        instructorId: instructor1UserId,
        defaultVenueId: venueA1Id,
        capacity: 2,
        defaultTuition: 300000,
      },
      adminToken,
    ).expect(201);
    const clsB = await send(
      'post',
      '/api/v1/classes',
      {
        clubId: clubAId,
        name: `Enroll Dst ${stamp}`,
        instructorId: instructor2UserId,
        defaultVenueId: venueA2Id,
        capacity: 1,
        defaultTuition: 350000,
      },
      adminToken,
    ).expect(201);

    const st1 = await send(
      'post',
      '/api/v1/students',
      { fullName: 'Transfer One', dob: '2002-01-01', gender: 'MALE', clubId: clubAId },
      adminToken,
    ).expect(201);
    const st2 = await send(
      'post',
      '/api/v1/students',
      { fullName: 'Transfer Two', dob: '2002-02-02', gender: 'FEMALE', clubId: clubAId },
      adminToken,
    ).expect(201);

    const e1 = await send(
      'post',
      '/api/v1/enrollments',
      { studentId: st1.body.data.id, classId: clsA.body.data.id, joinedOn: '2026-12-01' },
      adminToken,
    ).expect(201);
    const e2 = await send(
      'post',
      '/api/v1/enrollments',
      { studentId: st2.body.data.id, classId: clsA.body.data.id, joinedOn: '2026-12-01' },
      adminToken,
    ).expect(201);

    // Overlapping enrollment in same class -> 409
    await send(
      'post',
      '/api/v1/enrollments',
      { studentId: st1.body.data.id, classId: clsA.body.data.id, joinedOn: '2026-12-10' },
      adminToken,
    ).expect(409);

    // Capacity shrink below 2 -> 409
    await send('patch', `/api/v1/classes/${clsA.body.data.id}`, { capacity: 1 }, adminToken).expect(
      409,
    );

    // Batch transfer 2 enrollments into capacity-1 clsB: 1 updates, 1 fails, failed old stays open
    const transfer = await send(
      'post',
      '/api/v1/enrollments/batch-transfer',
      {
        targetClassId: clsB.body.data.id,
        ids: [e1.body.data.id, e2.body.data.id],
        effectiveDate: '2026-12-20',
      },
      adminToken,
    ).expect(200);
    expect(transfer.body.data.updated).toBe(1);
    expect(transfer.body.data.failedIds).toHaveLength(1);
    const failedId = transfer.body.data.failedIds[0] as string;
    const failedDetail = await get(`/api/v1/enrollments/${failedId}`, adminToken).expect(200);
    expect(failedDetail.body.data.leftOn).toBeNull();

    // Future unused enrollment can be cancelled via DELETE ?reason=...
    const stFuture = await send(
      'post',
      '/api/v1/students',
      { fullName: 'Future Cancel', dob: '2002-03-03', gender: 'MALE', clubId: clubAId },
      adminToken,
    ).expect(201);
    const futureDate = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const eFuture = await send(
      'post',
      '/api/v1/enrollments',
      { studentId: stFuture.body.data.id, classId: clsA.body.data.id, joinedOn: futureDate },
      adminToken,
    ).expect(201);
    const cancelled = await send(
      'delete',
      `/api/v1/enrollments/${eFuture.body.data.id}?reason=SwitchedClass`,
      {},
      adminToken,
    ).expect(200);
    expect(cancelled.body.data.status).toBe('CANCELLED');
  });

  it('manages training schedules, overlap conflicts, attendance lock, and club sync-schedules (R3)', async () => {
    const cls1 = await send(
      'post',
      '/api/v1/classes',
      {
        clubId: clubAId,
        name: `Sched Class 1 ${stamp}`,
        instructorId: instructor1UserId,
        defaultVenueId: venueA1Id,
        capacity: 20,
        defaultTuition: 300000,
        scheduleSlots: [{ weekday: 1, startTime: '06:00', endTime: '07:30' }],
      },
      adminToken,
    ).expect(201);
    const cls2 = await send(
      'post',
      '/api/v1/classes',
      {
        clubId: clubAId,
        name: `Sched Class 2 ${stamp}`,
        instructorId: instructor1UserId, // same instructor
        defaultVenueId: venueA2Id,
        capacity: 20,
        defaultTuition: 300000,
      },
      adminToken,
    ).expect(201);

    // Create early-morning VN schedule (06:00 ICT = 23:00 previous UTC day): sessionDate stays 2027-01-04
    const s1 = await send(
      'post',
      '/api/v1/schedules',
      {
        classId: cls1.body.data.id,
        sessionDate: '2027-01-04',
        startTime: '06:00',
        endTime: '07:30',
      },
      instructor1Token,
    ).expect(201);
    expect(s1.body.data.sessionDate).toBe('2027-01-04');
    expect(s1.body.data.startTime).toBe('06:00');

    // Same class overlap -> 409
    await send(
      'post',
      '/api/v1/schedules',
      {
        classId: cls1.body.data.id,
        sessionDate: '2027-01-04',
        startTime: '07:00',
        endTime: '08:00',
        venueId: venueA2Id,
      },
      adminToken,
    ).expect(409);

    // Same instructor overlap on cls2 -> 409
    await send(
      'post',
      '/api/v1/schedules',
      {
        classId: cls2.body.data.id,
        sessionDate: '2027-01-04',
        startTime: '07:00',
        endTime: '08:00',
        venueId: venueA2Id,
      },
      adminToken,
    ).expect(409);

    // Same venue overlap with instructor2 on venueA1 -> 409
    const cls3 = await send(
      'post',
      '/api/v1/classes',
      {
        clubId: clubAId,
        name: `Sched Class 3 ${stamp}`,
        instructorId: instructor2UserId,
        defaultVenueId: venueA1Id,
        capacity: 20,
        defaultTuition: 300000,
      },
      adminToken,
    ).expect(201);
    await send(
      'post',
      '/api/v1/schedules',
      {
        classId: cls3.body.data.id,
        sessionDate: '2027-01-04',
        startTime: '07:00',
        endTime: '08:00',
      },
      adminToken,
    ).expect(409);

    // Closed attendance session locks schedule update/delete (409)
    await prisma.attendanceSession.create({
      data: {
        scheduleId: s1.body.data.id,
        classId: cls1.body.data.id,
        status: 'CLOSED',
        closedAt: new Date(),
        closedBy: instructor1UserId,
      },
    });
    await send(
      'patch',
      `/api/v1/schedules/${s1.body.data.id}`,
      { startTime: '06:15', endTime: '07:45' },
      adminToken,
    ).expect(409);
    await send('delete', `/api/v1/schedules/${s1.body.data.id}`, {}, adminToken).expect(409);

    // Sync club schedules (R3: uses per-class slots + club fallback, skips conflicts)
    const synced = await send(
      'post',
      `/api/v1/clubs/${clubAId}/sync-schedules`,
      { startDate: '2027-01-04', weeks: 1 },
      adminToken,
    ).expect(200);
    expect(synced.body.data.created).toBeGreaterThanOrEqual(1);
    expect(synced.body.data.skippedConflicts).toBeGreaterThanOrEqual(1);
  });

  it('supports scoped club/admin parent-link listing and unlink for verified links (BUG-01)', async () => {
    const parentEmail = `v2004-parent-${stamp}@example.com`;
    const parentRole = await prisma.role.findUniqueOrThrow({ where: { code: 'PARENT' } });
    const parentPerson = await prisma.person.create({
      data: { fullName: 'Parent 04', email: parentEmail, phone: `094${String(stamp).slice(-7)}` },
    });
    const parentUser = await prisma.user.create({
      data: {
        email: parentEmail,
        passwordHash: await bcrypt.hash(password, 10),
        role: 'PARENT',
        roleId: parentRole.id,
        personId: parentPerson.id,
        provinceId: provinceAId,
        scopeLevel: 'SELF',
        emailVerifiedAt: new Date(),
      },
    });
    const parentToken = await login(parentEmail);

    // Minor in clubB (wardB — out of scope for masterA who owns wardA only).
    const minorRes = await send(
      'post',
      '/api/v1/students',
      {
        fullName: `Minor Link ${stamp}`,
        dob: '2014-06-01',
        gender: 'MALE',
        clubId: clubBId,
        parentName: 'Parent 04',
        parentPhone: '0909876543',
      },
      adminToken,
    ).expect(201);
    const minorId = minorRes.body.data.id as string;
    const inviteCode = minorRes.body.data.inviteCode as string;

    // Parent links via invite code and reads child (200).
    await send('post', '/api/v1/parents/link', { inviteCode }, parentToken).expect(201);
    await get(`/api/v1/students/${minorId}`, parentToken).expect(200);

    // Parent self-unlink remains 409 for verified links.
    await send('delete', `/api/v1/parents/links/${minorId}`, {}, parentToken).expect(409);

    // ADMIN lists linked parents (200).
    const adminList = await get(`/api/v1/students/${minorId}/parents`, adminToken).expect(200);
    expect(adminList.body.data).toHaveLength(1);
    expect(adminList.body.data[0].parentUserId).toBe(parentUser.id);
    expect(adminList.body.data[0].verified).toBe(true);

    // Cross-ward MASTER gets uniform 404 on both GET and DELETE.
    await get(`/api/v1/students/${minorId}/parents`, masterAToken).expect(404);
    await send(
      'delete',
      `/api/v1/students/${minorId}/parents/${parentUser.id}`,
      {},
      masterAToken,
    ).expect(404);

    // INSTRUCTOR, STUDENT, and PARENT receive 403 on both GET and DELETE.
    for (const deniedToken of [instructor1Token, studentUserToken, parentToken]) {
      await get(`/api/v1/students/${minorId}/parents`, deniedToken).expect(403);
      await send(
        'delete',
        `/api/v1/students/${minorId}/parents/${parentUser.id}`,
        {},
        deniedToken,
      ).expect(403);
    }

    // ADMIN unlinks verified link (200), repeat returns 404, parent immediately loses access (404).
    const unlinkRes = await send(
      'delete',
      `/api/v1/students/${minorId}/parents/${parentUser.id}?reason=${encodeURIComponent('Club offboarding')}`,
      {},
      adminToken,
    ).expect(200);
    expect(unlinkRes.body.data).toEqual({
      unlinked: true,
      studentId: minorId,
      parentUserId: parentUser.id,
    });
    await send(
      'delete',
      `/api/v1/students/${minorId}/parents/${parentUser.id}`,
      {},
      adminToken,
    ).expect(404);
    await get(`/api/v1/students/${minorId}`, parentToken).expect(404);
    const remainingChildren = await get('/api/v1/parents/me/children', parentToken).expect(200);
    expect(remainingChildren.body.data).toEqual([]);
  });
});
