import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { StudentsService, generateInviteCode, generateStudentCode } from './students.service';
import { StudentOwnershipService } from './student-ownership.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';

const profile = {
  id: 'sp-1',
  userId: 'u-student',
  personId: 'per-1',
  studentCode: 'VS-ABCD2345',
  provinceId: 'prov-1',
  clubId: 'club-1',
  fullName: 'Nguyen Van B',
  dob: new Date('2000-06-15'),
  gender: 'MALE',
  phone: '0901112223',
  address: null,
  parentName: null,
  parentPhone: null,
  emergencyContactName: null,
  emergencyContactPhone: null,
  medicalNotes: null,
  currentBeltRankId: null,
  inviteCode: 'ABCD2345',
  joinedAt: new Date(),
  status: 'ACTIVE',
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  person: { email: 's@example.com' },
};

const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;
const masterCaller = {
  id: 'master-1',
  role: 'MASTER',
  sessionId: 's',
  jti: 'j',
} as AuthenticatedUser;
const studentCaller = {
  id: 'u-student',
  role: 'STUDENT',
  sessionId: 's',
  jti: 'j',
} as AuthenticatedUser;
const instructorCaller = {
  id: 'inst-1',
  role: 'INSTRUCTOR',
  sessionId: 's',
  jti: 'j',
} as AuthenticatedUser;

function makePrismaMock() {
  return {
    $queryRaw: jest.fn().mockResolvedValue([]),
    studentProfile: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
    },
    person: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
    user: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    session: { updateMany: jest.fn() },
    refreshToken: { updateMany: jest.fn() },
    beltRank: { findUnique: jest.fn() },
    class: { findUnique: jest.fn() },
    club: { findUnique: jest.fn() },
    attendanceSession: { findFirst: jest.fn() },
    parentStudentLink: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      deleteMany: jest.fn(),
    },
    enrollment: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: jest.fn(),
  };
}

function makeScopeMock() {
  return {
    resolve: jest.fn().mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' }),
    studentScopeWhere: jest.fn().mockResolvedValue({}),
    buildStudentWhere: jest.fn().mockReturnValue({}),
    assertCanAccessStudent: jest.fn().mockResolvedValue(undefined),
    assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
    assertCanAccessClub: jest.fn().mockResolvedValue(undefined),
  };
}

type PrismaMock = ReturnType<typeof makePrismaMock>;
type ScopeMock = ReturnType<typeof makeScopeMock>;

function makeService(prisma: PrismaMock, audit: AuditService, scope: ScopeMock) {
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg as Promise<unknown>[])
      : (arg as (tx: unknown) => unknown)(prisma),
  );
  const ownership = new StudentOwnershipService(
    prisma as unknown as PrismaService,
    scope as unknown as ScopeService,
  );
  return new StudentsService(
    prisma as unknown as PrismaService,
    ownership,
    audit,
    scope as unknown as ScopeService,
  );
}

const createAdultDto = {
  fullName: 'Nguyen Van B',
  dob: '2000-06-15',
  gender: 'MALE' as const,
  phone: '0901112223',
};

describe('StudentsService', () => {
  let prisma: PrismaMock;
  let scope: ScopeMock;
  let service: StudentsService;
  let auditRecord: jest.Mock;

  beforeEach(() => {
    prisma = makePrismaMock();
    scope = makeScopeMock();
    auditRecord = jest.fn();
    service = makeService(prisma, { record: auditRecord } as unknown as AuditService, scope);
  });

  it('generates unambiguous 8-char invite codes and VS- student codes', () => {
    for (let i = 0; i < 20; i += 1) {
      expect(generateInviteCode()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
      expect(generateStudentCode()).toMatch(/^VS-[A-HJ-NP-Z2-9]{8}$/);
    }
  });

  it('requires parentName and parentPhone when age < 18 and leaves them optional for adults', async () => {
    await expect(
      service.create(admin, {
        fullName: 'Minor A',
        dob: '2014-05-01',
        gender: 'FEMALE',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.studentProfile.findUnique.mockResolvedValue(null);
    prisma.person.create.mockResolvedValue({ id: 'per-minor' });
    prisma.studentProfile.create.mockResolvedValue({
      ...profile,
      id: 'sp-minor',
      userId: null,
      dob: new Date('2014-05-01'),
      parentName: 'Parent A',
      parentPhone: '0909876543',
      person: { email: null },
    });

    const createdMinor = await service.create(admin, {
      fullName: 'Minor A',
      dob: '2014-05-01',
      gender: 'FEMALE',
      parentName: 'Parent A',
      parentPhone: '+84909876543',
    });
    expect(createdMinor.parentPhone).toBe('0909876543');
    expect(createdMinor.studentCode).toMatch(/^VS-/);
  });

  it('creates a profile linked to an existing STUDENT account and optionally enrolls atomically', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-student',
      email: 's@example.com',
      role: 'STUDENT',
      deletedAt: null,
      personId: 'per-1',
      provinceId: 'prov-1',
      studentProfile: null,
    });
    prisma.beltRank.findUnique.mockResolvedValue({ id: 2 });
    prisma.class.findUnique.mockResolvedValue({
      id: 'class-1',
      clubId: 'club-1',
      status: 'ACTIVE',
      capacity: 10,
      club: { id: 'club-1', ward: { provinceId: 'prov-1' } },
    });
    prisma.attendanceSession.findFirst.mockResolvedValue(null);
    prisma.enrollment.findMany.mockResolvedValue([]);
    prisma.enrollment.create.mockResolvedValue({ id: 'enr-1' });
    prisma.studentProfile.findUnique.mockResolvedValue(null);
    prisma.studentProfile.create.mockResolvedValue({ ...profile, currentBeltRankId: 2 });

    const result = await service.create(admin, {
      ...createAdultDto,
      linkedUserEmail: 's@example.com',
      classId: 'class-1',
      rankId: 2,
      joinedOn: '2026-12-20',
    });
    expect(result.inviteCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(result.enrollment).toEqual({
      id: 'enr-1',
      classId: 'class-1',
      joinedOn: '2026-12-20',
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.studentProfile.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'u-student',
          personId: 'per-1',
          currentBeltRankId: 2,
        }),
      }),
    );
    expect(auditRecord).toHaveBeenCalledWith({
      event: 'student_profile_created',
      userId: admin.id,
      success: true,
      detail: 'student_profile:sp-1',
    });
  });

  it('rejects atomic creation when class is full or closed attendance session exists', async () => {
    prisma.class.findUnique.mockResolvedValue({
      id: 'class-1',
      clubId: 'club-1',
      status: 'ACTIVE',
      capacity: 1,
      club: { id: 'club-1', ward: { provinceId: 'prov-1' } },
    });
    prisma.attendanceSession.findFirst.mockResolvedValue(null);
    prisma.enrollment.findMany.mockResolvedValue([
      { enrolledAt: new Date('2026-12-01T00:00:00Z'), leftAt: null },
    ]);
    prisma.studentProfile.findUnique.mockResolvedValue(null);

    await expect(
      service.create(admin, { ...createAdultDto, classId: 'class-1', joinedOn: '2026-12-20' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.studentProfile.create).not.toHaveBeenCalled();
  });

  it('rejects unknown linked accounts, duplicates, and unknown belt ranks', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      service.create(admin, { ...createAdultDto, linkedUserEmail: 'ghost@example.com' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.user.findUnique.mockResolvedValue({
      id: 'u',
      email: 's@example.com',
      role: 'STUDENT',
      deletedAt: null,
      studentProfile: { id: 'existing' },
    });
    await expect(
      service.create(admin, { ...createAdultDto, linkedUserEmail: 's@example.com' }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.beltRank.findUnique.mockResolvedValue(null);
    await expect(service.create(admin, { ...createAdultDto, rankId: 99 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('requires clubId/classId for ward-scoped MASTER creation and forbids INSTRUCTOR creation', async () => {
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: ['w-1'] });
    await expect(service.create(masterCaller, createAdultDto)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    await expect(service.create(instructorCaller, createAdultDto)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('lists non-deleted profiles with pagination and hides contacts from instructors', async () => {
    prisma.studentProfile.findMany.mockResolvedValue([profile]);
    prisma.studentProfile.count.mockResolvedValue(1);
    const adminPage = await service.list(admin, { page: 1, limit: 20 });
    expect(adminPage).toMatchObject({ total: 1, page: 1, limit: 20 });
    expect(adminPage.items[0]).toMatchObject({ fullName: 'Nguyen Van B', phone: '0901112223' });

    const instPage = await service.list(instructorCaller, { page: 1, limit: 20, search: 'Nguyen' });
    expect(instPage.items[0]).toMatchObject({ fullName: 'Nguyen Van B' });
    expect(instPage.items[0]).not.toHaveProperty('phone');
  });

  it('updates an existing profile, enforces SELF restrictions, and re-checks <18 parent fields', async () => {
    prisma.studentProfile.findFirst.mockResolvedValue(profile);
    prisma.studentProfile.update.mockResolvedValue({ ...profile, phone: '0901999888' });
    await expect(service.update(admin, 'sp-1', { phone: '0901999888' })).resolves.toMatchObject({
      phone: '0901999888',
    });

    // Updating dob to make student < 18 without parentName/parentPhone fails 400.
    await expect(service.update(admin, 'sp-1', { dob: '2015-01-01' })).rejects.toBeInstanceOf(
      BadRequestException,
    );

    // SELF student cannot update identity/status fields via PATCH /students/:id.
    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: 'per-1',
      studentIds: ['sp-1'],
    });
    await expect(
      service.update(studentCaller, 'sp-1', { fullName: 'Hacker' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Missing/foreign student answers 404 via ScopeService.
    scope.assertCanAccessStudent.mockRejectedValueOnce(new NotFoundException('Not found'));
    await expect(service.update(admin, 'missing', { status: 'ACTIVE' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('soft-deletes once, suspends linked account + sessions, and audits the mutation', async () => {
    prisma.studentProfile.findFirst.mockResolvedValue({ id: 'sp-1', userId: 'u-student' });
    prisma.studentProfile.updateMany.mockResolvedValue({ count: 1 });
    prisma.user.update.mockResolvedValue({ id: 'u-student', isActive: false });
    prisma.session.updateMany.mockResolvedValue({ count: 1 });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

    await expect(service.softDelete(admin, 'sp-1')).resolves.toEqual({ deleted: true });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'u-student' },
        data: expect.objectContaining({ isActive: false }),
      }),
    );
    expect(prisma.session.updateMany).toHaveBeenCalled();
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'student_profile_deleted', success: true }),
    );

    prisma.studentProfile.findFirst.mockResolvedValue(null);
    await expect(service.softDelete(admin, 'missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rotates invite codes for existing profiles', async () => {
    prisma.studentProfile.findFirst.mockResolvedValue({ id: 'sp-1' });
    prisma.studentProfile.findUnique.mockResolvedValue(null);
    prisma.studentProfile.update.mockResolvedValue({ ...profile, inviteCode: 'NEWCODE9' });
    await expect(service.regenerateInviteCode(admin, 'sp-1')).resolves.toEqual({
      inviteCode: 'NEWCODE9',
    });
    prisma.studentProfile.findFirst.mockResolvedValue(null);
    await expect(service.regenerateInviteCode(admin, 'missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('myProfile and updateOwn enforce self profile rules', async () => {
    prisma.studentProfile.findFirst.mockResolvedValue(profile);
    await expect(service.myProfile(studentCaller)).resolves.toMatchObject({
      fullName: 'Nguyen Van B',
    });
    prisma.studentProfile.update.mockResolvedValue({ ...profile, phone: '0901999888' });
    await expect(service.updateOwn(studentCaller, { phone: '0901999888' })).resolves.toMatchObject({
      phone: '0901999888',
    });

    prisma.studentProfile.findFirst.mockResolvedValue(null);
    await expect(service.myProfile(studentCaller)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.updateOwn(studentCaller, { phone: '0901999888' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('redacts student contacts for ASSIGNED scope even on custom roles and closes enrollments on softDelete', async () => {
    const customAssigned = {
      id: 'u-custom',
      role: 'TEACHING_ASSISTANT',
      sessionId: 's',
      jti: 'j',
    } as AuthenticatedUser;
    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    prisma.studentProfile.findFirst.mockResolvedValueOnce(profile);
    const detail = await service.getById(customAssigned, 'sp-1');
    expect(detail.phone).toBeUndefined();
    expect(detail.medicalNotes).toBe(profile.medicalNotes);

    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      clubIds: [],
      classIds: [],
    });
    await expect(service.softDelete(customAssigned, 'sp-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    prisma.studentProfile.findFirst.mockResolvedValueOnce({ id: 'sp-1', userId: 'u-student' });
    prisma.studentProfile.updateMany.mockResolvedValueOnce({ count: 1 });
    await service.softDelete(admin, 'sp-1');
    expect(prisma.enrollment.updateMany).toHaveBeenCalledTimes(2);
  });

  it('lists and unlinks verified parent links within management scopes and enforces 403/404 boundaries (BUG-01)', async () => {
    const parentCaller = {
      id: 'parent-1',
      role: 'PARENT',
      sessionId: 's',
      jti: 'j',
    } as AuthenticatedUser;

    // INSTRUCTOR (ASSIGNED), STUDENT (SELF), PARENT (SELF) receive 403 before assertCanAccessStudent.
    for (const [caller, resolvedScope] of [
      [
        instructorCaller,
        { level: 'ASSIGNED', provinceId: 'prov-1', clubIds: ['club-1'], classIds: ['c-1'] },
      ],
      [
        studentCaller,
        { level: 'SELF', provinceId: 'prov-1', personId: 'per-1', studentIds: ['sp-1'] },
      ],
      [parentCaller, { level: 'SELF', provinceId: 'prov-1', personId: null, studentIds: ['sp-1'] }],
    ] as const) {
      scope.assertCanAccessStudent.mockClear();
      scope.resolve.mockResolvedValueOnce(resolvedScope);
      await expect(service.listParents(caller, 'sp-1')).rejects.toBeInstanceOf(ForbiddenException);
      scope.resolve.mockResolvedValueOnce(resolvedScope);
      await expect(service.unlinkParent(caller, 'sp-1', 'parent-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(scope.assertCanAccessStudent).not.toHaveBeenCalled();
    }

    // Cross-ward MASTER receives uniform 404.
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: ['w-2'] });
    scope.assertCanAccessStudent.mockRejectedValueOnce(new NotFoundException('Not found'));
    await expect(service.listParents(masterCaller, 'sp-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: ['w-2'] });
    scope.assertCanAccessStudent.mockRejectedValueOnce(new NotFoundException('Not found'));
    await expect(service.unlinkParent(masterCaller, 'sp-1', 'parent-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    // ADMIN lists linked parents cleanly.
    const linkRow = {
      id: 'link-1',
      studentId: 'sp-1',
      parentUserId: 'parent-1',
      relationship: 'PARENT',
      verified: true,
      verifiedByUserId: null,
      createdAt: new Date('2026-12-24T00:00:00.000Z'),
      parent: {
        id: 'parent-1',
        email: 'parent@example.com',
        isActive: true,
        deletedAt: null,
        person: { fullName: 'Parent One', phone: '0909876543' },
      },
    };
    prisma.parentStudentLink.findMany.mockResolvedValueOnce([linkRow]);
    const listed = await service.listParents(admin, 'sp-1');
    expect(listed).toEqual([
      {
        id: 'link-1',
        studentId: 'sp-1',
        parentUserId: 'parent-1',
        relationship: 'PARENT',
        verified: true,
        verifiedByUserId: null,
        createdAt: linkRow.createdAt,
        parent: {
          id: 'parent-1',
          email: 'parent@example.com',
          fullName: 'Parent One',
          phone: '0909876543',
          isActive: true,
        },
      },
    ]);

    // Missing link returns 404.
    prisma.parentStudentLink.findUnique.mockResolvedValueOnce(null);
    await expect(service.unlinkParent(admin, 'sp-1', 'parent-missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    // In-scope MASTER unlinks verified link and records sanitized parent_link_removed audit event.
    auditRecord.mockClear();
    scope.resolve.mockResolvedValueOnce({ level: 'WARD', provinceId: 'prov-1', wardIds: ['w-1'] });
    prisma.parentStudentLink.findUnique.mockResolvedValueOnce({
      id: 'link-1',
      studentId: 'sp-1',
      parentUserId: 'parent-1',
      verified: true,
      relationship: 'PARENT',
    });
    prisma.parentStudentLink.deleteMany.mockResolvedValueOnce({ count: 1 });
    await expect(
      service.unlinkParent(masterCaller, 'sp-1', 'parent-1', 'Custody updated'),
    ).resolves.toEqual({ unlinked: true, studentId: 'sp-1', parentUserId: 'parent-1' });
    expect(auditRecord).toHaveBeenCalledWith({
      userId: masterCaller.id,
      event: 'parent_link_removed',
      success: true,
      entityType: 'parent_student_link',
      entityId: 'link-1',
      beforeData: {
        id: 'link-1',
        studentId: 'sp-1',
        parentUserId: 'parent-1',
        verified: true,
      },
      reason: 'Custody updated',
      detail: 'student_profile:sp-1 parent:parent-1',
    });
  });
});
