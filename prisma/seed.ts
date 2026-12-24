import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { BeltRankGroup, Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

interface SeedBeltRank {
  code: string;
  name: string;
  rankGroup: BeltRankGroup;
  orderIndex: number;
  color: string;
}

/**
 * Default province for the single-unit deployment. Real multi-unit data is
 * entered through the /wards + /provinces APIs (V20-03), never by re-seeding.
 */
const DEFAULT_PROVINCE = { code: 'HCM', name: 'Thành phố Hồ Chí Minh' };

/// System roles (BA roles seed). PARENT is kept per decision D3 alongside the
/// v20 parentName/parentPhone fields; accounts stay usable for both flows.
const SYSTEM_ROLES = [
  { code: 'ADMIN', name: 'Quản trị viên' },
  { code: 'MASTER', name: 'Võ sư' },
  { code: 'INSTRUCTOR', name: 'Huấn luyện viên' },
  { code: 'STUDENT', name: 'Võ sinh' },
  { code: 'PARENT', name: 'Phụ huynh' },
];

/**
 * Functional modules for the permission matrix — the BA module list
 * (E:\Vovinam\02_vovinam_core_logic_views_seed.sql) minus the payment modules
 * (online-payments/transactions/payment-confirmations belong to the payment
 * teammate per 02-PAYMENT-BOUNDARY-CONTRACT.md) plus `venues` (R2 gap fix).
 */
const APP_MODULES = [
  { code: 'wards', name: 'Quản lý phường' },
  { code: 'clubs', name: 'Quản lý câu lạc bộ' },
  { code: 'venues', name: 'Địa điểm tập' },
  { code: 'users', name: 'Tài khoản người dùng' },
  { code: 'roles', name: 'Vai trò & phân quyền' },
  { code: 'students', name: 'Hồ sơ võ sinh' },
  { code: 'masters', name: 'Đội ngũ võ sư' },
  { code: 'instructors', name: 'Huấn luyện viên' },
  { code: 'classes', name: 'Quản lý lớp học' },
  { code: 'enrollments', name: 'Phân lớp võ sinh' },
  { code: 'schedules', name: 'Lịch tập' },
  { code: 'attendance', name: 'Điểm danh' },
  { code: 'leaves', name: 'Đơn xin nghỉ' },
  { code: 'evaluations', name: 'Đánh giá võ sinh' },
  { code: 'ranks', name: 'Danh mục cấp đai' },
  { code: 'promotions', name: 'Đề xuất thi lên đai' },
  { code: 'exams', name: 'Kỳ thi thăng đai' },
  { code: 'exam-results', name: 'Kết quả thi' },
  { code: 'belt-history', name: 'Lịch sử cấp đai' },
  { code: 'tuition', name: 'Quản lý học phí' },
  { code: 'discounts', name: 'Miễn giảm học phí' },
  { code: 'invoices', name: 'Thu phí khóa học' },
  { code: 'announcements', name: 'Thông báo' },
  { code: 'student-report', name: 'Báo cáo võ sinh' },
  { code: 'attendance-report', name: 'Báo cáo điểm danh' },
  { code: 'tuition-report', name: 'Báo cáo học phí' },
  { code: 'promotion-report', name: 'Báo cáo thăng đai' },
  { code: 'settings', name: 'Cài đặt hệ thống' },
  { code: 'audit', name: 'Nhật ký hệ thống' },
];

/**
 * Default role × module × action matrix (V|C|E|D|A|P) — the BA matrix from
 * E:\Vovinam\02_vovinam_core_logic_views_seed.sql verbatim (233 rows). PARENT
 * follows STUDENT (D3). This is a starting point: /permissions (V20-02) edits
 * it, and scope enforcement lands with the ScopeService.
 */
const DEFAULT_MATRIX: Record<string, Record<string, string>> = {
  wards: { ADMIN: 'VCED', MASTER: 'VCED' },
  clubs: { ADMIN: 'VCED', MASTER: 'VCED' },
  venues: { ADMIN: 'VCED', MASTER: 'VCE' },
  users: { ADMIN: 'VCED' },
  roles: { ADMIN: 'VCED' },
  students: { ADMIN: 'VCED', MASTER: 'VCE', INSTRUCTOR: 'V', STUDENT: 'VE', PARENT: 'VE' },
  masters: { ADMIN: 'VCED', MASTER: 'V' },
  instructors: { ADMIN: 'VCED', MASTER: 'VCE' },
  classes: { ADMIN: 'VCED', MASTER: 'VCE', INSTRUCTOR: 'V' },
  enrollments: { ADMIN: 'VCED', MASTER: 'VCE', INSTRUCTOR: 'V' },
  schedules: { ADMIN: 'VCED', MASTER: 'VCE', INSTRUCTOR: 'VCE', STUDENT: 'V', PARENT: 'V' },
  attendance: { ADMIN: 'VCED', MASTER: 'VCE', INSTRUCTOR: 'VCE', STUDENT: 'V', PARENT: 'V' },
  leaves: { ADMIN: 'VCEDA', MASTER: 'VEDA', INSTRUCTOR: 'VA', STUDENT: 'VC', PARENT: 'VC' },
  evaluations: { ADMIN: 'VCED', MASTER: 'VCE', INSTRUCTOR: 'VCE', STUDENT: 'V', PARENT: 'V' },
  ranks: { ADMIN: 'VCED', MASTER: 'VCE', INSTRUCTOR: 'V', STUDENT: 'V', PARENT: 'V' },
  promotions: { ADMIN: 'VCEDA', MASTER: 'VCEA', INSTRUCTOR: 'VC', STUDENT: 'V', PARENT: 'V' },
  exams: { ADMIN: 'VCEDA', MASTER: 'VCEA', INSTRUCTOR: 'V', STUDENT: 'V', PARENT: 'V' },
  'exam-results': { ADMIN: 'VCEDA', MASTER: 'VCE', INSTRUCTOR: 'V', STUDENT: 'V', PARENT: 'V' },
  'belt-history': { ADMIN: 'V', MASTER: 'V', INSTRUCTOR: 'V', STUDENT: 'V', PARENT: 'V' },
  tuition: { ADMIN: 'VCED', MASTER: 'V', INSTRUCTOR: 'V', STUDENT: 'V', PARENT: 'V' },
  discounts: { ADMIN: 'VCA', MASTER: 'VCA', INSTRUCTOR: 'VC', STUDENT: 'V', PARENT: 'V' },
  invoices: { ADMIN: 'VCEDP', MASTER: 'VCEP', INSTRUCTOR: 'VEP', STUDENT: 'V', PARENT: 'V' },
  announcements: { ADMIN: 'VCEDP', MASTER: 'VCP', INSTRUCTOR: 'VCP', STUDENT: 'V', PARENT: 'V' },
  'student-report': { ADMIN: 'V', MASTER: 'V', INSTRUCTOR: 'V', STUDENT: 'V', PARENT: 'V' },
  'attendance-report': { ADMIN: 'V', MASTER: 'V', INSTRUCTOR: 'V', STUDENT: 'V', PARENT: 'V' },
  'tuition-report': { ADMIN: 'V', MASTER: 'V', INSTRUCTOR: 'V', STUDENT: 'V', PARENT: 'V' },
  'promotion-report': { ADMIN: 'V', MASTER: 'V', INSTRUCTOR: 'V', STUDENT: 'V', PARENT: 'V' },
  settings: { ADMIN: 'VCED' },
  audit: { ADMIN: 'V', MASTER: 'V', INSTRUCTOR: 'V' },
};

function buildBeltRanks(): SeedBeltRank[] {
  const groups = [
    { group: BeltRankGroup.LAM, levels: 3, name: 'Blue Belt', color: 'blue' },
    { group: BeltRankGroup.VANG, levels: 3, name: 'Yellow Belt', color: 'yellow' },
    { group: BeltRankGroup.DO, levels: 6, name: 'Red Belt', color: 'red' },
    { group: BeltRankGroup.HUYEN, levels: 3, name: 'Black Belt', color: 'black' },
  ];
  const ranks: SeedBeltRank[] = [];
  let orderIndex = 1;
  for (const entry of groups) {
    for (let level = 1; level <= entry.levels; level += 1) {
      ranks.push({
        code: `${entry.group}_${level}`,
        name: `${entry.name} ${level}`,
        rankGroup: entry.group,
        orderIndex,
        color: entry.color,
      });
      orderIndex += 1;
    }
  }
  return ranks;
}

function assertSeedPasswordPolicy(password: string, email: string): void {
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new Error('ADMIN_PASSWORD must be at least 8 characters and contain letters and digits');
  }
  const localPart = (email.split('@')[0] ?? '').toLowerCase();
  if (localPart.length >= 3 && password.toLowerCase().includes(localPart)) {
    throw new Error('ADMIN_PASSWORD must not contain the admin email local part');
  }
}

async function main(): Promise<void> {
  // ── v20 organization & RBAC baseline ────────────────────────────────────────
  const province = await prisma.province.upsert({
    where: { code: DEFAULT_PROVINCE.code },
    create: DEFAULT_PROVINCE,
    // Name edits by the club master survive re-seeding.
    update: {},
  });
  console.info(`Seeded default province ${DEFAULT_PROVINCE.code}`);

  for (const role of SYSTEM_ROLES) {
    await prisma.role.upsert({
      where: { code: role.code },
      create: { ...role, isSystem: true },
      // Empty update: edits through /roles are never overwritten by a re-seed.
      update: {},
    });
  }
  console.info(`Seeded ${SYSTEM_ROLES.length} system roles`);

  for (const module of APP_MODULES) {
    await prisma.appModule.upsert({
      where: { code: module.code },
      create: module,
      update: {},
    });
  }
  console.info(`Seeded ${APP_MODULES.length} app modules`);

  const roles = await prisma.role.findMany({
    where: { code: { in: SYSTEM_ROLES.map((r) => r.code) } },
  });
  const roleByCode = new Map(roles.map((role) => [role.code, role.id]));
  const matrixRows: Array<{
    roleId: string;
    moduleCode: string;
    action: 'V' | 'C' | 'E' | 'D' | 'A' | 'P';
  }> = [];
  for (const [moduleCode, byRole] of Object.entries(DEFAULT_MATRIX)) {
    for (const [roleCode, actions] of Object.entries(byRole)) {
      const roleId = roleByCode.get(roleCode);
      if (roleId === undefined) {
        throw new Error(`Default matrix references unknown role ${roleCode}`);
      }
      for (const action of actions.split('') as Array<'V' | 'C' | 'E' | 'D' | 'A' | 'P'>) {
        matrixRows.push({ roleId, moduleCode, action });
      }
    }
  }
  const existingPermissions = await prisma.rolePermission.count();
  if (existingPermissions === 0) {
    await prisma.rolePermission.createMany({ data: matrixRows, skipDuplicates: true });
    console.info(`Seeded default permission matrix (${matrixRows.length} cells)`);
  } else {
    console.info(`Permission matrix already populated (${existingPermissions} cells); skipping`);
  }

  // ── D4: tuition exemption is a configurable per-province threshold ─────────
  await prisma.systemSetting.upsert({
    where: { provinceId_name: { provinceId: province.id, name: 'tuition_exempt_min_level' } },
    create: {
      provinceId: province.id,
      name: 'tuition_exempt_min_level',
      // null = nobody is exempt. The BA's literal "level >= 6" is NOT seeded: this
      // repo numbers its rank ladder differently, so a number copied from the BA
      // document would silently exempt a different set of belts. The owner sets it.
      value: Prisma.JsonNull,
      description:
        'Belt orderIndex >= this value skips batch tuition invoice generation (UC-26.13; D4). null = nobody exempt.',
      updatedBy: null,
    },
    // Empty update: a club-changed threshold is never reset by a re-seed.
    update: {},
  });
  console.info(
    'Seeded system setting tuition_exempt_min_level (null: nobody exempt until configured)',
  );

  // ── Belt rank catalog ───────────────────────────────────────────────────────
  const beltRanks = buildBeltRanks();
  for (const rank of beltRanks) {
    // Empty update: club edits to seeded ranks are never overwritten by a re-seed.
    await prisma.beltRank.upsert({ where: { code: rank.code }, create: rank, update: {} });
  }
  console.info(`Seeded ${beltRanks.length} belt ranks`);

  // Club configuration defaults (plan sections 6, 7.7, 10). Real values are set by
  // the club master before go-live — the seed only guarantees the keys exist with
  // safe shapes. Empty update: admin edits are never overwritten by a re-seed.
  await prisma.appSetting.upsert({
    where: { key: 'tuition_rates' },
    // Per-class monthly VND rate; keyed by the classes.id UUID.
    create: { key: 'tuition_rates', value: {} },
    update: {},
  });
  await prisma.appSetting.upsert({
    where: { key: 'bank_account' },
    // The fee-collecting account MUST be in the legal entity's name (plan 10);
    // the QR flow refuses to run until bin/number/name are filled in.
    create: {
      key: 'bank_account',
      value: { owner_type: 'BUSINESS', bin: '', number: '', name: '' },
    },
    update: {},
  });
  console.info('Seeded app settings (tuition_rates, bank_account)');

  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (email === undefined || email === '' || password === undefined || password === '') {
    console.info('ADMIN_EMAIL / ADMIN_PASSWORD not set; skipping admin seed');
  } else {
    assertSeedPasswordPolicy(password, email);
    const adminRoleId = roleByCode.get('ADMIN');
    // Empty update: an existing admin (possibly role/person-scoped by v20 flows)
    // is never overwritten. The account is born verified: there is no self-verify
    // flow for a seeded bootstrap account, and login requires a verified email.
    await prisma.user.upsert({
      where: { email },
      create: {
        email,
        passwordHash: await bcrypt.hash(password, 10),
        role: 'ADMIN',
        roleId: adminRoleId,
        emailVerifiedAt: new Date(),
        scopeLevel: 'PROVINCE',
        provinceId: province.id,
        managesGlobalRoles: true,
      },
      update: {},
    });
    if (adminRoleId !== undefined) {
      await prisma.user.updateMany({
        where: { email, role: 'ADMIN', roleId: null },
        data: { roleId: adminRoleId },
      });
    }
    console.info(`Seeded admin ${email}`);
  }

  if (process.env.SEED_DEMO_DATA !== 'true') {
    console.info('SEED_DEMO_DATA not enabled; skipping demo dataset');
    return;
  }
  await seedDemoDataset(province.id, roleByCode);
}

/** 8-char invite codes from the same unambiguous alphabet the students module uses. */
function generateInviteCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 8; i += 1) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
}

function timeOnly(hour: number, minute: number): Date {
  return new Date(Date.UTC(1970, 0, 1, hour, minute));
}

function daysFromNow(days: number): Date {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

/**
 * Simulated dataset for the thesis demo (plan risk register: "seed via
 * app_settings + admin, nothing hardcoded" applies to real club data; this
 * dataset exists only so a fresh deployment can demonstrate every flow).
 * Gated behind SEED_DEMO_DATA=true and all-or-nothing idempotent: the marker
 * account below skips the whole block once it exists.
 */
async function seedDemoDataset(
  defaultProvinceId: string,
  roleByCode: Map<string, string>,
): Promise<void> {
  const DEMO_PASSWORD = 'Demo#2026';
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const marker = await prisma.user.findUnique({ where: { email: 'demo-instructor@example.com' } });
  if (marker !== null) {
    console.info('Demo dataset already seeded; skipping');
    return;
  }

  const admin = await prisma.user.upsert({
    where: { email: 'demo-admin@example.com' },
    create: {
      email: 'demo-admin@example.com',
      passwordHash,
      role: 'ADMIN',
      roleId: roleByCode.get('ADMIN'),
      emailVerifiedAt: new Date(),
      scopeLevel: 'PROVINCE',
      provinceId: defaultProvinceId,
      managesGlobalRoles: true,
    },
    update: {},
  });
  const instructor = await prisma.user.create({
    data: {
      email: 'demo-instructor@example.com',
      passwordHash,
      role: 'INSTRUCTOR',
      roleId: roleByCode.get('INSTRUCTOR'),
      emailVerifiedAt: new Date(),
    },
  });
  const parent = await prisma.user.create({
    data: {
      email: 'demo-parent@example.com',
      passwordHash,
      role: 'PARENT',
      roleId: roleByCode.get('PARENT'),
      emailVerifiedAt: new Date(),
    },
  });
  const adultStudent = await prisma.user.create({
    data: {
      email: 'demo-student@example.com',
      passwordHash,
      role: 'STUDENT',
      roleId: roleByCode.get('STUDENT'),
      emailVerifiedAt: new Date(),
    },
  });
  console.info(
    'Seeded demo accounts (password Demo#2026): demo-admin/demo-instructor/demo-parent/demo-student @example.com',
  );

  const ranks = await prisma.beltRank.findMany({ orderBy: { orderIndex: 'asc' } });
  const lam1 = ranks.find((r) => r.code === 'LAM_1');
  const lam2 = ranks.find((r) => r.code === 'LAM_2');
  const vang1 = ranks.find((r) => r.code === 'VANG_1');

  const adultProfile = await prisma.studentProfile.create({
    data: {
      userId: adultStudent.id,
      fullName: 'Le Van Tuan',
      dob: new Date('2006-03-12'),
      gender: 'MALE',
      phone: '0901110001',
      address: '12 Nguyen Trai, Q1',
      medicalNotes: 'None',
      inviteCode: generateInviteCode(),
      status: 'ACTIVE',
      currentBeltRankId: lam2?.id,
    },
  });
  const minorB = await prisma.studentProfile.create({
    data: {
      fullName: 'Nguyen Thi Bong',
      dob: new Date('2014-07-20'),
      gender: 'FEMALE',
      phone: '0902220002',
      emergencyContactName: 'Nguyen Van Ba',
      emergencyContactPhone: '0902220003',
      medicalNotes: 'Allergic to peanuts',
      inviteCode: generateInviteCode(),
      status: 'ACTIVE',
      currentBeltRankId: lam1?.id,
    },
  });
  const minorC = await prisma.studentProfile.create({
    data: {
      fullName: 'Tran Van Cuong',
      dob: new Date('2012-11-05'),
      gender: 'MALE',
      phone: '0903330003',
      emergencyContactName: 'Tran Thi D',
      emergencyContactPhone: '0903330004',
      inviteCode: generateInviteCode(),
      status: 'ACTIVE',
    },
  });
  await prisma.parentStudentLink.createMany({
    data: [
      { parentUserId: parent.id, studentId: minorB.id, verified: true, verifiedByUserId: admin.id },
      { parentUserId: parent.id, studentId: minorC.id, verified: true, verifiedByUserId: admin.id },
    ],
  });

  const demoVenue = await prisma.venue.upsert({
    where: {
      provinceId_locationKey: { provinceId: defaultProvinceId, locationKey: 'demo-san-nvh' },
    },
    create: {
      provinceId: defaultProvinceId,
      name: 'San nha van hoa',
      locationKey: 'demo-san-nvh',
    },
    update: {},
  });

  const basicClass = await prisma.class.create({
    data: {
      name: 'Lop Co ban (Co ban - nang cao 1)',
      instructorId: instructor.id,
      defaultVenueId: demoVenue.id,
      location: 'San nha van hoa',
      capacity: 30,
      status: 'ACTIVE',
      schedules: {
        create: [
          {
            weekday: 1,
            startTime: timeOnly(18, 0),
            endTime: timeOnly(19, 30),
            effectiveFrom: daysFromNow(-30),
          },
          {
            weekday: 3,
            startTime: timeOnly(18, 0),
            endTime: timeOnly(19, 30),
            effectiveFrom: daysFromNow(-30),
          },
          {
            weekday: 5,
            startTime: timeOnly(18, 0),
            endTime: timeOnly(19, 30),
            effectiveFrom: daysFromNow(-30),
          },
        ],
      },
    },
  });
  const advancedClass = await prisma.class.create({
    data: {
      name: 'Lop Nang cao',
      instructorId: instructor.id,
      location: 'San nha van hoa',
      capacity: 20,
      status: 'ACTIVE',
      schedules: {
        create: [
          {
            weekday: 2,
            startTime: timeOnly(19, 0),
            endTime: timeOnly(20, 30),
            effectiveFrom: daysFromNow(-30),
          },
          {
            weekday: 4,
            startTime: timeOnly(19, 0),
            endTime: timeOnly(20, 30),
            effectiveFrom: daysFromNow(-30),
          },
        ],
      },
    },
  });
  const enrolledStart = daysFromNow(-30);
  const adultBasicEnrollment = await prisma.enrollment.create({
    data: { studentId: adultProfile.id, classId: basicClass.id, enrolledAt: enrolledStart },
  });
  const minorBBasicEnrollment = await prisma.enrollment.create({
    data: { studentId: minorB.id, classId: basicClass.id, enrolledAt: enrolledStart },
  });
  await prisma.enrollment.create({
    data: { studentId: minorC.id, classId: advancedClass.id, enrolledAt: enrolledStart },
  });

  const now = new Date();
  const thisMonth = now.getUTCMonth() + 1;
  const thisYear = now.getUTCFullYear();
  const sessionDate1 = daysFromNow(-7);
  const sessionDate2 = daysFromNow(-3);
  const sessionDateFuture = daysFromNow(5);
  const schedule1 = await prisma.trainingSchedule.create({
    data: {
      classId: basicClass.id,
      instructorId: instructor.id,
      venueId: demoVenue.id,
      sessionDate: sessionDate1,
      startsAt: new Date(sessionDate1.getTime() + 11 * 3_600_000),
      endsAt: new Date(sessionDate1.getTime() + 12.5 * 3_600_000),
      status: 'COMPLETED',
    },
  });
  const schedule2 = await prisma.trainingSchedule.create({
    data: {
      classId: basicClass.id,
      instructorId: instructor.id,
      venueId: demoVenue.id,
      sessionDate: sessionDate2,
      startsAt: new Date(sessionDate2.getTime() + 11 * 3_600_000),
      endsAt: new Date(sessionDate2.getTime() + 12.5 * 3_600_000),
      status: 'COMPLETED',
    },
  });
  const futureSchedule = await prisma.trainingSchedule.create({
    data: {
      classId: basicClass.id,
      instructorId: instructor.id,
      venueId: demoVenue.id,
      sessionDate: sessionDateFuture,
      startsAt: new Date(sessionDateFuture.getTime() + 11 * 3_600_000),
      endsAt: new Date(sessionDateFuture.getTime() + 12.5 * 3_600_000),
      status: 'SCHEDULED',
    },
  });
  await prisma.attendanceSession.createMany({
    data: [
      {
        scheduleId: schedule1.id,
        classId: basicClass.id,
        status: 'CLOSED',
        closedAt: now,
        closedBy: instructor.id,
      },
      {
        scheduleId: schedule2.id,
        classId: basicClass.id,
        status: 'CLOSED',
        closedAt: now,
        closedBy: instructor.id,
      },
    ],
  });
  await prisma.attendanceEntry.createMany({
    data: [
      {
        scheduleId: schedule1.id,
        studentId: adultProfile.id,
        enrollmentId: adultBasicEnrollment.id,
        status: 'PRESENT',
        confirmedAt: now,
        confirmedBy: instructor.id,
      },
      {
        scheduleId: schedule1.id,
        studentId: minorB.id,
        enrollmentId: minorBBasicEnrollment.id,
        status: 'PRESENT',
        confirmedAt: now,
        confirmedBy: instructor.id,
      },
      {
        scheduleId: schedule2.id,
        studentId: adultProfile.id,
        enrollmentId: adultBasicEnrollment.id,
        status: 'LATE',
        confirmedAt: now,
        confirmedBy: instructor.id,
      },
      {
        scheduleId: schedule2.id,
        studentId: minorB.id,
        enrollmentId: minorBBasicEnrollment.id,
        status: 'ABSENT',
        confirmedAt: now,
        confirmedBy: instructor.id,
      },
    ],
  });

  const rateKey = `${thisYear}-${String(thisMonth).padStart(2, '0')}`;
  // The base bootstrap above already created both keys with empty values, so
  // these upserts must WRITE on update too — a no-op update left the demo
  // dataset without rates or a usable receiving account (found by UAT).
  const demoRates = { [basicClass.id]: 400000, [advancedClass.id]: 500000 };
  await prisma.appSetting.upsert({
    where: { key: 'tuition_rates' },
    create: {
      key: 'tuition_rates',
      value: demoRates,
      updatedBy: admin.id,
    },
    update: { value: demoRates, updatedBy: admin.id },
  });
  const demoBankAccount = {
    owner_type: 'BUSINESS',
    bin: '970422',
    number: '9012345678901',
    name: 'VOVINAM DEMO CLUB',
  };
  await prisma.appSetting.upsert({
    where: { key: 'bank_account' },
    create: {
      key: 'bank_account',
      value: demoBankAccount,
      updatedBy: admin.id,
    },
    update: { value: demoBankAccount, updatedBy: admin.id },
  });
  await prisma.invoice.createMany({
    data: [
      {
        invoiceNo: `INV-${thisYear}-D001`,
        studentId: adultProfile.id,
        type: 'TUITION',
        periodMonth: thisMonth,
        periodYear: thisYear,
        subtotal: 400000,
        discount: 0,
        total: 400000,
        status: 'UNPAID',
        dueDate: daysFromNow(10),
        createdBy: admin.id,
      },
      {
        invoiceNo: `INV-${thisYear}-D002`,
        studentId: minorB.id,
        type: 'TUITION',
        periodMonth: thisMonth,
        periodYear: thisYear,
        subtotal: 400000,
        discount: 0,
        total: 400000,
        status: 'PAID',
        dueDate: daysFromNow(10),
        createdBy: admin.id,
      },
    ],
  });
  const paidInvoice = await prisma.invoice.findUniqueOrThrow({
    where: { invoiceNo: `INV-${thisYear}-D002` },
  });
  await prisma.paymentTransaction.create({
    data: {
      invoiceId: paidInvoice.id,
      orderRef: 'VVDEMO001',
      gateway: 'CASH',
      amount: 400000,
      status: 'SUCCESS',
      paidAt: new Date(),
      recordedBy: admin.id,
      note: 'Demo cash payment',
    },
  });
  console.info(`Seeded demo invoices for ${rateKey} (one UNPAID, one PAID via CASH)`);

  const exam = await prisma.beltExam.create({
    data: {
      code: `EXAM-${thisYear}-D1`,
      title: `Ky thi thang dai dot ${thisMonth}/${thisYear}`,
      examDate: daysFromNow(21),
      location: 'San nha van hoa',
      targetRankId: vang1?.id ?? 1,
      feeAmount: 300000,
      capacity: 20,
      registrationDeadline: daysFromNow(14),
      status: 'OPEN',
    },
  });
  await prisma.examRegistration.create({
    data: {
      examId: exam.id,
      studentId: adultProfile.id,
      currentRankId: lam2?.id,
      targetRankId: vang1?.id ?? 1,
      status: 'PENDING_PAYMENT',
    },
  });

  await prisma.studentEvaluation.create({
    data: {
      studentId: adultProfile.id,
      authorUserId: instructor.id,
      classId: basicClass.id,
      period: new Date(Date.UTC(thisYear, thisMonth - 1, 1)),
      periodMonth: thisMonth,
      periodYear: thisYear,
      rating: 8,
      comment: 'Tien bo ro rat ve ky thuat don thang; can ren them the luc.',
    },
  });
  await prisma.leaveRequest.create({
    data: {
      studentId: minorB.id,
      classId: basicClass.id,
      scheduleId: futureSchedule.id,
      requestedByUserId: parent.id,
      sessionDate: sessionDateFuture,
      reason: 'Ho dem di kham bac si',
      status: 'PENDING',
    },
  });
  await prisma.announcement.createMany({
    data: [
      {
        title: 'Thong bao: lich thi thang dai dot nay',
        body: 'Ky thi se dien ra vao chu nhat gan nhat tai san nha van hoa. Vui long co mat dung gio.',
        audience: 'ALL',
        createdBy: admin.id,
      },
      {
        title: 'Lop co ban: doi dong phuc tap luyen',
        body: 'Buoi sau lop co ban tap luyen voi dong phuc. Don quen di hoc.',
        audience: 'CLASS',
        classId: basicClass.id,
        createdBy: instructor.id,
      },
    ],
  });
  await prisma.discountCode.create({
    data: {
      code: 'CHAOBAN',
      description: 'Giam 10% cho thang dau',
      percentOff: 10,
      validFrom: daysFromNow(-1),
      validUntil: daysFromNow(60),
    },
  });
  console.info(
    'Seeded demo classes, attendance, invoices, exam, evaluation, leave request, announcements, discount code',
  );
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (error: unknown) => {
    console.error(error);
    await prisma.$disconnect();
    process.exitCode = 1;
  });
