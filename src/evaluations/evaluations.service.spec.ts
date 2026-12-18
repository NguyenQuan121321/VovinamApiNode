import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { Prisma } from '@prisma/client';
import { CreateEvaluationDto, UpdateEvaluationDto } from './dto/evaluations.dto';
import type { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ScopeService } from '../auth/scope/scope.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StudentOwnershipService } from '../students/student-ownership.service';
import {
  EvaluationsService,
  isEnrollmentCoveringMonth,
  normalizeEvaluationPeriod,
} from './evaluations.service';

function makePrismaMock() {
  const prisma = {
    class: { findUnique: jest.fn() },
    studentProfile: { findFirst: jest.fn() },
    enrollment: { findMany: jest.fn() },
    studentEvaluation: {
      count: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((ops: Promise<unknown>[]) => Promise.all(ops));
  return prisma;
}

describe('EvaluationsService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let audit: { record: jest.Mock };
  let ownership: { assertCanAccess: jest.Mock };
  let scope: { resolve: jest.Mock; assertCanAccessClass: jest.Mock };
  let service: EvaluationsService;

  const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's', jti: 'j' } as AuthenticatedUser;
  const instructor = {
    id: 'inst-1',
    role: 'INSTRUCTOR',
    sessionId: 's',
    jti: 'j',
  } as AuthenticatedUser;
  const student = { id: 'stu-1', role: 'STUDENT', sessionId: 's', jti: 'j' } as AuthenticatedUser;

  const sampleEval = {
    id: 'ev-1',
    studentId: 'sp-1',
    authorUserId: 'inst-1',
    classId: 'class-1',
    period: new Date('2026-09-01T00:00:00Z'),
    periodMonth: 9,
    periodYear: 2026,
    rating: new Prisma.Decimal('8.50'),
    comment: 'Strong kicks',
    status: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
    student: { id: 'sp-1', studentCode: 'VS-1', fullName: 'Nguyen Van A' },
    author: { id: 'inst-1', email: 'inst@example.com', person: { fullName: 'Coach A' } },
    class: {
      id: 'class-1',
      name: 'Class A',
      instructorId: 'inst-1',
      clubId: 'club-1',
      club: { wardId: 'ward-1', ward: { provinceId: 'prov-1' } },
    },
  };

  beforeEach(() => {
    prisma = makePrismaMock();
    audit = { record: jest.fn() };
    ownership = { assertCanAccess: jest.fn().mockResolvedValue(undefined) };
    scope = {
      resolve: jest.fn().mockResolvedValue({
        level: 'ASSIGNED',
        provinceId: 'prov-1',
        clubIds: ['club-1'],
        classIds: ['class-1'],
      }),
      assertCanAccessClass: jest.fn().mockResolvedValue(undefined),
    };
    service = new EvaluationsService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      ownership as unknown as StudentOwnershipService,
      scope as unknown as ScopeService,
    );
    prisma.studentProfile.findFirst.mockResolvedValue({ id: 'sp-1' });
  });

  it('normalizes YYYY-MM and YYYY-MM-DD periods to YYYY-MM-01 and checks month enrollment edges', () => {
    expect(normalizeEvaluationPeriod('2026-09').periodYmd).toBe('2026-09-01');
    expect(normalizeEvaluationPeriod('2026-09-18').periodYmd).toBe('2026-09-01');
    expect(() => normalizeEvaluationPeriod('1999-09-01')).toThrow(BadRequestException);

    // Half-open [joinedOn, leftOn): left on 2026-09-01 gives 0 days in Sept; left on 2026-09-02 gives 1 day
    expect(
      isEnrollmentCoveringMonth(
        {
          enrolledAt: new Date('2026-08-01T00:00:00Z'),
          leftAt: new Date('2026-09-01T00:00:00Z'),
          cancelledAt: null,
        },
        '2026-09-01',
        '2026-10-01',
      ),
    ).toBe(false);
    expect(
      isEnrollmentCoveringMonth(
        {
          enrolledAt: new Date('2026-09-01T00:00:00Z'),
          leftAt: new Date('2026-09-02T00:00:00Z'),
          cancelledAt: null,
        },
        '2026-09-01',
        '2026-10-01',
      ),
    ).toBe(true);
    expect(
      isEnrollmentCoveringMonth(
        {
          enrolledAt: new Date('2026-09-30T00:00:00Z'),
          leftAt: null,
          cancelledAt: null,
        },
        '2026-09-01',
        '2026-10-01',
      ),
    ).toBe(true);
  });

  it('enforces class ownership, enrollment overlap, and decimal rating on create', async () => {
    prisma.class.findUnique.mockResolvedValueOnce({ id: 'class-2', instructorId: 'other-inst' });
    await expect(
      service.create(instructor, {
        studentId: 'sp-1',
        classId: 'class-2',
        period: '2026-09-15',
        rating: 8.5,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // No enrollment in evaluation month -> 409
    prisma.class.findUnique.mockResolvedValueOnce({ id: 'class-1', instructorId: 'inst-1' });
    prisma.enrollment.findMany.mockResolvedValueOnce([]);
    await expect(
      service.create(instructor, {
        studentId: 'sp-1',
        classId: 'class-1',
        period: '2026-09-15',
        rating: 8.5,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Happy path normalizes period to 2026-09-01
    prisma.class.findUnique.mockResolvedValueOnce({ id: 'class-1', instructorId: 'inst-1' });
    prisma.enrollment.findMany.mockResolvedValueOnce([
      { enrolledAt: new Date('2026-09-15T00:00:00Z'), leftAt: null, cancelledAt: null },
    ]);
    prisma.studentEvaluation.create.mockResolvedValueOnce(sampleEval);

    const created = await service.create(instructor, {
      studentId: 'sp-1',
      classId: 'class-1',
      period: '2026-09-15',
      rating: 8.5,
      comment: 'Strong kicks',
    });
    expect(created).toMatchObject({
      id: 'ev-1',
      period: '2026-09-01',
      rating: 8.5,
      classId: 'class-1',
    });
    expect(prisma.studentEvaluation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          period: new Date('2026-09-01T00:00:00Z'),
          periodMonth: 9,
          periodYear: 2026,
        }),
      }),
    );

    // Duplicate (student, class, period) -> 409
    prisma.class.findUnique.mockResolvedValueOnce({ id: 'class-1', instructorId: 'inst-1' });
    prisma.enrollment.findMany.mockResolvedValueOnce([
      { enrolledAt: new Date('2026-09-15T00:00:00Z'), leftAt: null, cancelledAt: null },
    ]);
    prisma.studentEvaluation.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique', {
        code: 'P2002',
        clientVersion: '6.12.0',
      }),
    );
    await expect(
      service.create(instructor, {
        studentId: 'sp-1',
        classId: 'class-1',
        period: '2026-09',
        rating: 8,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('lists, retrieves by id, updates with enrollment re-check, and deletes within scope', async () => {
    prisma.studentEvaluation.count.mockResolvedValue(1);
    prisma.studentEvaluation.findMany.mockResolvedValue([sampleEval]);

    const list = await service.list(instructor, { page: 1, limit: 20, period: '2026-09' });
    expect(list.total).toBe(1);

    prisma.studentEvaluation.findUnique.mockResolvedValue(sampleEval);
    const detail = await service.getById(instructor, 'ev-1');
    expect(detail.id).toBe('ev-1');

    // Foreign instructor gets 404 on GET /:id
    prisma.studentEvaluation.findUnique.mockResolvedValueOnce({
      ...sampleEval,
      class: { ...sampleEval.class, instructorId: 'other-inst' },
    });
    await expect(service.getById(instructor, 'ev-1')).rejects.toBeInstanceOf(NotFoundException);

    // Empty PATCH -> 400
    await expect(service.update(instructor, 'ev-1', {})).rejects.toBeInstanceOf(
      BadRequestException,
    );

    // PATCH re-verifies enrollment for target period/class
    prisma.studentEvaluation.findUnique.mockResolvedValue(sampleEval);
    prisma.class.findUnique.mockResolvedValue({ id: 'class-1', instructorId: 'inst-1' });
    prisma.enrollment.findMany.mockResolvedValueOnce([]);
    await expect(
      service.update(instructor, 'ev-1', { period: '2026-10-01', rating: 9 }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.enrollment.findMany.mockResolvedValueOnce([
      { enrolledAt: new Date('2026-09-01T00:00:00Z'), leftAt: null, cancelledAt: null },
    ]);
    prisma.studentEvaluation.update.mockResolvedValueOnce({
      ...sampleEval,
      rating: new Prisma.Decimal('9.25'),
    });
    const updated = await service.update(instructor, 'ev-1', { rating: 9.25 });
    expect(updated.rating).toBe(9.25);

    // Deleted/missing student answers 404
    prisma.class.findUnique.mockResolvedValueOnce({ id: 'class-1', instructorId: 'inst-1' });
    prisma.studentProfile.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.create(instructor, {
        studentId: 'sp-missing',
        classId: 'class-1',
        period: '2026-09',
        rating: 8,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // Instructor can evaluate a student who was enrolled in their class for a past month and later left
    prisma.class.findUnique.mockResolvedValueOnce({ id: 'class-1', instructorId: 'inst-1' });
    prisma.enrollment.findMany.mockResolvedValueOnce([
      {
        enrolledAt: new Date('2026-09-01T00:00:00Z'),
        leftAt: new Date('2026-10-05T00:00:00Z'),
        cancelledAt: null,
      },
    ]);
    prisma.studentEvaluation.create.mockResolvedValueOnce(sampleEval);
    await expect(
      service.create(instructor, {
        studentId: 'sp-1',
        classId: 'class-1',
        period: '2026-09',
        rating: 8.5,
      }),
    ).resolves.toMatchObject({ id: 'ev-1', period: '2026-09-01' });
    expect(ownership.assertCanAccess).not.toHaveBeenCalled();

    // Admin delete succeeds; SELF forbidden
    scope.resolve.mockResolvedValue({ level: 'PROVINCE', provinceId: 'prov-1' });
    prisma.studentEvaluation.delete.mockResolvedValueOnce({ id: 'ev-1' });
    await expect(service.delete(admin, 'ev-1')).resolves.toEqual({ id: 'ev-1', deleted: true });

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: ['sp-1'],
    });
    await expect(
      service.create(student, {
        studentId: 'sp-1',
        classId: 'class-1',
        period: '2026-09',
        rating: 8,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // List filters across WARD/CLUB/PROVINCE/SELF
    for (const resolved of [
      { level: 'PROVINCE', provinceId: 'prov-1' },
      { level: 'WARD', provinceId: 'prov-1', wardIds: [] },
      { level: 'WARD', provinceId: 'prov-1', wardIds: ['ward-1'] },
      { level: 'CLUB', provinceId: 'prov-1', clubId: null },
      { level: 'CLUB', provinceId: 'prov-1', clubId: 'club-1' },
      { level: 'SELF', provinceId: 'prov-1', personId: null, studentIds: [] },
      { level: 'SELF', provinceId: 'prov-1', personId: null, studentIds: ['sp-1'] },
    ]) {
      scope.resolve.mockResolvedValueOnce(resolved);
      prisma.studentEvaluation.count.mockResolvedValueOnce(0);
      prisma.studentEvaluation.findMany.mockResolvedValueOnce([]);
      await service.list(admin, {
        page: 1,
        limit: 20,
        classId: 'class-1',
        period: '2026-09',
        search: 'kick',
      });
    }

    // getById for SELF (own vs foreign) and missing
    prisma.studentEvaluation.findUnique.mockResolvedValue(sampleEval);
    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: ['sp-other'],
    });
    await expect(service.getById(student, 'ev-1')).rejects.toBeInstanceOf(NotFoundException);

    scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: null,
      studentIds: ['sp-1'],
    });
    await expect(service.getById(student, 'ev-1')).resolves.toMatchObject({ id: 'ev-1' });

    prisma.studentEvaluation.findUnique.mockResolvedValueOnce(null);
    await expect(service.getById(admin, 'missing')).rejects.toBeInstanceOf(NotFoundException);

    // ASSIGNED caller cannot update another author's evaluation even for the same class; response omits authorEmail
    scope.resolve.mockResolvedValueOnce({
      level: 'ASSIGNED',
      provinceId: 'prov-1',
      personId: null,
      studentIds: [],
    });
    prisma.studentEvaluation.findUnique.mockResolvedValueOnce({
      ...sampleEval,
      authorUserId: 'other-author',
    });
    await expect(service.update(instructor, 'ev-1', { rating: 9 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(detail.authorEmail).toBeUndefined();
  });

  it('parses strict numeric rating inputs and rejects booleans, empty strings, and nulls', () => {
    expect(plainToInstance(CreateEvaluationDto, { rating: '8.5' }).rating).toBe(8.5);
    expect(plainToInstance(CreateEvaluationDto, { rating: 9 }).rating).toBe(9);
    expect(Number.isNaN(plainToInstance(CreateEvaluationDto, { rating: true }).rating)).toBe(true);
    expect(Number.isNaN(plainToInstance(CreateEvaluationDto, { rating: '' }).rating)).toBe(true);
    expect(Number.isNaN(plainToInstance(UpdateEvaluationDto, { rating: null }).rating)).toBe(true);
    expect(plainToInstance(UpdateEvaluationDto, {}).rating).toBeUndefined();
  });
});
