import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { strFromU8, unzipSync } from 'fflate';
import request from 'supertest';
import { AuditService } from '../../src/auth/audit/audit.service';
import { createApp } from '../../src/bootstrap';

/**
 * V20-08 Acceptance E2E:
 * - Announcements DRAFT -> PUBLISHED + atomic notification fan-out (ALL & CLASS)
 * - In-app notifications (`GET /notifications`, `read-one`, `read-all`, workflow links)
 * - Dashboard, `/reports/overview`, `/overview` alias, 4 domain reports + 4 charts
 *   across ADMIN, MASTER (including 0-ward empty), INSTRUCTOR, and STUDENT (`SELF`)
 *   verifying cancelled enrollment exclusion and WAIVED exclusion from tuition cashflow
 * - `/exports/system` multi-sheet `.xlsx` download + zero secret leakage
 * - `/settings` CRUD (ADMIN only, secret blocking, cross-province 404)
 * - `/audit` & `/audit/:id` unit scoping (no auth/security leaks to MASTER/INSTRUCTOR)
 */
describe('V20-08 Announcements, Notifications, Reports, Exports, Settings & Audit (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const stamp = Date.now();
  const password = 'Str0ngPass!';

  let admin1Token = '';
  let admin2Token = '';
  let masterWard1Token = '';
  let masterEmptyToken = '';
  let instructorToken = '';
  let student1Token = '';
  let student2Token = '';

  let province1Id = '';
  let province2Id = '';
  let ward1Id = '';
  let ward2Id = '';
  let club1Id = '';
  let club2Id = '';
  let class1Id = '';
  let class2Id = '';
  let student1Id = '';
  let student2Id = '';

  const reportMonth = '2026-12';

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
    const suffix = String(stamp).slice(-6);

    const prov1 = await prisma.province.create({
      data: { code: `V8P1${suffix}`, name: 'V20-08 Province 1' },
    });
    const prov2 = await prisma.province.create({
      data: { code: `V8P2${suffix}`, name: 'V20-08 Province 2' },
    });
    province1Id = prov1.id;
    province2Id = prov2.id;

    const ward1 = await prisma.ward.create({
      data: { provinceId: province1Id, code: `W1-${suffix}`, name: 'V8 Ward 1' },
    });
    const ward2 = await prisma.ward.create({
      data: { provinceId: province1Id, code: `W2-${suffix}`, name: 'V8 Ward 2' },
    });
    ward1Id = ward1.id;
    ward2Id = ward2.id;

    const club1 = await prisma.club.create({
      data: { wardId: ward1Id, code: `C1-${suffix}`, name: 'V8 Club 1', address: 'Addr 1' },
    });
    const club2 = await prisma.club.create({
      data: { wardId: ward2Id, code: `C2-${suffix}`, name: 'V8 Club 2', address: 'Addr 2' },
    });
    club1Id = club1.id;
    club2Id = club2.id;

    const venue1 = await prisma.venue.create({
      data: {
        provinceId: province1Id,
        name: 'V8 Hall 1',
        locationKey: `v8-hall-1-${suffix}`,
      },
    });

    const createAccount = async (
      email: string,
      roleCode: 'ADMIN' | 'MASTER' | 'INSTRUCTOR' | 'STUDENT',
      provId: string,
      scopeLevel: 'PROVINCE' | 'WARD' | 'ASSIGNED' | 'SELF',
      fullName: string,
      extra?: { wardId?: string; clubId?: string },
    ) => {
      const person = await prisma.person.create({
        data: { fullName, email },
      });
      const user = await prisma.user.create({
        data: {
          email,
          passwordHash,
          role: roleCode === 'MASTER' ? 'DYNAMIC' : roleCode,
          roleId: roleMap.get(roleCode),
          personId: person.id,
          provinceId: provId,
          wardId: extra?.wardId ?? null,
          clubId: extra?.clubId ?? null,
          scopeLevel,
          emailVerifiedAt: new Date(),
        },
      });
      return { person, user };
    };

    const a1 = await createAccount(
      `v8-admin1-${stamp}@example.com`,
      'ADMIN',
      province1Id,
      'PROVINCE',
      'V8 Admin 1',
    );
    const a2 = await createAccount(
      `v8-admin2-${stamp}@example.com`,
      'ADMIN',
      province2Id,
      'PROVINCE',
      'V8 Admin 2',
    );
    const m1 = await createAccount(
      `v8-master1-${stamp}@example.com`,
      'MASTER',
      province1Id,
      'WARD',
      'V8 Master 1',
      { wardId: ward1Id },
    );
    await prisma.master.create({
      data: {
        personId: m1.person.id,
        provinceId: province1Id,
        masterWards: { create: { wardId: ward1Id } },
      },
    });
    const mEmpty = await createAccount(
      `v8-master0-${stamp}@example.com`,
      'MASTER',
      province1Id,
      'WARD',
      'V8 Master Empty',
    );
    await prisma.master.create({
      data: { personId: mEmpty.person.id, provinceId: province1Id },
    });

    const instr = await createAccount(
      `v8-instr-${stamp}@example.com`,
      'INSTRUCTOR',
      province1Id,
      'ASSIGNED',
      'V8 Instructor',
      { clubId: club1Id },
    );
    await prisma.instructor.create({
      data: { personId: instr.person.id, clubId: club1Id },
    });

    const stu1Acc = await createAccount(
      `v8-stu1-${stamp}@example.com`,
      'STUDENT',
      province1Id,
      'SELF',
      'V8 Student 1',
    );
    const stu2Acc = await createAccount(
      `v8-stu2-${stamp}@example.com`,
      'STUDENT',
      province1Id,
      'SELF',
      'V8 Student 2',
    );

    const cls1 = await prisma.class.create({
      data: {
        name: `V8 Class 1 ${suffix}`,
        instructorId: instr.user.id,
        clubId: club1Id,
        defaultVenueId: venue1.id,
        capacity: 30,
        defaultTuition: 400_000,
      },
    });
    const cls2 = await prisma.class.create({
      data: {
        name: `V8 Class 2 ${suffix}`,
        instructorId: a1.user.id,
        clubId: club2Id,
        defaultVenueId: venue1.id,
        capacity: 30,
        defaultTuition: 400_000,
      },
    });
    class1Id = cls1.id;
    class2Id = cls2.id;

    const invCode = (tag: string) => `${suffix.slice(-4).padStart(4, '0')}${tag}V8`.slice(0, 8);
    const sp1 = await prisma.studentProfile.create({
      data: {
        userId: stu1Acc.user.id,
        personId: stu1Acc.person.id,
        studentCode: `VS-V8A${suffix}`,
        provinceId: province1Id,
        clubId: club1Id,
        fullName: 'V8 Student 1',
        dob: new Date('2006-05-01'),
        gender: 'MALE',
        phone: '0901112233',
        inviteCode: invCode('1A'),
        status: 'ACTIVE',
      },
    });
    const sp2 = await prisma.studentProfile.create({
      data: {
        userId: stu2Acc.user.id,
        personId: stu2Acc.person.id,
        studentCode: `VS-V8B${suffix}`,
        provinceId: province1Id,
        clubId: club2Id,
        fullName: 'V8 Student 2',
        dob: new Date('2006-06-01'),
        gender: 'FEMALE',
        phone: '0901112244',
        inviteCode: invCode('2B'),
        status: 'ACTIVE',
      },
    });
    student1Id = sp1.id;
    student2Id = sp2.id;

    // Student 1 enrolled in Class 1 (active) + Class 2 (active) -> distinct student count stays 1 in province if filtered, 1 in class1
    const enr1 = await prisma.enrollment.create({
      data: { studentId: student1Id, classId: class1Id, enrolledAt: new Date('2026-12-01') },
    });
    // Student 2 has a CANCELLED enrollment in Class 1 (must be excluded from counts) and active in Class 2
    await prisma.enrollment.create({
      data: {
        studentId: student2Id,
        classId: class1Id,
        enrolledAt: new Date('2026-12-02'),
        cancelledAt: new Date('2026-12-03'),
        cancellationReason: 'Test cancel',
      },
    });
    await prisma.enrollment.create({
      data: { studentId: student2Id, classId: class2Id, enrolledAt: new Date('2026-12-01') },
    });

    // Attendance schedule & entry in Dec 2026
    const sch = await prisma.trainingSchedule.create({
      data: {
        classId: class1Id,
        instructorId: instr.user.id,
        venueId: venue1.id,
        sessionDate: new Date('2026-12-10'),
        startsAt: new Date('2026-12-10T11:00:00Z'),
        endsAt: new Date('2026-12-10T12:30:00Z'),
        status: 'COMPLETED',
      },
    });
    await prisma.attendanceSession.create({
      data: { scheduleId: sch.id, classId: class1Id, status: 'CLOSED', closedBy: instr.user.id },
    });
    await prisma.attendanceEntry.create({
      data: {
        scheduleId: sch.id,
        studentId: student1Id,
        enrollmentId: enr1.id,
        status: 'PRESENT',
      },
    });

    // Invoices & PaymentTransactions for tuition cashflow vs WAIVED exclusion
    const invPaid = await prisma.invoice.create({
      data: {
        invoiceNo: `INV-V8P-${suffix}`,
        studentId: student1Id,
        classId: class1Id,
        type: 'TUITION',
        period: new Date('2026-12-01'),
        periodMonth: 12,
        periodYear: 2026,
        subtotal: 400_000,
        discount: 0,
        total: 400_000,
        status: 'PAID',
        dueDate: new Date('2026-12-15'),
        createdBy: a1.user.id,
      },
    });
    await prisma.paymentTransaction.create({
      data: {
        invoiceId: invPaid.id,
        orderRef: `VV${suffix}01`,
        gateway: 'CASH',
        amount: 400_000,
        status: 'SUCCESS',
        paidAt: new Date('2026-12-11T05:00:00Z'),
        recordedBy: a1.user.id,
      },
    });

    await prisma.invoice.create({
      data: {
        invoiceNo: `INV-V8W-${suffix}`,
        studentId: student1Id,
        classId: class2Id,
        type: 'TUITION',
        period: new Date('2026-12-01'),
        periodMonth: 12,
        periodYear: 2026,
        subtotal: 400_000,
        discount: 400_000,
        total: 0,
        status: 'WAIVED',
        dueDate: new Date('2026-12-15'),
        createdBy: a1.user.id,
      },
    });

    await prisma.invoice.create({
      data: {
        invoiceNo: `INV-V8U-${suffix}`,
        studentId: student2Id,
        classId: class2Id,
        type: 'TUITION',
        period: new Date('2026-12-01'),
        periodMonth: 12,
        periodYear: 2026,
        subtotal: 400_000,
        discount: 0,
        total: 400_000,
        status: 'UNPAID',
        dueDate: new Date('2026-12-15'),
        createdBy: a1.user.id,
      },
    });

    admin1Token = await login(a1.user.email);
    admin2Token = await login(a2.user.email);
    masterWard1Token = await login(m1.user.email);
    masterEmptyToken = await login(mEmpty.user.email);
    instructorToken = await login(instr.user.email);
    student1Token = await login(stu1Acc.user.email);
    student2Token = await login(stu2Acc.user.email);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('runs announcement DRAFT -> PUBLISHED fan-out and notification read-one / read-all', async () => {
    const draft = await send(
      'post',
      '/api/v1/announcements',
      {
        title: 'Class 1 Sparring',
        body: 'Bring full protective gear.',
        audience: 'CLASS',
        classId: class1Id,
      },
      instructorToken,
    ).expect(201);
    const annId = draft.body.data.id as string;
    expect(draft.body.data.status).toBe('DRAFT');

    // Student 1 cannot see DRAFT before publish
    await get(`/api/v1/announcements/${annId}`, student1Token).expect(404);

    // Publish with version check
    await send(
      'post',
      `/api/v1/announcements/${annId}/actions/process`,
      { expectedVersion: 2 },
      instructorToken,
    ).expect(409);

    const published = await send(
      'post',
      `/api/v1/announcements/${annId}/actions/process`,
      { expectedVersion: 1 },
      instructorToken,
    ).expect(200);
    expect(published.body.data.status).toBe('PUBLISHED');
    expect(published.body.data.recipientCount).toBeGreaterThanOrEqual(2);
    const notifId = published.body.data.notificationId as string;

    // Student 1 receives notification with workflow deep-link; Student 2 (cancelled in class1) does NOT
    const feed1 = await get('/api/v1/notifications', student1Token).expect(200);
    const items1 = feed1.body.data.items as Array<{
      id: string;
      eventCode: string;
      workflowModule: string;
      workflowRecordId: string;
      isRead: boolean;
    }>;
    const match = items1.find((i) => i.id === notifId);
    expect(match).toMatchObject({
      eventCode: 'ANNOUNCEMENT',
      workflowModule: 'announcements',
      workflowRecordId: annId,
      isRead: false,
    });

    const feed2 = await get('/api/v1/notifications', student2Token).expect(200);
    expect((feed2.body.data.items as Array<{ id: string }>).some((i) => i.id === notifId)).toBe(
      false,
    );

    // Foreign read-one -> 404
    await send('post', '/api/v1/notifications/read-one', { id: notifId }, student2Token).expect(
      404,
    );

    // Own read-one -> 200
    await send('post', '/api/v1/notifications/read-one', { id: notifId }, student1Token).expect(
      200,
    );

    // Publish a province-wide announcement for read-all test
    const allDraft = await send(
      'post',
      '/api/v1/announcements',
      { title: 'Province Notice', body: 'Annual meeting.', audience: 'ALL' },
      admin1Token,
    ).expect(201);
    await send(
      'post',
      `/api/v1/announcements/${allDraft.body.data.id}/actions/process`,
      { expectedVersion: 1 },
      admin1Token,
    ).expect(200);

    const readAllRes = await send(
      'post',
      '/api/v1/notifications/read-all',
      {},
      student1Token,
    ).expect(200);
    expect(readAllRes.body.data.updated).toBeGreaterThanOrEqual(1);
    const afterAll = await get('/api/v1/notifications?unreadOnly=true', student1Token).expect(200);
    expect(afterAll.body.data.unreadCount).toBe(0);
  });

  it('enforces scope, cancelled enrollment exclusion, and WAIVED exclusion in dashboard & reports', async () => {
    await get('/api/v1/dashboard', admin1Token).expect(200);

    const overviewCanon = await get(
      `/api/v1/reports/overview?month=${reportMonth}`,
      admin1Token,
    ).expect(200);
    const overviewAlias = await get(`/api/v1/overview?month=${reportMonth}`, admin1Token).expect(
      200,
    );
    expect(overviewAlias.body.data.tuition.summary).toEqual(
      overviewCanon.body.data.tuition.summary,
    );

    // Province 1 ADMIN sees 2 distinct students, 400_000 cashflow (WAIVED excluded), 400_000 outstanding
    expect(overviewCanon.body.data.students.summary.activeEnrolledStudents).toBe(2);
    expect(overviewCanon.body.data.tuition.summary.cashflowAmount).toBe(400_000);
    expect(overviewCanon.body.data.tuition.summary.outstandingAmount).toBe(400_000);
    expect(overviewCanon.body.data.tuition.summary.waivedCount).toBe(1);

    // Class 1 student report counts only Student 1 (Student 2 cancelled is excluded)
    const class1Students = await get(
      `/api/v1/student-report?month=${reportMonth}&classId=${class1Id}`,
      admin1Token,
    ).expect(200);
    expect(class1Students.body.data.summary.activeEnrolledStudents).toBe(1);

    // 0-ward MASTER sees empty reports
    const emptyMasterReport = await get(
      `/api/v1/tuition-report?month=${reportMonth}`,
      masterEmptyToken,
    ).expect(200);
    expect(emptyMasterReport.body.data.summary.cashflowAmount).toBe(0);

    // Ward-1 MASTER sees Class 1 cashflow (400_000), not Class 2 outstanding (400_000)
    const wardMasterTuition = await get(
      `/api/v1/tuition-report?month=${reportMonth}`,
      masterWard1Token,
    ).expect(200);
    expect(wardMasterTuition.body.data.summary.cashflowAmount).toBe(400_000);
    expect(wardMasterTuition.body.data.summary.outstandingAmount).toBe(0);

    // STUDENT SELF isolation: Student 1 sees only own WAIVED/PAID (0 outstanding), cannot probe Class 2
    const stu1Tuition = await get(
      `/api/v1/tuition-report?month=${reportMonth}`,
      student1Token,
    ).expect(200);
    expect(stu1Tuition.body.data.summary.outstandingAmount).toBe(0);
    await get(
      `/api/v1/student-report?month=${reportMonth}&classId=${class2Id}`,
      student1Token,
    ).expect(404);

    // Chart endpoints
    await get(`/api/v1/report-charts/student-report?month=${reportMonth}`, student1Token).expect(
      200,
    );
    await get(
      `/api/v1/report-charts/attendance-report?month=${reportMonth}`,
      instructorToken,
    ).expect(200);
    await get(`/api/v1/report-charts/tuition-report?month=${reportMonth}`, masterWard1Token).expect(
      200,
    );
    await get(`/api/v1/report-charts/promotion-report?month=${reportMonth}`, admin1Token).expect(
      200,
    );
  });

  it('exports scoped .xlsx workbook without secrets or unpermitted sheets', async () => {
    const adminExport = await request(app.getHttpServer())
      .get(`/api/v1/exports/system?month=${reportMonth}`)
      .set('Authorization', `Bearer ${admin1Token}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);

    const adminBuf = adminExport.body as Buffer;
    expect(adminBuf.subarray(0, 2).toString('utf8')).toBe('PK');
    const adminFiles = unzipSync(new Uint8Array(adminBuf));
    const adminXml = Object.values(adminFiles)
      .map((u) => strFromU8(u))
      .join('\n');
    expect(adminXml).toContain('Students');
    expect(adminXml).toContain('Invoices');
    expect(adminXml).not.toContain('passwordHash');
    expect(adminXml).not.toContain('bank_account');

    const instrExport = await request(app.getHttpServer())
      .get(`/api/v1/exports/system?month=${reportMonth}`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);

    const instrFiles = unzipSync(new Uint8Array(instrExport.body as Buffer));
    const instrWorkbook = strFromU8(instrFiles['xl/workbook.xml']!);
    const instrXml = Object.values(instrFiles)
      .map((u) => strFromU8(u))
      .join('\n');
    expect(instrWorkbook).not.toContain('Invoices');
    expect(instrWorkbook).not.toContain('Settings');
    expect(instrXml).not.toContain('0901112233');
  });

  it('manages province-scoped /settings CRUD (ADMIN only, secret blocking, cross-province 404)', async () => {
    await get('/api/v1/settings', masterWard1Token).expect(403);
    await get('/api/v1/settings', student1Token).expect(403);

    await send(
      'post',
      '/api/v1/settings',
      { name: 'webhook_secret', value: 'bad' },
      admin1Token,
    ).expect(400);

    const created = await send(
      'post',
      '/api/v1/settings',
      {
        name: 'tuition_exempt_min_level',
        value: 10,
        description: 'V20-08 setting test',
      },
      admin1Token,
    ).expect(201);
    const settingId = created.body.data.id as string;

    // Cross-province ADMIN gets 404
    await get(`/api/v1/settings/${settingId}`, admin2Token).expect(404);

    const updated = await send(
      'patch',
      `/api/v1/settings/${settingId}`,
      { value: 11 },
      admin1Token,
    ).expect(200);
    expect(updated.body.data.value).toBe(11);

    await send('delete', `/api/v1/settings/${settingId}`, {}, admin1Token).expect(200);
    await get(`/api/v1/settings/${settingId}`, admin1Token).expect(404);
  });

  it('scopes /audit strictly by unit and never leaks auth/security rows to MASTER/INSTRUCTOR', async () => {
    await app.get(AuditService).flush();

    await get('/api/v1/audit', student1Token).expect(403);

    const adminAudit = await get('/api/v1/audit?limit=50', admin1Token).expect(200);
    const adminEvents = (adminAudit.body.data.items as Array<{ event: string }>).map(
      (i) => i.event,
    );
    expect(adminEvents).toContain('announcement_published');

    const masterAudit = await get('/api/v1/audit?limit=50', masterWard1Token).expect(200);
    const masterEvents = (masterAudit.body.data.items as Array<{ event: string }>).map(
      (i) => i.event,
    );
    expect(masterEvents).not.toContain('login');
    expect(masterEvents).not.toContain('system_setting_created');

    const instrAudit = await get('/api/v1/audit?limit=50', instructorToken).expect(200);
    const instrEvents = (instrAudit.body.data.items as Array<{ event: string }>).map(
      (i) => i.event,
    );
    expect(instrEvents).not.toContain('login');

    const emptyMasterAudit = await get('/api/v1/audit', masterEmptyToken).expect(200);
    expect(emptyMasterAudit.body.data.items).toHaveLength(0);
  });

  it('excludes PAUSED and ARCHIVED classes from activeClasses while preserving historical reports (BUG-02)', async () => {
    const beforeDash = await get('/api/v1/dashboard', admin1Token).expect(200);
    const baselineActive = beforeDash.body.data.kpis.activeClasses as number;
    const beforeAtt = await get(
      `/api/v1/attendance-report?month=${reportMonth}`,
      admin1Token,
    ).expect(200);
    const baselineClosedSessions = beforeAtt.body.data.summary.closedSessions as number;

    const owner = await prisma.user.findUniqueOrThrow({
      where: { email: `v8-admin1-${stamp}@example.com` },
      select: { id: true },
    });
    const venue = await prisma.venue.findFirstOrThrow({
      where: { provinceId: province1Id },
      select: { id: true },
    });
    const pausedCls = await prisma.class.create({
      data: {
        name: `V8 Paused ${stamp}`,
        instructorId: owner.id,
        clubId: club1Id,
        defaultVenueId: venue.id,
        capacity: 20,
        status: 'PAUSED',
      },
    });
    const archivedCls = await prisma.class.create({
      data: {
        name: `V8 Archived ${stamp}`,
        instructorId: owner.id,
        clubId: club1Id,
        defaultVenueId: venue.id,
        capacity: 20,
        status: 'ARCHIVED',
      },
    });
    const archEnrollment = await prisma.enrollment.create({
      data: {
        studentId: student1Id,
        classId: archivedCls.id,
        enrolledAt: new Date('2026-12-01T00:00:00.000Z'),
      },
    });
    const archSchedule = await prisma.trainingSchedule.create({
      data: {
        classId: archivedCls.id,
        instructorId: owner.id,
        venueId: venue.id,
        sessionDate: new Date('2026-12-05T00:00:00.000Z'),
        startsAt: new Date('2026-12-05T11:00:00.000Z'),
        endsAt: new Date('2026-12-05T12:30:00.000Z'),
        status: 'COMPLETED',
      },
    });
    await prisma.attendanceSession.create({
      data: {
        scheduleId: archSchedule.id,
        classId: archivedCls.id,
        status: 'CLOSED',
        closedAt: new Date(),
        closedBy: owner.id,
      },
    });
    await prisma.attendanceEntry.create({
      data: {
        scheduleId: archSchedule.id,
        studentId: student1Id,
        enrollmentId: archEnrollment.id,
        status: 'PRESENT',
        confirmedAt: new Date(),
        confirmedBy: owner.id,
      },
    });
    await prisma.invoice.create({
      data: {
        invoiceNo: `INV-V8A-${String(stamp).slice(-6)}`,
        studentId: student1Id,
        classId: archivedCls.id,
        type: 'TUITION',
        period: new Date('2026-12-01T00:00:00.000Z'),
        subtotal: 250_000,
        discount: 0,
        total: 250_000,
        status: 'UNPAID',
        dueDate: new Date('2026-12-31T00:00:00.000Z'),
        createdBy: owner.id,
      },
    });
    expect(pausedCls.status).toBe('PAUSED');

    const dash = await get('/api/v1/dashboard', admin1Token).expect(200);
    expect(dash.body.data.kpis.activeClasses).toBe(baselineActive);

    const stuReport = await get(`/api/v1/student-report?month=${reportMonth}`, admin1Token).expect(
      200,
    );
    expect(stuReport.body.data.summary.activeClasses).toBe(baselineActive);

    const overview = await get(`/api/v1/reports/overview?month=${reportMonth}`, admin1Token).expect(
      200,
    );
    expect(overview.body.data.students.summary.activeClasses).toBe(baselineActive);
    expect(overview.body.data.attendance.summary.closedSessions).toBe(baselineClosedSessions + 1);
    const archivedTuitionRow = (
      overview.body.data.tuition.byClass as Array<{ classId: string; outstandingAmount: number }>
    ).find((r) => r.classId === archivedCls.id);
    expect(archivedTuitionRow?.outstandingAmount).toBe(250_000);
  });
});
