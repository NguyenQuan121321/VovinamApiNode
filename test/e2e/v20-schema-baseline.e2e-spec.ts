import { PermissionAction, Prisma, PrismaClient } from '@prisma/client';

/**
 * V20-01 schema baseline (decisions D1-D4 in .agents/v20-alignment/DECISIONS_LOG.md):
 * integrity that only the database enforces. The btree_gist exclusion constraints
 * are hand-written SQL that no route relies on yet, and a wrong predicate would
 * stay invisible until V20-04 builds /schedules on it, so they are exercised
 * against a migrated database directly. Prisma gives an exclusion violation no
 * error code, which is why the constraint name is what the assertions look for.
 */
describe('V20-01 schema baseline: exclusion constraints, keys and review columns (e2e)', () => {
  let prisma: PrismaClient;
  // The constraints compare stored values only: fixed instants keep the cases readable.
  // 2026-01-05 01:30 Vietnamese time is 2026-01-04 18:30 UTC.
  const at = (dayOffset: number, hour: number, minute = 0): Date =>
    new Date(Date.UTC(2026, 0, 5 + dayOffset, hour, minute));
  const january5 = new Date(Date.UTC(2026, 0, 5));
  const stamp = `${Date.now()}`;
  // belt_ranks.order_index is unique: each rank below takes its own slot for this run.
  const rankOrderIndex = (slot: 0 | 1 | 2) =>
    1_000_000_000 + slot * 100_000_000 + (Number(stamp) % 100_000_000);
  const ids: {
    province: string;
    ward: string;
    club: string;
    venue1: string;
    venue2: string;
    instructor1: string;
    instructor2: string;
    class1: string;
    class2: string;
    class3: string;
    student1: string;
    student2: string;
  } = {
    province: '',
    ward: '',
    club: '',
    venue1: '',
    venue2: '',
    instructor1: '',
    instructor2: '',
    class1: '',
    class2: '',
    class3: '',
    student1: '',
    student2: '',
  };

  /** The error the database rejected the write with, or undefined when it accepted it. */
  async function rejectionOf(write: () => Promise<unknown>): Promise<unknown> {
    try {
      await write();
      return undefined;
    } catch (error) {
      return error;
    }
  }

  /** Resolves when the write is rejected by the named exclusion constraint. */
  async function expectExclusion(write: () => Promise<unknown>, constraint: string) {
    const caught = await rejectionOf(write);
    expect(caught).toBeDefined();
    expect(caught).toBeInstanceOf(Prisma.PrismaClientUnknownRequestError);
    expect((caught as Error).message).toContain(constraint);
  }

  /** Resolves when the write is rejected by a unique key. */
  async function expectUniqueViolation(write: () => Promise<unknown>) {
    const caught = await rejectionOf(write);
    expect(caught).toBeDefined();
    expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((caught as Prisma.PrismaClientKnownRequestError).code).toBe('P2002');
  }

  beforeAll(async () => {
    if (process.env.DATABASE_URL === undefined || process.env.DATABASE_URL === '') {
      throw new Error('DATABASE_URL must be set for e2e tests');
    }
    prisma = new PrismaClient();
    const province = await prisma.province.create({
      data: { code: `PB${stamp}`.slice(-20), name: 'Baseline Province' },
    });
    ids.province = province.id;
    const ward = await prisma.ward.create({
      data: { provinceId: province.id, code: `W${stamp}`.slice(-20), name: 'Baseline Ward' },
    });
    ids.ward = ward.id;
    const club = await prisma.club.create({
      data: { wardId: ward.id, code: 'C1', name: 'Baseline Club', address: 'Baseline address' },
    });
    ids.club = club.id;
    // Two venues keep each schedule case on exactly one exclusion constraint.
    const venue1 = await prisma.venue.create({
      data: { provinceId: province.id, name: 'Baseline Venue One', locationKey: `v1-${stamp}` },
    });
    const venue2 = await prisma.venue.create({
      data: { provinceId: province.id, name: 'Baseline Venue Two', locationKey: `v2-${stamp}` },
    });
    ids.venue1 = venue1.id;
    ids.venue2 = venue2.id;
    const instructorData = (suffix: string) => ({
      email: `baseline-instructor-${suffix}-${stamp}@example.com`,
      passwordHash: 'not-a-login',
      role: 'INSTRUCTOR' as const,
      emailVerifiedAt: new Date(),
    });
    const instructor1 = await prisma.user.create({ data: instructorData('one') });
    const instructor2 = await prisma.user.create({ data: instructorData('two') });
    ids.instructor1 = instructor1.id;
    ids.instructor2 = instructor2.id;
    const class1 = await prisma.class.create({
      data: { name: 'Baseline Class One', instructorId: instructor1.id, clubId: club.id },
    });
    // Same instructor as class1: only the class key separates their schedules.
    const class2 = await prisma.class.create({
      data: { name: 'Baseline Class Two', instructorId: instructor1.id, clubId: club.id },
    });
    const class3 = await prisma.class.create({
      data: { name: 'Baseline Class Three', instructorId: instructor2.id, clubId: club.id },
    });
    ids.class1 = class1.id;
    ids.class2 = class2.id;
    ids.class3 = class3.id;
    const studentData = (prefix: string) => ({
      fullName: `Baseline Student ${prefix}`,
      dob: new Date('2010-02-01'),
      gender: 'MALE' as const,
      inviteCode: `${prefix}${stamp.slice(-7)}`,
    });
    const student1 = await prisma.studentProfile.create({ data: studentData('S') });
    const student2 = await prisma.studentProfile.create({ data: studentData('T') });
    ids.student1 = student1.id;
    ids.student2 = student2.id;
  });

  beforeEach(async () => {
    await prisma.enrollment.deleteMany({
      where: { studentId: { in: [ids.student1, ids.student2] } },
    });
    await prisma.trainingSchedule.deleteMany({
      where: { classId: { in: [ids.class1, ids.class2, ids.class3] } },
    });
  });

  afterAll(async () => {
    await prisma.enrollment.deleteMany({
      where: { studentId: { in: [ids.student1, ids.student2] } },
    });
    await prisma.trainingSchedule.deleteMany({
      where: { classId: { in: [ids.class1, ids.class2, ids.class3] } },
    });
    await prisma.class.deleteMany({
      where: { id: { in: [ids.class1, ids.class2, ids.class3] } },
    });
    await prisma.studentProfile.deleteMany({
      where: { id: { in: [ids.student1, ids.student2] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [ids.instructor1, ids.instructor2] } },
    });
    await prisma.venue.deleteMany({ where: { id: { in: [ids.venue1, ids.venue2] } } });
    await prisma.club.deleteMany({ where: { id: ids.club } });
    await prisma.ward.deleteMany({ where: { id: ids.ward } });
    await prisma.province.deleteMany({ where: { id: ids.province } });
    await prisma.$disconnect();
  });

  describe('enrollment periods (enrollments_period_overlap_excl)', () => {
    const enroll = (
      studentId: string,
      classId: string,
      enrolledAt: Date,
      leftAt: Date | null = null,
    ) => prisma.enrollment.create({ data: { studentId, classId, enrolledAt, leftAt } });

    it('rejects a second open period for the same student and class', async () => {
      await enroll(ids.student1, ids.class1, at(0, 8));
      // A later timestamp satisfies the v3 unique key (student, class, enrolled_at).
      await expectExclusion(
        () => enroll(ids.student1, ids.class1, at(0, 9)),
        'enrollments_period_overlap_excl',
      );
    });

    it('rejects a period inside a closed one', async () => {
      await enroll(ids.student1, ids.class1, at(0, 8), at(10, 8));
      await expectExclusion(
        () => enroll(ids.student1, ids.class1, at(5, 8)),
        'enrollments_period_overlap_excl',
      );
    });

    it('accepts a rejoin on the day of leaving: the ranges are half-open', async () => {
      const closed = await enroll(ids.student1, ids.class1, at(0, 23, 50), at(1, 0, 10));
      const rejoined = await enroll(ids.student1, ids.class1, at(1, 6));
      expect(closed.leftAt).not.toBeNull();
      expect(rejoined.leftAt).toBeNull();
    });

    it('accepts a rejoin after a same-day leave: that range is empty', async () => {
      await enroll(ids.student1, ids.class1, at(0, 8), at(0, 20));
      await enroll(ids.student1, ids.class1, at(1, 8));
      const rows = await prisma.enrollment.count({
        where: { studentId: ids.student1, classId: ids.class1 },
      });
      expect(rows).toBe(2);
    });

    it('ignores a cancelled row', async () => {
      await enroll(ids.student1, ids.class1, at(0, 8));
      await prisma.enrollment.create({
        data: {
          studentId: ids.student1,
          classId: ids.class1,
          enrolledAt: at(0, 9),
          cancelledAt: new Date(),
        },
      });
      const rows = await prisma.enrollment.count({
        where: { studentId: ids.student1, classId: ids.class1 },
      });
      expect(rows).toBe(2);
    });

    it('does not compare other students or other classes', async () => {
      await enroll(ids.student1, ids.class1, at(0, 8));
      await enroll(ids.student2, ids.class1, at(0, 8));
      await enroll(ids.student1, ids.class2, at(0, 8));
      const rows = await prisma.enrollment.count({
        where: { studentId: { in: [ids.student1, ids.student2] } },
      });
      expect(rows).toBe(3);
    });
  });

  describe('training schedule overlaps', () => {
    const schedule = (
      classId: string,
      instructorId: string,
      venueId: string,
      startsAt: Date,
      endsAt: Date,
      status: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED' = 'SCHEDULED',
    ) =>
      prisma.trainingSchedule.create({
        data: { classId, instructorId, venueId, sessionDate: january5, startsAt, endsAt, status },
      });
    // The first session of every case: class1, instructor1, venue1, 10:00-11:30.
    const first = () => schedule(ids.class1, ids.instructor1, ids.venue1, at(0, 10), at(0, 11, 30));

    it('rejects two overlapping sessions of one class', async () => {
      await first();
      await expectExclusion(
        () => schedule(ids.class1, ids.instructor2, ids.venue2, at(0, 11), at(0, 12)),
        'training_schedules_class_overlap_excl',
      );
    });

    it('rejects one instructor teaching two classes at once', async () => {
      await first();
      await expectExclusion(
        () => schedule(ids.class2, ids.instructor1, ids.venue2, at(0, 10, 15), at(0, 11)),
        'training_schedules_instructor_overlap_excl',
      );
    });

    it('rejects one venue hosting two sessions at once', async () => {
      await first();
      await expectExclusion(
        () => schedule(ids.class3, ids.instructor2, ids.venue1, at(0, 10, 15), at(0, 11)),
        'training_schedules_venue_overlap_excl',
      );
    });

    it('accepts back-to-back sessions: the ranges are half-open', async () => {
      await first();
      const next = await schedule(
        ids.class1,
        ids.instructor1,
        ids.venue1,
        at(0, 11, 30),
        at(0, 12, 30),
      );
      expect(next).not.toBe('');
      expect(next.id).not.toBe('');
    });

    it('ignores a cancelled session but not a completed one', async () => {
      await first();
      await schedule(
        ids.class1,
        ids.instructor2,
        ids.venue2,
        at(0, 10, 15),
        at(0, 11),
        'CANCELLED',
      );
      await expectExclusion(
        () =>
          schedule(ids.class1, ids.instructor2, ids.venue2, at(0, 10, 15), at(0, 11), 'COMPLETED'),
        'training_schedules_class_overlap_excl',
      );
    });

    it('accepts sessions that share no class, instructor or venue', async () => {
      await first();
      const other = await schedule(ids.class3, ids.instructor2, ids.venue2, at(0, 13), at(0, 14));
      expect(other).not.toBe('');
    });

    it('stores the business date apart from the UTC start', async () => {
      // 01:30 on January 5 in Vietnamese time is 18:30 on January 4 in UTC.
      const early = await schedule(
        ids.class1,
        ids.instructor1,
        ids.venue1,
        at(-1, 18, 30),
        at(-1, 20),
      );
      expect(early.sessionDate.toISOString()).toBe('2026-01-05T00:00:00.000Z');
      expect(early.startsAt.toISOString()).toBe('2026-01-04T18:30:00.000Z');
    });

    it('refuses a session without a business date', async () => {
      const caught = await rejectionOf(
        () =>
          prisma.$executeRaw`
          INSERT INTO training_schedules (id, class_id, instructor_id, venue_id, starts_at, ends_at)
          VALUES (gen_random_uuid(), ${ids.class1}::uuid, ${ids.instructor1}::uuid,
                  ${ids.venue1}::uuid, now(), now() + interval '1 hour')`,
      );
      // A raw statement has no Prisma error code of its own: P2010 carries the SQLSTATE.
      expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
      const known = caught as Prisma.PrismaClientKnownRequestError;
      expect(known.code).toBe('P2010');
      expect(known.meta).toMatchObject({ code: '23502' });
    });
  });

  describe('v20 keys and the payment boundary', () => {
    let role: { id: string };
    let module: { code: string };

    beforeAll(async () => {
      role = await prisma.role.create({
        data: { code: `BASELINE_${stamp}`.slice(0, 50), name: 'Baseline role' },
      });
      module = await prisma.appModule.create({
        data: { code: `baseline_${stamp}`, name: 'Baseline module' },
      });
    });

    afterAll(async () => {
      await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
      await prisma.appModule.deleteMany({ where: { code: module.code } });
      await prisma.role.deleteMany({ where: { id: role.id } });
    });

    it('holds one matrix cell per role, module and action', async () => {
      const cell = {
        roleId: role.id,
        moduleCode: module.code,
        action: PermissionAction.V,
      };
      await prisma.rolePermission.create({ data: cell });
      await expectUniqueViolation(() => prisma.rolePermission.create({ data: cell }));
    });

    it('gives a ward at most one responsible master', async () => {
      const person1 = await prisma.person.create({ data: { fullName: 'Master One' } });
      const person2 = await prisma.person.create({ data: { fullName: 'Master Two' } });
      const master1 = await prisma.master.create({
        data: { personId: person1.id, provinceId: ids.province },
      });
      const master2 = await prisma.master.create({
        data: { personId: person2.id, provinceId: ids.province },
      });
      await prisma.masterWard.create({ data: { masterId: master1.id, wardId: ids.ward } });
      try {
        await expectUniqueViolation(() =>
          prisma.masterWard.create({ data: { masterId: master2.id, wardId: ids.ward } }),
        );
      } finally {
        // master_wards goes with its master (ON DELETE CASCADE).
        await prisma.master.deleteMany({ where: { id: { in: [master1.id, master2.id] } } });
        await prisma.person.deleteMany({ where: { id: { in: [person1.id, person2.id] } } });
      }
    });

    it('assigns an instructor to a club once', async () => {
      const person = await prisma.person.create({ data: { fullName: 'Instructor profile' } });
      const instructor = await prisma.instructor.create({
        data: { personId: person.id, clubId: ids.club },
      });
      const assignment = { clubId: ids.club, instructorId: instructor.id };
      try {
        await prisma.clubInstructor.create({ data: assignment });
        await expectUniqueViolation(() => prisma.clubInstructor.create({ data: assignment }));
      } finally {
        await prisma.clubInstructor.deleteMany({ where: assignment });
        await prisma.instructor.delete({ where: { id: instructor.id } });
        await prisma.person.delete({ where: { id: person.id } });
      }
    });

    it('keeps an invoice that an exam candidate points at (payment boundary)', async () => {
      const rank = await prisma.beltRank.create({
        data: {
          code: `BASELINE_${stamp}`.slice(0, 30),
          name: 'Baseline rank',
          rankGroup: 'LAM',
          orderIndex: rankOrderIndex(0),
        },
      });
      try {
        const exam = await prisma.beltExam.create({
          data: {
            code: `EX${stamp}`.slice(0, 30),
            title: 'Baseline exam',
            examDate: january5,
            targetRankId: rank.id,
            feeAmount: 30_000,
            registrationDeadline: january5,
          },
        });
        const invoice = await prisma.invoice.create({
          data: {
            invoiceNo: `BL${stamp}`.slice(-20),
            studentId: ids.student1,
            type: 'EXAM_FEE',
            subtotal: 30_000,
            total: 30_000,
            dueDate: january5,
            createdBy: ids.instructor1,
          },
        });
        const candidate = await prisma.examCandidate.create({
          data: { examId: exam.id, studentId: ids.student1, invoiceId: invoice.id, fee: 30_000 },
        });
        try {
          // Which error Prisma raises for a delete that RESTRICT blocks depends on
          // the server. Up to PostgreSQL 17 it is SQLSTATE 23503, mapped to P2003.
          // PostgreSQL 18 gives RESTRICT its own code, 23001, which Prisma does not
          // map: an unknown-request error that names the constraint.
          const settings = await prisma.$queryRaw<Array<{ server_version_num: string }>>`
            SELECT current_setting('server_version_num') AS server_version_num`;
          // 180006: the first two digits are the major version.
          const serverMajor = Math.floor(Number(settings[0]?.server_version_num) / 10_000);
          expect(serverMajor).toBeGreaterThanOrEqual(1);
          const caught = await rejectionOf(() =>
            prisma.invoice.delete({ where: { id: invoice.id } }),
          );
          expect(caught).toBeDefined();
          if (serverMajor >= 18) {
            expect(caught).toBeInstanceOf(Prisma.PrismaClientUnknownRequestError);
            const message = (caught as Error).message;
            expect(message).toContain('23001');
            expect(message).toContain('exam_candidates_invoice_id_fkey');
          } else {
            expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
            expect((caught as Prisma.PrismaClientKnownRequestError).code).toBe('P2003');
          }
        } finally {
          await prisma.examCandidate.delete({ where: { id: candidate.id } });
          await prisma.invoice.delete({ where: { id: invoice.id } });
          await prisma.beltExam.delete({ where: { id: exam.id } });
        }
      } finally {
        await prisma.beltRank.delete({ where: { id: rank.id } });
      }
    });
  });

  describe('review columns of migration 20261213140000', () => {
    it('gives a promotion proposal its class and version 1', async () => {
      const rank = await prisma.beltRank.create({
        data: {
          code: `PROPOSAL_${stamp}`.slice(0, 30),
          name: 'Proposal rank',
          rankGroup: 'VANG',
          orderIndex: rankOrderIndex(1),
        },
      });
      const proposal = await prisma.promotionProposal.create({
        data: {
          studentId: ids.student1,
          classId: ids.class1,
          proposedRankId: rank.id,
          proposedByUserId: ids.instructor1,
        },
      });
      try {
        expect(proposal.classId).toBe(ids.class1);
        expect(proposal.version).toBe(1);
      } finally {
        await prisma.promotionProposal.delete({ where: { id: proposal.id } });
        await prisma.beltRank.delete({ where: { id: rank.id } });
      }
    });

    it('records who unlocked exam results and when', async () => {
      const rank = await prisma.beltRank.create({
        data: {
          code: `UNLOCK_${stamp}`.slice(0, 30),
          name: 'Unlock rank',
          rankGroup: 'DO',
          orderIndex: rankOrderIndex(2),
        },
      });
      try {
        const exam = await prisma.beltExam.create({
          data: {
            code: `UL${stamp}`.slice(0, 30),
            title: 'Unlock exam',
            examDate: january5,
            targetRankId: rank.id,
            feeAmount: 30_000,
            registrationDeadline: january5,
            resultsLocked: true,
            resultsUnlockedAt: at(0, 12),
            resultsUnlockedBy: ids.instructor1,
            resultsUnlockReason: 'Appeal',
          },
        });
        const stored = await prisma.beltExam.findUniqueOrThrow({
          where: { id: exam.id },
          select: { resultsUnlockedAt: true, resultsUnlockedBy: true, resultsUnlockReason: true },
        });
        expect(stored).toEqual({
          resultsUnlockedAt: at(0, 12),
          resultsUnlockedBy: ids.instructor1,
          resultsUnlockReason: 'Appeal',
        });
        await prisma.beltExam.delete({ where: { id: exam.id } });
      } finally {
        await prisma.beltRank.delete({ where: { id: rank.id } });
      }
    });
  });

  describe('shape left by the baseline and V20-05 migrations', () => {
    it('removed the MFA tables and the legacy v3 attendance tables', async () => {
      const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('totp_credentials', 'recovery_codes',
                             'legacy_attendance_sessions', 'legacy_attendance_records')`;
      const names = tables.map((row) => row.table_name).sort();
      expect(names).toEqual([]);
    });

    it('holds the six exclusion constraints', async () => {
      const constraints = await prisma.$queryRaw<Array<{ conname: string }>>`
        SELECT conname FROM pg_constraint WHERE contype = 'x'`;
      expect(constraints.map((row) => row.conname).sort()).toEqual([
        'attendance_unlock_requests_one_pending_excl',
        'enrollments_period_overlap_excl',
        'leave_requests_one_valid_schedule_excl',
        'training_schedules_class_overlap_excl',
        'training_schedules_instructor_overlap_excl',
        'training_schedules_venue_overlap_excl',
      ]);
    });
  });
});
