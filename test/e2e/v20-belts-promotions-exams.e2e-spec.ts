import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../../src/bootstrap';

/**
 * V20-06 acceptance E2E:
 * - Belt ranks (`GET /belt-ranks/:id`, color/description/status, in-use level-change 409,
 *   in-use delete 409, unused delete 200)
 * - Promotion proposals (`/promotions`, `classId` enrollment check, `expectedVersion` 409,
 *   advisory non-promotion, and `bulk-review` atomic rollback on version conflict)
 * - Belt exams & candidates (`POST/PATCH/DELETE`, `actions/approve`, `actions/reject`,
 *   internal auto-`APPROVED` vs guest `PENDING`, `candidates/review`, idempotent `send-fees`)
 * - Exam results & belt history (`complete -> template -> import (valid + errors) & manual entry
 *   -> lock-results -> unlock-results (MASTER 403, ADMIN with reason) -> approve PASS` writing
 *   1 `belt_history` row & promoting `currentBeltRankId`, `REJECTED` finality, stale-PASS
 *   downgrade guard, and role-scoped `GET /belt-history` + `GET /belt-history/:id`)
 */
describe('V20-06 Belt Ranks, Promotions, Exams, Results & History (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const stamp = Date.now();
  const password = 'Str0ngPass!';

  let adminToken = '';
  let masterWard1Token = '';
  let masterWard2Token = '';
  let instructorToken = '';
  let student1Token = '';
  let student2Token = '';

  let provinceId = '';
  let ward1Id = '';
  let ward2Id = '';
  let club1Id = '';
  let club2Id = '';
  let class1Id = '';
  let class2Id = '';
  let student1Id = '';
  let student2Id = '';
  let student3Id = '';
  let student1Code = '';
  let student2Code = '';
  let student3Code = '';

  let rank1Id = 0;
  let rank2Id = 0;
  let rank3Id = 0;
  let unusedRankId = 0;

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
      data: { code: `V6P${String(stamp).slice(-6)}`, name: 'V20-06 Province' },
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
      data: { provinceId, name: `Venue ${stamp}`, locationKey: `v6-${stamp}` },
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

    const adminEmail = `v6-admin-${stamp}@example.com`;
    await createAccount({
      email: adminEmail,
      fullName: 'V6 Admin',
      role: 'ADMIN',
      scopeLevel: 'PROVINCE',
    });

    const master1Email = `v6-m1-${stamp}@example.com`;
    const m1 = await createAccount({
      email: master1Email,
      fullName: 'V6 Master 1',
      role: 'MASTER',
      scopeLevel: 'WARD',
      wardId: ward1Id,
    });
    const master1Prof = await prisma.master.create({
      data: { personId: m1.person.id, provinceId },
    });
    await prisma.masterWard.create({ data: { masterId: master1Prof.id, wardId: ward1Id } });

    const master2Email = `v6-m2-${stamp}@example.com`;
    const m2 = await createAccount({
      email: master2Email,
      fullName: 'V6 Master 2',
      role: 'MASTER',
      scopeLevel: 'WARD',
      wardId: ward2Id,
    });
    const master2Prof = await prisma.master.create({
      data: { personId: m2.person.id, provinceId },
    });
    await prisma.masterWard.create({ data: { masterId: master2Prof.id, wardId: ward2Id } });

    const instEmail = `v6-inst-${stamp}@example.com`;
    const inst = await createAccount({
      email: instEmail,
      fullName: 'V6 Instructor',
      role: 'INSTRUCTOR',
      scopeLevel: 'ASSIGNED',
    });

    const stu1Email = `v6-s1-${stamp}@example.com`;
    const stu1Acc = await createAccount({
      email: stu1Email,
      fullName: 'Student One',
      role: 'STUDENT',
      scopeLevel: 'SELF',
    });
    const stu2Email = `v6-s2-${stamp}@example.com`;
    const stu2Acc = await createAccount({
      email: stu2Email,
      fullName: 'Student Two',
      role: 'STUDENT',
      scopeLevel: 'SELF',
    });

    adminToken = await login(adminEmail);
    masterWard1Token = await login(master1Email);
    masterWard2Token = await login(master2Email);
    instructorToken = await login(instEmail);
    student1Token = await login(stu1Email);
    student2Token = await login(stu2Email);

    const rankBase =
      (await prisma.beltRank.aggregate({ _max: { orderIndex: true } }))._max.orderIndex ?? 0;
    const r1 = await prisma.beltRank.create({
      data: {
        code: `V6R1_${String(stamp).slice(-5)}`,
        name: 'V6 Lam 1',
        rankGroup: 'LAM',
        orderIndex: rankBase + 10,
      },
    });
    const r2 = await prisma.beltRank.create({
      data: {
        code: `V6R2_${String(stamp).slice(-5)}`,
        name: 'V6 Vang 1',
        rankGroup: 'VANG',
        orderIndex: rankBase + 20,
      },
    });
    const r3 = await prisma.beltRank.create({
      data: {
        code: `V6R3_${String(stamp).slice(-5)}`,
        name: 'V6 Do 1',
        rankGroup: 'DO',
        orderIndex: rankBase + 30,
      },
    });
    rank1Id = r1.id;
    rank2Id = r2.id;
    rank3Id = r3.id;

    class1Id = (
      await prisma.class.create({
        data: {
          name: `V6 Class 1 ${stamp}`,
          instructorId: inst.user.id,
          clubId: club1Id,
          defaultVenueId: venue.id,
          capacity: 30,
        },
      })
    ).id;
    class2Id = (
      await prisma.class.create({
        data: {
          name: `V6 Class 2 ${stamp}`,
          instructorId: inst.user.id,
          clubId: club2Id,
          defaultVenueId: venue.id,
          capacity: 30,
        },
      })
    ).id;

    student1Code = `VS6A${String(stamp).slice(-6)}`;
    student2Code = `VS6B${String(stamp).slice(-6)}`;
    student3Code = `VS6C${String(stamp).slice(-6)}`;

    const s1 = await prisma.studentProfile.create({
      data: {
        userId: stu1Acc.user.id,
        personId: stu1Acc.person.id,
        studentCode: student1Code,
        provinceId,
        clubId: club1Id,
        fullName: 'Student One',
        dob: new Date('2004-01-10'),
        gender: 'MALE',
        inviteCode: `I1${String(stamp).slice(-6)}`,
        status: 'ACTIVE',
        currentBeltRankId: rank1Id,
      },
    });
    const s2 = await prisma.studentProfile.create({
      data: {
        userId: stu2Acc.user.id,
        personId: stu2Acc.person.id,
        studentCode: student2Code,
        provinceId,
        clubId: club1Id,
        fullName: 'Student Two',
        dob: new Date('2004-02-10'),
        gender: 'FEMALE',
        inviteCode: `I2${String(stamp).slice(-6)}`,
        status: 'ACTIVE',
        currentBeltRankId: rank1Id,
      },
    });
    const s3 = await prisma.studentProfile.create({
      data: {
        studentCode: student3Code,
        provinceId,
        clubId: club2Id,
        fullName: 'Guest Student Three',
        dob: new Date('2004-03-10'),
        gender: 'MALE',
        inviteCode: `I3${String(stamp).slice(-6)}`,
        status: 'ACTIVE',
        currentBeltRankId: rank1Id,
      },
    });
    student1Id = s1.id;
    student2Id = s2.id;
    student3Id = s3.id;

    const pastEnrolledAt = new Date('2025-01-01T00:00:00.000Z');
    await prisma.enrollment.createMany({
      data: [
        { studentId: student1Id, classId: class1Id, enrolledAt: pastEnrolledAt },
        { studentId: student2Id, classId: class1Id, enrolledAt: pastEnrolledAt },
        { studentId: student3Id, classId: class2Id, enrolledAt: pastEnrolledAt },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('manages belt ranks: detail, metadata, in-use level/delete 409, and unused delete 200', async () => {
    const rankBase =
      (await prisma.beltRank.aggregate({ _max: { orderIndex: true } }))._max.orderIndex ?? 0;

    const created = await send(
      'post',
      '/api/v1/belt-ranks',
      {
        name: 'V6 Unused Rank',
        rankGroup: 'HUYEN',
        orderIndex: rankBase + 100,
        color: '#111111',
        description: 'Temp rank',
        status: 'ACTIVE',
      },
      masterWard1Token,
    ).expect(201);
    unusedRankId = created.body.data.id as number;
    expect(created.body.data).toMatchObject({
      color: '#111111',
      description: 'Temp rank',
      status: 'ACTIVE',
    });

    await get(`/api/v1/belt-ranks/${unusedRankId}`, student1Token).expect(200);

    // Changing orderIndex on rank1 (used by students) -> 409; deleting rank1 -> 409
    await send(
      'patch',
      `/api/v1/belt-ranks/${rank1Id}`,
      { level: rankBase + 200 },
      adminToken,
    ).expect(409);
    await send('delete', `/api/v1/belt-ranks/${rank1Id}`, {}, adminToken).expect(409);

    // MASTER cannot delete ranks (403); ADMIN deletes unused rank (200)
    await send('delete', `/api/v1/belt-ranks/${unusedRankId}`, {}, masterWard1Token).expect(403);
    await send('delete', `/api/v1/belt-ranks/${unusedRankId}`, {}, adminToken).expect(200);
  });

  it('promotes proposals with classId, expectedVersion, and transactional bulk-review rollback', async () => {
    const p1 = await send(
      'post',
      '/api/v1/promotions',
      {
        studentId: student1Id,
        classId: class1Id,
        proposedRankId: rank2Id,
        note: 'Ready 1',
      },
      instructorToken,
    ).expect(201);
    const p2 = await send(
      'post',
      '/api/v1/promotions',
      {
        studentId: student2Id,
        classId: class1Id,
        proposedRankId: rank2Id,
        note: 'Ready 2',
      },
      instructorToken,
    ).expect(201);
    const p1Id = p1.body.data.id as string;
    const p2Id = p2.body.data.id as string;

    // Duplicate PENDING proposal for same student -> 409
    await send(
      'post',
      '/api/v1/promotions',
      { studentId: student1Id, classId: class1Id, proposedRankId: rank2Id },
      instructorToken,
    ).expect(409);

    await get(`/api/v1/promotions/${p1Id}`, student1Token).expect(200);
    // Foreign ward master gets 404
    await get(`/api/v1/promotions/${p1Id}`, masterWard2Token).expect(404);

    // Bump p2 version via PATCH so bulk-review with stale version=1 rolls back the whole batch
    await send(
      'patch',
      `/api/v1/promotions/${p2Id}`,
      { note: 'Ready 2 updated' },
      masterWard1Token,
    ).expect(200);

    await send(
      'post',
      '/api/v1/promotions/bulk-review',
      {
        classId: class1Id,
        ids: [p1Id, p2Id],
        action: 'approve',
        versions: { [p1Id]: 1, [p2Id]: 1 },
      },
      masterWard1Token,
    ).expect(409);

    // Verify p1 stayed PENDING after rollback
    const p1AfterRollback = await get(`/api/v1/promotions/${p1Id}`, masterWard1Token).expect(200);
    expect(p1AfterRollback.body.data.status).toBe('PENDING');

    // Now supply current versions (p1=1, p2=2) -> atomic approve succeeds, rank unchanged
    const bulkOk = await send(
      'post',
      '/api/v1/promotions/bulk-review',
      {
        classId: class1Id,
        ids: [p1Id, p2Id],
        action: 'approve',
        versions: { [p1Id]: 1, [p2Id]: 2 },
      },
      masterWard1Token,
    ).expect(200);
    expect(bulkOk.body.data.updatedCount).toBe(2);

    const s1After = await get(`/api/v1/students/${student1Id}`, adminToken).expect(200);
    expect(s1After.body.data.currentBeltRankId).toBe(rank1Id);
  });

  it('executes full belt exam, candidate review, idempotent send-fees, import/lock/unlock, PASS promotion & history', async () => {
    // 1. Create exam in ward 1 and approve with expectedVersion
    const examCreated = await send(
      'post',
      '/api/v1/belt-exams',
      {
        title: `V6 Exam ${stamp}`,
        examDate: '2026-06-15',
        startTime: '08:30',
        targetRankId: rank2Id,
        feeAmount: 250000,
        wardId: ward1Id,
        hostClubId: club1Id,
        examScope: 'WARD',
        capacity: 10,
      },
      masterWard1Token,
    ).expect(201);
    const examId = examCreated.body.data.id as string;
    expect(examCreated.body.data.approvalStatus).toBe('PENDING');

    await send(
      'post',
      `/api/v1/belt-exams/${examId}/actions/approve`,
      { expectedVersion: 99 },
      adminToken,
    ).expect(409);

    const examApproved = await send(
      'post',
      `/api/v1/belt-exams/${examId}/actions/approve`,
      { expectedVersion: 1, reason: 'Approved' },
      adminToken,
    ).expect(200);
    expect(examApproved.body.data.approvalStatus).toBe('APPROVED');

    // 2. Add internal candidates (ward 1 -> auto-APPROVED) and guest candidate (ward 2 -> PENDING)
    const internalAdd = await send(
      'post',
      `/api/v1/belt-exams/${examId}/candidates`,
      { studentIds: [student1Id, student2Id] },
      masterWard1Token,
    ).expect(201);
    expect(internalAdd.body.data.items).toHaveLength(2);
    expect(internalAdd.body.data.items[0].approvalStatus).toBe('APPROVED');
    expect(internalAdd.body.data.items[0].isGuest).toBe(false);

    const guestAdd = await send(
      'post',
      `/api/v1/belt-exams/${examId}/candidates`,
      { studentIds: [student3Id] },
      masterWard2Token,
    ).expect(201);
    const guestCandidateId = guestAdd.body.data.items[0].id as string;
    expect(guestAdd.body.data.items[0].approvalStatus).toBe('PENDING');
    expect(guestAdd.body.data.items[0].isGuest).toBe(true);

    // Visiting ward master cannot approve their own guest candidate (uniform 404); organizing unit approves
    await send(
      'post',
      `/api/v1/belt-exams/${examId}/candidates/review`,
      { candidateIds: [guestCandidateId], decision: 'APPROVED' },
      masterWard2Token,
    ).expect(404);

    await send(
      'post',
      `/api/v1/belt-exams/${examId}/candidates/review`,
      { candidateIds: [guestCandidateId], decision: 'APPROVED', reason: 'Guest accepted' },
      masterWard1Token,
    ).expect(200);

    // 3. send-fees creates EXAM_FEE invoices atomically and is idempotent on rerun
    const fees1 = await send(
      'post',
      `/api/v1/belt-exams/${examId}/send-fees`,
      {},
      masterWard1Token,
    ).expect(200);
    expect(fees1.body.data.createdCount).toBe(3);
    expect(fees1.body.data.skippedAlreadySent).toBe(0);

    const fees2 = await send(
      'post',
      `/api/v1/belt-exams/${examId}/send-fees`,
      {},
      masterWard1Token,
    ).expect(200);
    expect(fees2.body.data.createdCount).toBe(0);
    expect(fees2.body.data.skippedAlreadySent).toBe(3);

    // 4. Score entry blocked before complete -> 409
    await send(
      'post',
      '/api/v1/exam-results',
      {
        examId,
        studentId: student1Id,
        classId: class1Id,
        quyenScore: 8,
        theoryFitnessScore: 8,
        basicScore: 8,
        sparringScore: 8,
      },
      adminToken,
    ).expect(409);

    // 5. Complete exam -> template download -> bulk import (student1 valid + missing code error)
    await send('post', `/api/v1/belt-exams/${examId}/complete`, {}, masterWard1Token).expect(200);

    const tpl = await get('/api/v1/exam-results/template', masterWard1Token).expect(200);
    expect(tpl.text.startsWith('\uFEFFstudentCode,quyenScore')).toBe(true);

    const imported = await send(
      'post',
      '/api/v1/exam-results/import',
      {
        examId,
        rows: [
          {
            studentCode: student1Code,
            quyenScore: 8.5,
            theoryFitnessScore: 8.0,
            basicScore: 8.5,
            sparringScore: 8.0,
            note: 'Strong form',
          },
          {
            studentCode: 'VS-NO-SUCH-CODE',
            quyenScore: 7,
            theoryFitnessScore: 7,
            basicScore: 7,
            sparringScore: 7,
          },
        ],
      },
      masterWard1Token,
    ).expect(200);
    expect(imported.body.data.createdCount).toBe(1);
    expect(imported.body.data.failedCount).toBe(1);
    const res1Id = imported.body.data.createdIds[0] as string;

    // Manual entry for student2 and student3
    const res2 = await send(
      'post',
      '/api/v1/exam-results',
      {
        examId,
        studentId: student2Id,
        classId: class1Id,
        quyenScore: 7,
        theoryFitnessScore: 7,
        basicScore: 7,
        sparringScore: 7,
      },
      adminToken,
    ).expect(201);
    const res2Id = res2.body.data.id as string;

    const res3 = await send(
      'post',
      '/api/v1/exam-results',
      {
        examId,
        studentId: student3Id,
        classId: class2Id,
        quyenScore: 6,
        theoryFitnessScore: 6,
        basicScore: 6,
        sparringScore: 6,
      },
      adminToken,
    ).expect(201);
    const res3Id = res3.body.data.id as string;

    // 6. Lock results blocks edits & approvals (409); MASTER cannot unlock (403); ADMIN unlocks with reason
    await send('post', `/api/v1/belt-exams/${examId}/lock-results`, {}, masterWard1Token).expect(
      200,
    );
    await send('patch', `/api/v1/exam-results/${res1Id}`, { sparringScore: 9 }, adminToken).expect(
      409,
    );
    await send(
      'post',
      `/api/v1/exam-results/${res1Id}/actions/approve`,
      { outcome: 'PASS', expectedVersion: 1 },
      adminToken,
    ).expect(409);

    await send(
      'post',
      `/api/v1/belt-exams/${examId}/unlock-results`,
      { reason: 'Master cannot unlock' },
      masterWard1Token,
    ).expect(403);
    await send(
      'post',
      `/api/v1/belt-exams/${examId}/unlock-results`,
      { reason: 'Phúc khảo' },
      adminToken,
    ).expect(200);

    // 7. Approve PASS for student1 -> promotes student1 to rank2 & writes 1 belt_history row
    const passRes = await send(
      'post',
      `/api/v1/exam-results/${res1Id}/actions/approve`,
      { outcome: 'PASS', expectedVersion: 1 },
      adminToken,
    ).expect(200);
    expect(passRes.body.data.status).toBe('PASS');
    const history1Id = passRes.body.data.beltHistoryId as string;
    expect(history1Id).toBeDefined();

    const s1Promoted = await get(`/api/v1/students/${student1Id}`, adminToken).expect(200);
    expect(s1Promoted.body.data.currentBeltRankId).toBe(rank2Id);

    // Role-scoped belt history: student1 sees own, student2 gets 404 on student1's entry
    const hList = await get('/api/v1/belt-history', student1Token).expect(200);
    expect(hList.body.data.total).toBe(1);
    await get(`/api/v1/belt-history/${history1Id}`, student1Token).expect(200);
    await get(`/api/v1/belt-history/${history1Id}`, student2Token).expect(404);

    // 8. REJECTED finality on student2: blocks edit, delete, approve, and re-entry
    await send(
      'post',
      `/api/v1/exam-results/${res2Id}/actions/reject`,
      { expectedVersion: 1, reason: 'Invalid score sheet' },
      adminToken,
    ).expect(200);
    await send('patch', `/api/v1/exam-results/${res2Id}`, { note: 'Retry' }, adminToken).expect(
      409,
    );
    await send('delete', `/api/v1/exam-results/${res2Id}`, {}, adminToken).expect(409);
    await send(
      'post',
      `/api/v1/exam-results/${res2Id}/actions/approve`,
      { outcome: 'PASS', expectedVersion: 2 },
      adminToken,
    ).expect(409);
    await send(
      'post',
      '/api/v1/exam-results',
      {
        examId,
        studentId: student2Id,
        classId: class1Id,
        quyenScore: 8,
        theoryFitnessScore: 8,
        basicScore: 8,
        sparringScore: 8,
      },
      adminToken,
    ).expect(409);

    // Approve FAIL for student3 (requires reason; leaves rank unchanged)
    await send(
      'post',
      `/api/v1/exam-results/${res3Id}/actions/approve`,
      { outcome: 'FAIL', expectedVersion: 1, reason: 'Did not pass sparring' },
      adminToken,
    ).expect(200);
    const s3AfterFail = await prisma.studentProfile.findUniqueOrThrow({
      where: { id: student3Id },
    });
    expect(s3AfterFail.currentBeltRankId).toBe(rank1Id);

    // 9. Stale-PASS downgrade guard:
    // While student1 holds rank2, add candidate & complete both an older lower-rank exam
    // (2026-05-01, rank3) and a newer higher-rank exam (2026-07-15, rank4).
    // Approve newer PASS first (promotes to rank4), then approve older PASS -> belt_history
    // records it (3 total), and student1.currentBeltRankId stays rank4 (never downgraded).
    const maxOrderAfter =
      (await prisma.beltRank.aggregate({ _max: { orderIndex: true } }))._max.orderIndex ?? 0;
    const rank4 = await prisma.beltRank.create({
      data: {
        code: `V6R4_${String(stamp).slice(-5)}`,
        name: 'V6 Huyen 1',
        rankGroup: 'HUYEN',
        orderIndex: maxOrderAfter + 10,
      },
    });
    const rank4Id = rank4.id;

    const olderExam = await send(
      'post',
      '/api/v1/belt-exams',
      {
        title: `Older Stale Exam ${stamp}`,
        examDate: '2026-05-01',
        targetRankId: rank3Id,
        feeAmount: 0,
        wardId: ward1Id,
      },
      adminToken,
    ).expect(201);
    const olderExamId = olderExam.body.data.id as string;
    await send(
      'post',
      `/api/v1/belt-exams/${olderExamId}/actions/approve`,
      { expectedVersion: 1 },
      adminToken,
    ).expect(200);
    await send(
      'post',
      `/api/v1/belt-exams/${olderExamId}/candidates`,
      { studentIds: [student1Id] },
      adminToken,
    ).expect(201);
    await send('post', `/api/v1/belt-exams/${olderExamId}/complete`, {}, adminToken).expect(200);
    const olderRes = await send(
      'post',
      '/api/v1/exam-results',
      {
        examId: olderExamId,
        studentId: student1Id,
        classId: class1Id,
        quyenScore: 8,
        theoryFitnessScore: 8,
        basicScore: 8,
        sparringScore: 8,
      },
      adminToken,
    ).expect(201);

    const newerExam = await send(
      'post',
      '/api/v1/belt-exams',
      {
        title: `Newer Exam ${stamp}`,
        examDate: '2026-07-15',
        targetRankId: rank4Id,
        feeAmount: 0,
        wardId: ward1Id,
      },
      adminToken,
    ).expect(201);
    const newerExamId = newerExam.body.data.id as string;
    await send(
      'post',
      `/api/v1/belt-exams/${newerExamId}/actions/approve`,
      { expectedVersion: 1 },
      adminToken,
    ).expect(200);
    await send(
      'post',
      `/api/v1/belt-exams/${newerExamId}/candidates`,
      { studentIds: [student1Id] },
      adminToken,
    ).expect(201);
    await send('post', `/api/v1/belt-exams/${newerExamId}/complete`, {}, adminToken).expect(200);
    const newerRes = await send(
      'post',
      '/api/v1/exam-results',
      {
        examId: newerExamId,
        studentId: student1Id,
        classId: class1Id,
        quyenScore: 9,
        theoryFitnessScore: 9,
        basicScore: 9,
        sparringScore: 9,
      },
      adminToken,
    ).expect(201);

    await send(
      'post',
      `/api/v1/exam-results/${newerRes.body.data.id}/actions/approve`,
      { outcome: 'PASS', expectedVersion: 1 },
      adminToken,
    ).expect(200);
    await send(
      'post',
      `/api/v1/exam-results/${olderRes.body.data.id}/actions/approve`,
      { outcome: 'PASS', expectedVersion: 1 },
      adminToken,
    ).expect(200);

    const s1Final = await get(`/api/v1/students/${student1Id}`, adminToken).expect(200);
    expect(s1Final.body.data.currentBeltRankId).toBe(rank4Id);
    const s1History = await get(`/api/v1/belt-history?studentId=${student1Id}`, adminToken).expect(
      200,
    );
    expect(s1History.body.data.total).toBe(3);
  });
});
