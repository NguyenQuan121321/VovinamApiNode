import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../../src/bootstrap';

/**
 * V20-05 acceptance E2E:
 * - Attendance read surface (`GET /attendance`, `GET /attendance/:id`)
 * - Full attendance workflow (`dates`, `sessions`, `present`, `undo`, `close` with
 *   EXCUSED/ABSENT, `correct`, `unlock-request`, `unlock-approve`, R6 post-unlock
 *   CORRECTION trail, and DB-level `attendance_changes` append-only immutability)
 * - Leave requests (`/leaves` CRUD, `scheduleId` validation, `expectedVersion` 409)
 * - Evaluations (`/evaluations` + `GET /:id`, period normalization, month enrollment
 *   overlap check, `numeric(4,2)` 0..10 rating, instructor own-class scoping)
 */
describe('V20-05 Attendance Workflow, Leaves & Evaluations (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const stamp = Date.now();
  const password = 'Str0ngPass!';

  let adminToken = '';
  let masterWard1Token = '';
  let masterWard2Token = '';
  let instructorToken = '';
  let foreignInstructorToken = '';
  let student1Token = '';

  let provinceId = '';
  let ward1Id = '';
  let ward2Id = '';
  let club1Id = '';
  let club2Id = '';
  let venueId = '';
  let class1Id = '';
  let class2Id = '';
  let student1Id = '';
  let student2Id = '';
  let pastScheduleId = '';
  let futureScheduleId = '';
  let notStartedScheduleId = '';
  let cancelledScheduleId = '';
  let entry1Id = '';

  const pastDateStr = '2026-02-10';
  const futureDate = new Date(Date.now() + 7 * 86_400_000);
  const futureDateStr = futureDate.toISOString().slice(0, 10);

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
      data: { code: `V5P${String(stamp).slice(-6)}`, name: 'V20-05 Province' },
    });
    provinceId = prov.id;

    const ward1 = await prisma.ward.create({
      data: { provinceId, code: `W1-${String(stamp).slice(-6)}`, name: 'Ward 1' },
    });
    const ward2 = await prisma.ward.create({
      data: { provinceId, code: `W2-${String(stamp).slice(-6)}`, name: 'Ward 2' },
    });
    ward1Id = ward1.id;
    ward2Id = ward2.id;

    const club1 = await prisma.club.create({
      data: {
        wardId: ward1Id,
        code: `C1-${String(stamp).slice(-6)}`,
        name: 'Club 1',
        address: 'Addr 1',
      },
    });
    const club2 = await prisma.club.create({
      data: {
        wardId: ward2Id,
        code: `C2-${String(stamp).slice(-6)}`,
        name: 'Club 2',
        address: 'Addr 2',
      },
    });
    club1Id = club1.id;
    club2Id = club2.id;

    const venue = await prisma.venue.create({
      data: { provinceId, name: 'V20-05 Hall', locationKey: `v5-hall-${stamp}` },
    });
    venueId = venue.id;

    const createAccount = async (
      prefix: string,
      role: 'ADMIN' | 'MASTER' | 'INSTRUCTOR' | 'STUDENT',
      scopeLevel: 'PROVINCE' | 'WARD' | 'ASSIGNED' | 'SELF',
      fullName: string,
      wardId?: string,
    ) => {
      const email = `v5-${prefix}-${stamp}@example.com`;
      const person = await prisma.person.create({ data: { fullName, email } });
      const user = await prisma.user.create({
        data: {
          email,
          passwordHash,
          role: role === 'MASTER' ? 'DYNAMIC' : role,
          roleId: roleMap.get(role),
          provinceId,
          wardId: wardId ?? null,
          scopeLevel,
          personId: person.id,
          emailVerifiedAt: new Date(),
        },
      });
      return { user, person, email };
    };

    const adminAcc = await createAccount('admin', 'ADMIN', 'PROVINCE', 'Admin V5');
    const master1Acc = await createAccount('master1', 'MASTER', 'WARD', 'Master One', ward1Id);
    const master2Acc = await createAccount('master2', 'MASTER', 'WARD', 'Master Two', ward2Id);
    const instAcc = await createAccount('inst1', 'INSTRUCTOR', 'ASSIGNED', 'Coach One');
    const foreignInstAcc = await createAccount('inst2', 'INSTRUCTOR', 'ASSIGNED', 'Coach Two');
    const stu1Acc = await createAccount('stu1', 'STUDENT', 'SELF', 'Student One');

    const m1 = await prisma.master.create({
      data: { personId: master1Acc.person.id, provinceId },
    });
    await prisma.masterWard.create({ data: { masterId: m1.id, wardId: ward1Id } });

    const m2 = await prisma.master.create({
      data: { personId: master2Acc.person.id, provinceId },
    });
    await prisma.masterWard.create({ data: { masterId: m2.id, wardId: ward2Id } });

    await prisma.instructor.create({ data: { personId: instAcc.person.id, clubId: club1Id } });
    await prisma.instructor.create({
      data: { personId: foreignInstAcc.person.id, clubId: club2Id },
    });

    adminToken = await login(adminAcc.email);
    masterWard1Token = await login(master1Acc.email);
    masterWard2Token = await login(master2Acc.email);
    instructorToken = await login(instAcc.email);
    foreignInstructorToken = await login(foreignInstAcc.email);
    student1Token = await login(stu1Acc.email);

    const c1 = await prisma.class.create({
      data: {
        name: 'Class Ward 1',
        clubId: club1Id,
        instructorId: instAcc.user.id,
        defaultVenueId: venueId,
        capacity: 30,
      },
    });
    const c2 = await prisma.class.create({
      data: {
        name: 'Class Ward 2',
        clubId: club2Id,
        instructorId: foreignInstAcc.user.id,
        defaultVenueId: venueId,
        capacity: 30,
      },
    });
    class1Id = c1.id;
    class2Id = c2.id;

    const s1 = await prisma.studentProfile.create({
      data: {
        userId: stu1Acc.user.id,
        personId: stu1Acc.person.id,
        studentCode: `VS5A${String(stamp).slice(-4)}`,
        provinceId,
        clubId: club1Id,
        fullName: 'Student One',
        dob: new Date('2004-04-04'),
        gender: 'MALE',
        inviteCode: `S5A${String(stamp).slice(-5)}`,
        status: 'ACTIVE',
      },
    });
    const s2 = await prisma.studentProfile.create({
      data: {
        studentCode: `VS5B${String(stamp).slice(-4)}`,
        provinceId,
        clubId: club1Id,
        fullName: 'Student Two',
        dob: new Date('2005-05-05'),
        gender: 'FEMALE',
        inviteCode: `S5B${String(stamp).slice(-5)}`,
        status: 'ACTIVE',
      },
    });
    student1Id = s1.id;
    student2Id = s2.id;

    // Both students enrolled in class1 from 2026-02-01 (covering past 2026-02-10 and future)
    await prisma.enrollment.createMany({
      data: [
        { studentId: student1Id, classId: class1Id, enrolledAt: new Date('2026-02-01T00:00:00Z') },
        { studentId: student2Id, classId: class1Id, enrolledAt: new Date('2026-02-01T00:00:00Z') },
      ],
    });

    // Past ended schedule for full attendance workflow
    const pastSch = await prisma.trainingSchedule.create({
      data: {
        classId: class1Id,
        instructorId: instAcc.user.id,
        venueId,
        sessionDate: new Date(`${pastDateStr}T00:00:00.000Z`),
        startsAt: new Date(`${pastDateStr}T11:00:00.000Z`),
        endsAt: new Date(`${pastDateStr}T12:30:00.000Z`),
        status: 'SCHEDULED',
      },
    });
    pastScheduleId = pastSch.id;

    // Future schedule for leave requests & not-started guard
    const futDayUtc = new Date(`${futureDateStr}T00:00:00.000Z`);
    const futSch = await prisma.trainingSchedule.create({
      data: {
        classId: class1Id,
        instructorId: instAcc.user.id,
        venueId,
        sessionDate: futDayUtc,
        startsAt: new Date(futDayUtc.getTime() + 11 * 3_600_000),
        endsAt: new Date(futDayUtc.getTime() + 12.5 * 3_600_000),
        status: 'SCHEDULED',
      },
    });
    futureScheduleId = futSch.id;

    const notStartedSch = await prisma.trainingSchedule.create({
      data: {
        classId: class1Id,
        instructorId: instAcc.user.id,
        venueId,
        sessionDate: new Date(`${futureDateStr}T00:00:00.000Z`),
        startsAt: new Date(futDayUtc.getTime() + 14 * 3_600_000),
        endsAt: new Date(futDayUtc.getTime() + 15.5 * 3_600_000),
        status: 'SCHEDULED',
      },
    });
    notStartedScheduleId = notStartedSch.id;

    const cancelledSch = await prisma.trainingSchedule.create({
      data: {
        classId: class1Id,
        instructorId: instAcc.user.id,
        venueId,
        sessionDate: new Date('2026-02-11T00:00:00.000Z'),
        startsAt: new Date('2026-02-11T11:00:00.000Z'),
        endsAt: new Date('2026-02-11T12:30:00.000Z'),
        status: 'CANCELLED',
      },
    });
    cancelledScheduleId = cancelledSch.id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('executes full attendance workflow, R6 post-unlock CORRECTION trail, and DB immutability', async () => {
    // 1. Dates & sessions discovery
    const datesRes = await get(
      '/api/v1/attendance-workflow/dates?month=2026-02',
      instructorToken,
    ).expect(200);
    expect(datesRes.body.data.dates).toContain(pastDateStr);

    const sessionsRes = await get(
      `/api/v1/attendance-workflow/sessions?date=${pastDateStr}`,
      instructorToken,
    ).expect(200);
    expect(
      sessionsRes.body.data.items.some(
        (i: { scheduleId: string }) => i.scheduleId === pastScheduleId,
      ),
    ).toBe(true);

    // Foreign-ward master gets 404 on roster
    await get(`/api/v1/attendance-workflow/sessions/${pastScheduleId}`, masterWard2Token).expect(
      404,
    );

    // Pre-approve a leave for student2 on pastScheduleId so closeSession marks student2 EXCUSED
    await prisma.leaveRequest.create({
      data: {
        studentId: student2Id,
        classId: class1Id,
        scheduleId: pastScheduleId,
        sessionDate: new Date(`${pastDateStr}T00:00:00.000Z`),
        reason: 'Approved fever excuse',
        status: 'APPROVED',
      },
    });

    const rosterRes = await get(
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}`,
      instructorToken,
    ).expect(200);
    expect(rosterRes.body.data.summary.totalEligible).toBe(2);
    const s2Row = (
      rosterRes.body.data.roster as Array<{ studentId: string; hasApprovedLeave: boolean }>
    ).find((r) => r.studentId === student2Id);
    expect(s2Row?.hasApprovedLeave).toBe(true);

    // 2. Reject present on not-started and cancelled schedules (409)
    await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${notStartedScheduleId}/present`,
      { studentIds: [student1Id] },
      instructorToken,
    ).expect(409);
    await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${cancelledScheduleId}/present`,
      { studentIds: [student1Id] },
      instructorToken,
    ).expect(409);

    // 3. Mark student1 PRESENT, then UNDO back to UNMARKED
    const mark1 = await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}/present`,
      { studentIds: [student1Id], status: 'PRESENT', note: 'Arrived' },
      instructorToken,
    ).expect(200);
    expect(mark1.body.data.postUnlockTracked).toBe(false);
    entry1Id = mark1.body.data.items[0].id as string;

    const undoRes = await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}/undo`,
      { studentId: student1Id, reason: 'Marked wrong student initially' },
      instructorToken,
    ).expect(200);
    expect(undoRes.body.data.entry.status).toBe('UNMARKED');
    expect(undoRes.body.data.change.action).toBe('UNDO');

    // 4. Close before endsAt -> 409; close past schedule -> student2 EXCUSED, student1 ABSENT
    await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${notStartedScheduleId}/close`,
      { confirm: true },
      instructorToken,
    ).expect(409);

    const closeRes = await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}/close`,
      { confirm: true },
      instructorToken,
    ).expect(200);
    expect(closeRes.body.data).toMatchObject({
      status: 'CLOSED',
      scheduleStatus: 'COMPLETED',
      excusedCount: 1,
      absentCount: 1,
    });

    // 5. Correct closed entry: INSTRUCTOR forbidden (403), foreign-ward MASTER 404, in-ward MASTER 200
    await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}/correct`,
      { studentId: student1Id, status: 'LATE', reason: 'Was at gate' },
      instructorToken,
    ).expect(403);
    await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}/correct`,
      { studentId: student1Id, status: 'LATE', reason: 'Foreign master' },
      masterWard2Token,
    ).expect(404);
    const correctRes = await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}/correct`,
      { studentId: student1Id, status: 'LATE', reason: 'Arrived 15m late' },
      masterWard1Token,
    ).expect(200);
    expect(correctRes.body.data.change).toMatchObject({
      action: 'CORRECTION',
      beforeStatus: 'ABSENT',
      afterStatus: 'LATE',
    });

    // 6. Unlock request (block duplicate 409), then unlock-approve (writes UNLOCK AuditLog)
    const unlockReq = await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}/unlock-request`,
      { reason: 'Need to re-mark student1 as PRESENT' },
      instructorToken,
    ).expect(201);
    const unlockRequestId = unlockReq.body.data.id as string;

    await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}/unlock-request`,
      { reason: 'Duplicate request' },
      instructorToken,
    ).expect(409);

    await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}/unlock-approve`,
      { decision: 'REJECTED', reason: '   ' },
      masterWard1Token,
    ).expect(400);

    const approveUnlock = await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}/unlock-approve`,
      { decision: 'APPROVED', unlockRequestId, reason: 'Verified with coach' },
      masterWard1Token,
    ).expect(200);
    expect(approveUnlock.body.data).toMatchObject({
      sessionStatus: 'OPEN',
      unlockRequest: { id: unlockRequestId, status: 'APPROVED' },
    });

    const unlockAudit = await prisma.auditLog.findFirst({
      where: {
        entityType: 'attendance_session',
        entityId: pastScheduleId,
        event: 'attendance_session_unlocked',
      },
    });
    expect(unlockAudit).not.toBeNull();
    expect(unlockAudit?.reason).toBe('Verified with coach');

    // 7. R6 post-unlock mark: must write CORRECTION row referencing unlockRequestId
    const postUnlockPresent = await send(
      'post',
      `/api/v1/attendance-workflow/sessions/${pastScheduleId}/present`,
      {
        studentIds: [student1Id],
        status: 'PRESENT',
        reason: 'Post-unlock fix to PRESENT',
      },
      instructorToken,
    ).expect(200);
    expect(postUnlockPresent.body.data.postUnlockTracked).toBe(true);

    const postUnlockChange = await prisma.attendanceChange.findFirst({
      where: {
        scheduleId: pastScheduleId,
        studentId: student1Id,
        unlockRequestId,
        action: 'CORRECTION',
      },
    });
    expect(postUnlockChange).not.toBeNull();
    expect(postUnlockChange?.beforeStatus).toBe('LATE');
    expect(postUnlockChange?.afterStatus).toBe('PRESENT');

    // 8. attendance_changes append-only DB trigger blocks UPDATE and DELETE
    await expect(
      prisma.$executeRaw`UPDATE "attendance_changes" SET reason = 'Tampered' WHERE id = ${postUnlockChange!.id}::uuid`,
    ).rejects.toThrow(/append-only/);
    await expect(
      prisma.$executeRaw`DELETE FROM "attendance_changes" WHERE id = ${postUnlockChange!.id}::uuid`,
    ).rejects.toThrow(/append-only/);

    // 9. Attendance read surface & uniform 404 outside scope
    const listRes = await get(
      `/api/v1/attendance?classId=${class1Id}&month=2026-02`,
      adminToken,
    ).expect(200);
    expect(listRes.body.data.total).toBe(2);

    const detailRes = await get(`/api/v1/attendance/${entry1Id}`, student1Token).expect(200);
    expect(detailRes.body.data.changes.length).toBeGreaterThanOrEqual(3);

    await get(`/api/v1/attendance/${entry1Id}`, foreignInstructorToken).expect(404);
    await get(`/api/v1/attendance/${entry1Id}`, masterWard2Token).expect(404);
  });

  it('enforces leave schedule validation, uniqueness, and expectedVersion 409 optimistic locking', async () => {
    // Schedule belonging to another class -> 400
    await send(
      'post',
      '/api/v1/leaves',
      {
        studentId: student1Id,
        classId: class2Id,
        scheduleId: futureScheduleId,
        reason: 'Wrong class',
      },
      adminToken,
    ).expect(400);

    // Closed attendance session -> 409
    await send(
      'post',
      '/api/v1/leaves',
      {
        studentId: student1Id,
        classId: class1Id,
        scheduleId: cancelledScheduleId,
        reason: 'Cancelled schedule',
      },
      adminToken,
    ).expect(409);

    // Create leave on futureScheduleId
    const created = await send(
      'post',
      '/api/v1/leaves',
      {
        studentId: student1Id,
        classId: class1Id,
        scheduleId: futureScheduleId,
        reason: 'Family event',
      },
      student1Token,
    ).expect(201);
    const leaveId = created.body.data.id as string;
    expect(created.body.data.version).toBe(1);

    // Duplicate PENDING/APPROVED for same (studentId, scheduleId) -> 409
    await send(
      'post',
      '/api/v1/leaves',
      {
        studentId: student1Id,
        classId: class1Id,
        scheduleId: futureScheduleId,
        reason: 'Duplicate',
      },
      student1Token,
    ).expect(409);

    // Foreign master gets 404 on GET /leaves/:id
    await get(`/api/v1/leaves/${leaveId}`, masterWard2Token).expect(404);

    // PATCH bumps version 1 -> 2
    const patched = await send(
      'patch',
      `/api/v1/leaves/${leaveId}`,
      { reason: 'Updated family travel' },
      masterWard1Token,
    ).expect(200);
    expect(patched.body.data.version).toBe(2);

    // Approve with stale expectedVersion=1 -> 409
    await send(
      'post',
      `/api/v1/leaves/${leaveId}/actions/approve`,
      { expectedVersion: 1, note: 'Stale' },
      instructorToken,
    ).expect(409);

    // Reject without reason -> 400
    await send(
      'post',
      `/api/v1/leaves/${leaveId}/actions/reject`,
      { expectedVersion: 2, reason: '   ' },
      instructorToken,
    ).expect(400);

    // Approve with current expectedVersion=2 -> 200 (version 3)
    const approved = await send(
      'post',
      `/api/v1/leaves/${leaveId}/actions/approve`,
      { expectedVersion: 2, note: 'Approved' },
      instructorToken,
    ).expect(200);
    expect(approved.body.data).toMatchObject({
      status: 'APPROVED',
      version: 3,
      reviewedRole: 'INSTRUCTOR',
    });

    // Create a second leave on notStartedScheduleId and delete it as masterWard1
    const tempLeave = await send(
      'post',
      '/api/v1/leaves',
      {
        studentId: student1Id,
        classId: class1Id,
        scheduleId: notStartedScheduleId,
        reason: 'Temp leave',
      },
      student1Token,
    ).expect(201);
    await send('delete', `/api/v1/leaves/${tempLeave.body.data.id}`, {}, masterWard1Token).expect(
      200,
    );
  });

  it('enforces evaluations classId, period normalization, enrollment month overlap, and 0..10 rating', async () => {
    // Student enrolled from 2026-02-01 -> evaluating 2026-01 fails with 409
    await send(
      'post',
      '/api/v1/evaluations',
      {
        studentId: student1Id,
        classId: class1Id,
        period: '2026-01-15',
        rating: 8,
        comment: 'Not enrolled in Jan',
      },
      instructorToken,
    ).expect(409);

    // Rating out of 0..10 -> 400
    await send(
      'post',
      '/api/v1/evaluations',
      {
        studentId: student1Id,
        classId: class1Id,
        period: '2026-02-18',
        rating: 10.5,
      },
      instructorToken,
    ).expect(400);

    // Foreign instructor gets uniform 404
    await send(
      'post',
      '/api/v1/evaluations',
      {
        studentId: student1Id,
        classId: class1Id,
        period: '2026-02-18',
        rating: 8,
      },
      foreignInstructorToken,
    ).expect(404);

    // Happy path normalizes 2026-02-18 -> 2026-02-01
    const created = await send(
      'post',
      '/api/v1/evaluations',
      {
        studentId: student1Id,
        classId: class1Id,
        period: '2026-02-18',
        rating: 8.75,
        comment: 'Excellent stance',
      },
      instructorToken,
    ).expect(201);
    const evalId = created.body.data.id as string;
    expect(created.body.data).toMatchObject({
      classId: class1Id,
      period: '2026-02-01',
      rating: 8.75,
    });

    // Duplicate (studentId, classId, period) -> 409
    await send(
      'post',
      '/api/v1/evaluations',
      {
        studentId: student1Id,
        classId: class1Id,
        period: '2026-02',
        rating: 9,
      },
      masterWard1Token,
    ).expect(409);

    // GET /evaluations/:id works for own student and 404 for foreign ward/instructor
    await get(`/api/v1/evaluations/${evalId}`, student1Token).expect(200);
    await get(`/api/v1/evaluations/${evalId}`, foreignInstructorToken).expect(404);
    await get(`/api/v1/evaluations/${evalId}`, masterWard2Token).expect(404);

    // PATCH re-validates enrollment if period changes
    await send(
      'patch',
      `/api/v1/evaluations/${evalId}`,
      { period: '2026-01-01', rating: 9 },
      instructorToken,
    ).expect(409);

    const updated = await send(
      'patch',
      `/api/v1/evaluations/${evalId}`,
      { rating: 9.5, comment: 'Improved balance' },
      instructorToken,
    ).expect(200);
    expect(updated.body.data.rating).toBe(9.5);

    // DELETE: INSTRUCTOR -> 403, ADMIN -> 200
    await send('delete', `/api/v1/evaluations/${evalId}`, {}, instructorToken).expect(403);
    await send('delete', `/api/v1/evaluations/${evalId}`, {}, adminToken).expect(200);
  });
});
