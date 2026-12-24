import { randomBytes, randomInt } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, StudentProfile } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../auth/audit/audit.service';
import { ScopeService } from '../auth/scope/scope.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { isUniqueConstraintError } from '../organization/organization.helpers';
import { suspendLinkedUserTx, validateOptionalPhone } from '../staff/staff-session.helper';
import {
  computeMaxOccupancyOverRange,
  isEnrollmentOverlapConstraintError,
} from '../classes/enrollment-interval';
import {
  calculateAgeYears,
  formatUtcDate,
  getVietnamTodayDateString,
  parseIsoDateToUtcMidnight,
} from '../classes/vietnam-time';
import { StudentOwnershipService } from './student-ownership.service';
import { serializeStudent } from './serialize-student';
import type {
  CreateStudentDto,
  ListStudentsQueryDto,
  UpdateOwnStudentDto,
  UpdateStudentDto,
} from './dto/students.dto';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const STUDENT_INCLUDE = {
  person: { select: { email: true } },
} satisfies Prisma.StudentProfileInclude;

/** 8-char invite code from an unambiguous alphabet (no O/0/I/1), ~40 bits (plan 7.1). */
export function generateInviteCode(): string {
  const bytes = randomBytes(8);
  let code = '';
  for (const byte of bytes) {
    code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return code;
}

/** Server-generated read-only student business code (`VS-XXXXXXXX`). */
export function generateStudentCode(): string {
  let suffix = '';
  for (let i = 0; i < 8; i += 1) {
    suffix += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)] as string;
  }
  return `VS-${suffix}`;
}

@Injectable()
export class StudentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ownership: StudentOwnershipService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  /**
   * Role-scoped student directory: ADMIN sees province, MASTER sees assigned
   * wards, INSTRUCTOR sees own-class students (contacts hidden; search limited
   * to name/code), STUDENT/PARENT see self/verified-linked profiles.
   */
  async list(
    caller: AuthenticatedUser,
    query: ListStudentsQueryDto,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const callerScope = await this.scope.resolve(caller);
    const scopeWhere = this.scope.buildStudentWhere
      ? this.scope.buildStudentWhere(caller.id, callerScope)
      : await this.scope.studentScopeWhere(caller);
    const filters: Prisma.StudentProfileWhereInput[] = [{ deletedAt: null }, scopeWhere];

    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.rankId !== undefined) {
      filters.push({ currentBeltRankId: query.rankId });
    }
    if (query.clubId !== undefined) {
      filters.push({
        OR: [
          { clubId: query.clubId },
          {
            enrollments: {
              some: { leftAt: null, cancelledAt: null, class: { clubId: query.clubId } },
            },
          },
        ],
      });
    }
    if (query.wardId !== undefined) {
      filters.push({
        OR: [
          { club: { wardId: query.wardId } },
          {
            enrollments: {
              some: { leftAt: null, cancelledAt: null, class: { club: { wardId: query.wardId } } },
            },
          },
        ],
      });
    }
    if (query.classId !== undefined) {
      if (caller.role === 'INSTRUCTOR') {
        filters.push({
          enrollments: {
            some: {
              classId: query.classId,
              leftAt: null,
              cancelledAt: null,
              class: { instructorId: caller.id },
            },
          },
        });
      } else {
        filters.push({
          enrollments: { some: { classId: query.classId, leftAt: null, cancelledAt: null } },
        });
      }
    }
    if (query.search !== undefined && query.search.trim() !== '') {
      const term = query.search.trim();
      filters.push({
        OR: [
          { fullName: { contains: term, mode: 'insensitive' } },
          { studentCode: { contains: term, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.StudentProfileWhereInput = { AND: filters };
    const [profiles, total] = await this.prisma.$transaction([
      this.prisma.studentProfile.findMany({
        where,
        include: STUDENT_INCLUDE,
        orderBy: { fullName: 'asc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.studentProfile.count({ where }),
    ]);
    return {
      items: profiles.map((p) => serializeStudent(p, caller.role, callerScope.level)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /**
   * Creates a student profile with server-generated `studentCode`, enforces
   * `< 18` parentName/parentPhone validation, links Person/User when requested,
   * and optionally enrolls into `classId` atomically in one transaction.
   */
  async create(caller: AuthenticatedUser, dto: CreateStudentDto): Promise<Record<string, unknown>> {
    const callerScope = await this.scope.resolve(caller);
    if (
      callerScope.level !== 'PROVINCE' &&
      callerScope.level !== 'WARD' &&
      callerScope.level !== 'CLUB'
    ) {
      throw new ForbiddenException('Forbidden');
    }

    const dobDate = parseIsoDateToUtcMidnight(dto.dob.slice(0, 10));
    const age = calculateAgeYears(dobDate);
    const normalizedPhone = validateOptionalPhone(dto.phone);
    const normalizedParentPhone = validateOptionalPhone(dto.parentPhone);
    const normalizedEmergencyPhone = validateOptionalPhone(dto.emergencyContactPhone);
    const parentName = dto.parentName?.trim();

    this.assertMinorParentFields(age, parentName, normalizedParentPhone);

    const effectiveRankId = this.resolveCreateRankId(dto);
    if (effectiveRankId !== undefined) {
      await this.assertBeltRankExists(effectiveRankId);
    }

    const normalizedEmail = dto.email?.toLowerCase();
    const { clubId, provinceId } = await this.resolveStudentUnitsForCreate(
      caller,
      callerScope,
      dto.clubId,
      dto.classId,
    );

    const linkedUser = await this.resolveLinkedUserForCreate(
      dto.linkedUserEmail,
      normalizedEmail,
      provinceId,
    );
    const effectiveProvinceId = provinceId ?? linkedUser?.provinceId ?? null;

    if (dto.classId !== undefined && (dto.status ?? 'ACTIVE') !== 'ACTIVE') {
      throw new ConflictException('Student profile must be ACTIVE to enroll in an initial class');
    }

    const joinedOnYmd = dto.joinedOn ?? getVietnamTodayDateString();
    const joinedOnDate = parseIsoDateToUtcMidnight(joinedOnYmd);

    const created = await this.createStudentWithRetries({
      caller,
      dto,
      dobDate,
      normalizedEmail,
      normalizedPhone: normalizedPhone ?? null,
      normalizedParentPhone: normalizedParentPhone ?? null,
      normalizedEmergencyPhone: normalizedEmergencyPhone ?? null,
      parentName: parentName ?? null,
      effectiveRankId,
      clubId,
      provinceId: effectiveProvinceId,
      linkedUser,
      joinedOnYmd,
      joinedOnDate,
    });

    this.audit.record({
      event: 'student_profile_created',
      userId: caller.id,
      success: true,
      detail: `student_profile:${created.profile.id}`,
    });

    return {
      ...serializeStudent(created.profile, 'ADMIN'),
      // The invite code is handed to the parent through Zalo/in person (plan 7.1).
      inviteCode: created.profile.inviteCode,
      ...(created.enrollmentId === null
        ? {}
        : {
            enrollment: {
              id: created.enrollmentId,
              classId: dto.classId,
              joinedOn: joinedOnYmd,
            },
          }),
    };
  }

  /** Any permitted role per ownership/scope guard; response fields depend on caller role. */
  async getById(caller: AuthenticatedUser, studentId: string): Promise<Record<string, unknown>> {
    await this.ownership.assertCanAccess(caller, studentId);
    const callerScope = await this.scope.resolve(caller);
    const profile = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, deletedAt: null },
      include: STUDENT_INCLUDE,
    });
    if (profile === null) {
      throw new NotFoundException('Not found');
    }
    return serializeStudent(profile, caller.role, callerScope.level);
  }

  /** STUDENT: own profile (plan 8, GET /students/me). */
  async myProfile(caller: AuthenticatedUser): Promise<Record<string, unknown>> {
    const profile = await this.prisma.studentProfile.findFirst({
      where: { userId: caller.id, deletedAt: null },
      include: STUDENT_INCLUDE,
    });
    if (profile === null) {
      throw new NotFoundException('Not found');
    }
    return serializeStudent(profile, 'STUDENT');
  }

  /**
   * STUDENT self-service edit (matrix row 4, E*): contact fields only. Identity
   * fields (name, dob, gender), belt and status stay admin-managed.
   */
  async updateOwn(
    caller: AuthenticatedUser,
    dto: UpdateOwnStudentDto,
  ): Promise<Record<string, unknown>> {
    const profile = await this.prisma.studentProfile.findFirst({
      where: { userId: caller.id, deletedAt: null },
      include: STUDENT_INCLUDE,
    });
    if (profile === null) {
      throw new NotFoundException('Not found');
    }

    const normalizedPhone = validateOptionalPhone(dto.phone);
    const normalizedParentPhone = validateOptionalPhone(dto.parentPhone);
    const normalizedEmergencyPhone = validateOptionalPhone(dto.emergencyContactPhone);

    const mergedParentName = dto.parentName !== undefined ? dto.parentName : profile.parentName;
    const mergedParentPhone =
      normalizedParentPhone !== undefined ? normalizedParentPhone : profile.parentPhone;
    const age = calculateAgeYears(profile.dob);
    this.assertMinorParentFields(age, mergedParentName ?? undefined, mergedParentPhone);

    const updated = await this.prisma.$transaction(async (tx) => {
      if (
        profile.personId !== null &&
        (normalizedPhone !== undefined || dto.address !== undefined)
      ) {
        await tx.person.update({
          where: { id: profile.personId },
          data: {
            ...(normalizedPhone === undefined ? {} : { phone: normalizedPhone }),
            ...(dto.address === undefined ? {} : { address: dto.address }),
          },
        });
      }
      return tx.studentProfile.update({
        where: { id: profile.id },
        data: {
          ...(normalizedPhone === undefined ? {} : { phone: normalizedPhone }),
          ...(dto.address === undefined ? {} : { address: dto.address }),
          ...(dto.parentName === undefined ? {} : { parentName: dto.parentName }),
          ...(normalizedParentPhone === undefined ? {} : { parentPhone: normalizedParentPhone }),
          ...(dto.emergencyContactName === undefined
            ? {}
            : { emergencyContactName: dto.emergencyContactName }),
          ...(normalizedEmergencyPhone === undefined
            ? {}
            : { emergencyContactPhone: normalizedEmergencyPhone }),
          ...(dto.medicalNotes === undefined ? {} : { medicalNotes: dto.medicalNotes }),
        },
        include: STUDENT_INCLUDE,
      });
    });

    this.audit.record({
      userId: caller.id,
      event: 'student_profile_self_updated',
      success: true,
      detail: `student_profile:${profile.id}`,
    });
    return serializeStudent(updated, 'STUDENT');
  }

  /**
   * Updates a student profile within caller scope.
   * Preserves `studentCode`, `personId`, and `currentBeltRankId` (excluded from DTO).
   */
  async update(
    caller: AuthenticatedUser,
    studentId: string,
    dto: UpdateStudentDto,
  ): Promise<Record<string, unknown>> {
    await this.scope.assertCanAccessStudent(caller, studentId);
    const callerScope = await this.scope.resolve(caller);

    const existing = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, deletedAt: null },
      include: STUDENT_INCLUDE,
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }

    if (callerScope.level === 'SELF') {
      if (existing.userId !== caller.id || caller.role !== 'STUDENT') {
        throw new ForbiddenException('Forbidden');
      }
      if (
        dto.fullName !== undefined ||
        dto.dob !== undefined ||
        dto.gender !== undefined ||
        dto.status !== undefined ||
        dto.email !== undefined ||
        dto.clubId !== undefined
      ) {
        throw new ForbiddenException('Forbidden');
      }
    } else if (
      callerScope.level !== 'PROVINCE' &&
      callerScope.level !== 'WARD' &&
      callerScope.level !== 'CLUB'
    ) {
      throw new ForbiddenException('Forbidden');
    }

    const dobDate =
      dto.dob === undefined ? existing.dob : parseIsoDateToUtcMidnight(dto.dob.slice(0, 10));
    const age = calculateAgeYears(dobDate);
    const normalizedPhone = validateOptionalPhone(dto.phone);
    const normalizedParentPhone = validateOptionalPhone(dto.parentPhone);
    const normalizedEmergencyPhone = validateOptionalPhone(dto.emergencyContactPhone);

    const mergedParentName = dto.parentName !== undefined ? dto.parentName : existing.parentName;
    const mergedParentPhone =
      normalizedParentPhone !== undefined ? normalizedParentPhone : existing.parentPhone;
    this.assertMinorParentFields(age, mergedParentName ?? undefined, mergedParentPhone);

    let nextClubId: string | undefined;
    let nextProvinceId: string | undefined;
    if (dto.clubId !== undefined) {
      await this.scope.assertCanAccessClub(caller, dto.clubId);
      const club = await this.prisma.club.findUnique({
        where: { id: dto.clubId },
        select: { id: true, ward: { select: { provinceId: true } } },
      });
      if (club === null) {
        throw new NotFoundException('Not found');
      }
      if (existing.provinceId !== null && club.ward.provinceId !== existing.provinceId) {
        throw new BadRequestException('Cannot assign student to a club in another province');
      }
      nextClubId = club.id;
      nextProvinceId = club.ward.provinceId;
    }

    const normalizedEmail =
      dto.email === undefined ? undefined : dto.email === null ? null : dto.email.toLowerCase();
    if (normalizedEmail === null && existing.userId !== null) {
      throw new BadRequestException('Cannot clear email on a student linked to a login account');
    }

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        if (
          existing.personId !== null &&
          (dto.fullName !== undefined ||
            normalizedEmail !== undefined ||
            normalizedPhone !== undefined ||
            dto.address !== undefined)
        ) {
          await tx.person.update({
            where: { id: existing.personId },
            data: {
              ...(dto.fullName === undefined ? {} : { fullName: dto.fullName }),
              ...(normalizedEmail === undefined ? {} : { email: normalizedEmail }),
              ...(normalizedPhone === undefined ? {} : { phone: normalizedPhone }),
              ...(dto.address === undefined ? {} : { address: dto.address }),
            },
          });
        }
        if (typeof normalizedEmail === 'string' && existing.userId !== null) {
          await tx.user.update({
            where: { id: existing.userId },
            data: { email: normalizedEmail },
          });
        }
        return tx.studentProfile.update({
          where: { id: studentId },
          data: {
            ...(dto.fullName === undefined ? {} : { fullName: dto.fullName }),
            ...(dto.dob === undefined ? {} : { dob: dobDate }),
            ...(dto.gender === undefined ? {} : { gender: dto.gender }),
            ...(normalizedPhone === undefined ? {} : { phone: normalizedPhone }),
            ...(dto.address === undefined ? {} : { address: dto.address }),
            ...(dto.parentName === undefined ? {} : { parentName: dto.parentName }),
            ...(normalizedParentPhone === undefined ? {} : { parentPhone: normalizedParentPhone }),
            ...(dto.emergencyContactName === undefined
              ? {}
              : { emergencyContactName: dto.emergencyContactName }),
            ...(normalizedEmergencyPhone === undefined
              ? {}
              : { emergencyContactPhone: normalizedEmergencyPhone }),
            ...(dto.medicalNotes === undefined ? {} : { medicalNotes: dto.medicalNotes }),
            ...(nextClubId === undefined ? {} : { clubId: nextClubId }),
            ...(nextProvinceId === undefined ? {} : { provinceId: nextProvinceId }),
            ...(dto.status === undefined ? {} : { status: dto.status }),
          },
          include: STUDENT_INCLUDE,
        });
      });

      this.audit.record({
        event: 'student_profile_updated',
        userId: caller.id,
        success: true,
        detail: `student_profile:${studentId}`,
      });
      return serializeStudent(updated, caller.role, callerScope.level);
    } catch (error) {
      this.rethrowPrismaConflict(error);
    }
  }

  /** Soft delete only (plan 7.2) — invoices stay, linked user suspended & sessions revoked. */
  async softDelete(caller: AuthenticatedUser, studentId: string): Promise<{ deleted: boolean }> {
    const callerScope = await this.scope.resolve(caller);
    if (
      callerScope.level !== 'PROVINCE' &&
      callerScope.level !== 'WARD' &&
      callerScope.level !== 'CLUB'
    ) {
      throw new ForbiddenException('Forbidden');
    }
    await this.scope.assertCanAccessStudent(caller, studentId);
    const todayUtc = parseIsoDateToUtcMidnight(getVietnamTodayDateString());
    const deleted = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.studentProfile.findFirst({
        where: { id: studentId, deletedAt: null },
        select: { id: true, userId: true },
      });
      if (existing === null) {
        return false;
      }
      const updated = await tx.studentProfile.updateMany({
        where: { id: studentId, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      if (updated.count === 0) {
        return false;
      }
      const enrollRepo = tx.enrollment as unknown as {
        updateMany?: (args: Prisma.EnrollmentUpdateManyArgs) => Promise<unknown>;
      };
      if (typeof enrollRepo?.updateMany === 'function') {
        await enrollRepo.updateMany({
          where: {
            studentId,
            leftAt: null,
            cancelledAt: null,
            enrolledAt: { lt: todayUtc },
          },
          data: { leftAt: todayUtc },
        });
        await enrollRepo.updateMany({
          where: {
            studentId,
            leftAt: null,
            cancelledAt: null,
            enrolledAt: { gte: todayUtc },
          },
          data: {
            cancelledAt: new Date(),
            cancelledBy: caller.id,
            cancellationReason: 'Student profile deleted',
          },
        });
      }
      if (existing.userId !== null) {
        await suspendLinkedUserTx(tx, existing.userId);
      }
      return true;
    });
    if (!deleted) {
      throw new NotFoundException('Not found');
    }
    this.audit.record({
      event: 'student_profile_deleted',
      userId: caller.id,
      success: true,
      detail: `student_profile:${studentId}`,
    });
    return { deleted: true };
  }

  /** Replaces the single-use invite code; the old code stops working immediately (plan 8). */
  async regenerateInviteCode(
    caller: AuthenticatedUser,
    studentId: string,
  ): Promise<Record<string, unknown>> {
    await this.scope.assertCanAccessStudent(caller, studentId);
    const existing = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, deletedAt: null },
      select: { id: true },
    });
    if (existing === null) {
      throw new NotFoundException('Not found');
    }
    const updated = await this.prisma.studentProfile.update({
      where: { id: studentId },
      data: { inviteCode: await this.uniqueInviteCode() },
    });
    this.audit.record({
      event: 'student_invite_regenerated',
      userId: caller.id,
      success: true,
      detail: `student_profile:${studentId}`,
    });
    return { inviteCode: updated.inviteCode };
  }

  /** Lists parent/guardian links for a student (management scopes only). */
  async listParents(
    caller: AuthenticatedUser,
    studentId: string,
  ): Promise<Array<Record<string, unknown>>> {
    const callerScope = await this.scope.resolve(caller);
    // Explicitly restrict management routes away from ASSIGNED/SELF callers even
    // though the RBAC matrix grants them students:V for roster/self reads.
    if (
      callerScope.level !== 'PROVINCE' &&
      callerScope.level !== 'WARD' &&
      callerScope.level !== 'CLUB'
    ) {
      throw new ForbiddenException('Forbidden');
    }
    await this.scope.assertCanAccessStudent(caller, studentId);
    const links = await this.prisma.parentStudentLink.findMany({
      where: { studentId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        studentId: true,
        parentUserId: true,
        relationship: true,
        verified: true,
        verifiedByUserId: true,
        createdAt: true,
        parent: {
          select: {
            id: true,
            email: true,
            isActive: true,
            deletedAt: true,
            person: { select: { fullName: true, phone: true } },
          },
        },
      },
    });
    return links.map((link) => ({
      id: link.id,
      studentId: link.studentId,
      parentUserId: link.parentUserId,
      relationship: link.relationship,
      verified: link.verified,
      verifiedByUserId: link.verifiedByUserId,
      createdAt: link.createdAt,
      parent: {
        id: link.parent.id,
        email: link.parent.email,
        fullName: link.parent.person?.fullName ?? null,
        phone: link.parent.person?.phone ?? null,
        isActive: link.parent.isActive && link.parent.deletedAt === null,
      },
    }));
  }

  /** Unlinks a parent/guardian (including verified links) within caller scope. */
  async unlinkParent(
    caller: AuthenticatedUser,
    studentId: string,
    parentUserId: string,
    reason?: string,
  ): Promise<{ unlinked: boolean; studentId: string; parentUserId: string }> {
    const callerScope = await this.scope.resolve(caller);
    // Explicitly restrict management routes away from ASSIGNED/SELF callers even
    // though the RBAC matrix grants STUDENT/PARENT students:E for self-service edits.
    if (
      callerScope.level !== 'PROVINCE' &&
      callerScope.level !== 'WARD' &&
      callerScope.level !== 'CLUB'
    ) {
      throw new ForbiddenException('Forbidden');
    }
    await this.scope.assertCanAccessStudent(caller, studentId);
    const deletedLink = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.parentStudentLink.findUnique({
        where: { parentUserId_studentId: { parentUserId, studentId } },
        select: {
          id: true,
          studentId: true,
          parentUserId: true,
          verified: true,
          relationship: true,
        },
      });
      if (existing === null) {
        return null;
      }
      const deleted = await tx.parentStudentLink.deleteMany({
        where: { id: existing.id },
      });
      if (deleted.count === 0) {
        return null;
      }
      return existing;
    });
    if (deletedLink === null) {
      throw new NotFoundException('Not found');
    }
    this.audit.record({
      userId: caller.id,
      event: 'parent_link_removed',
      success: true,
      entityType: 'parent_student_link',
      entityId: deletedLink.id,
      beforeData: {
        id: deletedLink.id,
        studentId,
        parentUserId,
        verified: deletedLink.verified,
      },
      reason,
      detail: `student_profile:${studentId} parent:${parentUserId}`,
    });
    return { unlinked: true, studentId, parentUserId };
  }

  /** Exposed for the parent module and tests. */
  async findProfileForParent(parentUserId: string): Promise<StudentProfile[]> {
    const links = await this.prisma.parentStudentLink.findMany({
      where: { parentUserId, verified: true },
      include: { student: true },
    });
    return links.map((l) => l.student).filter((s) => s.deletedAt === null);
  }

  private assertMinorParentFields(
    age: number,
    parentName: string | undefined,
    parentPhone: string | null | undefined,
  ): void {
    if (age < 18) {
      if (
        parentName === undefined ||
        parentName.trim().length < 2 ||
        parentPhone === undefined ||
        parentPhone === null ||
        parentPhone.trim() === ''
      ) {
        throw new BadRequestException(
          'parentName and parentPhone are required for students under 18',
        );
      }
    }
  }

  private resolveCreateRankId(dto: CreateStudentDto): number | undefined {
    if (
      dto.rankId !== undefined &&
      dto.currentBeltRankId !== undefined &&
      dto.rankId !== dto.currentBeltRankId
    ) {
      throw new BadRequestException(
        'rankId and currentBeltRankId must match when both are provided',
      );
    }
    return dto.rankId ?? dto.currentBeltRankId;
  }

  private async resolveStudentUnitsForCreate(
    caller: AuthenticatedUser,
    callerScope: Awaited<ReturnType<ScopeService['resolve']>>,
    clubId?: string,
    classId?: string,
  ): Promise<{ clubId: string | null; provinceId: string | null }> {
    if (classId !== undefined) {
      await this.scope.assertCanAccessClass(caller, classId);
      const cls = await this.prisma.class.findUnique({
        where: { id: classId },
        select: {
          id: true,
          clubId: true,
          club: { select: { id: true, ward: { select: { provinceId: true } } } },
        },
      });
      if (cls === null) {
        throw new NotFoundException('Not found');
      }
      if (clubId !== undefined && cls.clubId !== clubId) {
        throw new BadRequestException('clubId does not match the specified class');
      }
      return {
        clubId: cls.clubId ?? clubId ?? null,
        provinceId: cls.club?.ward.provinceId ?? callerScope.provinceId,
      };
    }

    if (clubId !== undefined) {
      await this.scope.assertCanAccessClub(caller, clubId);
      const club = await this.prisma.club.findUnique({
        where: { id: clubId },
        select: { id: true, ward: { select: { provinceId: true } } },
      });
      if (club === null) {
        throw new NotFoundException('Not found');
      }
      return { clubId: club.id, provinceId: club.ward.provinceId };
    }

    if (callerScope.level === 'WARD') {
      throw new BadRequestException('clubId or classId is required when creating a student');
    }
    if (callerScope.level === 'CLUB') {
      if (callerScope.clubId === null) {
        throw new ForbiddenException('Forbidden');
      }
      return { clubId: callerScope.clubId, provinceId: callerScope.provinceId };
    }
    return { clubId: null, provinceId: callerScope.provinceId };
  }

  private async resolveLinkedUserForCreate(
    linkedUserEmail: string | undefined,
    email: string | undefined,
    provinceId: string | null,
  ): Promise<{
    id: string;
    email: string;
    personId: string | null;
    provinceId: string | null;
  } | null> {
    if (linkedUserEmail === undefined) {
      return null;
    }
    const normalizedLinked = linkedUserEmail.toLowerCase();
    if (email !== undefined && email !== normalizedLinked) {
      throw new BadRequestException('email must match linkedUserEmail');
    }
    const user = await this.prisma.user.findUnique({
      where: { email: normalizedLinked },
      select: {
        id: true,
        email: true,
        role: true,
        deletedAt: true,
        personId: true,
        provinceId: true,
        roleRef: { select: { code: true } },
        studentProfile: { select: { id: true } },
      },
    });
    if (
      user === null ||
      user.deletedAt !== null ||
      (user.role !== 'STUDENT' && user.roleRef?.code !== 'STUDENT')
    ) {
      throw new NotFoundException('Not found');
    }
    if (user.studentProfile !== null) {
      throw new ConflictException('Student profile already exists for this account');
    }
    if (provinceId !== null && user.provinceId !== null && user.provinceId !== provinceId) {
      throw new NotFoundException('Not found');
    }
    return {
      id: user.id,
      email: user.email.toLowerCase(),
      personId: user.personId,
      provinceId: user.provinceId,
    };
  }

  private async createStudentWithRetries(params: {
    caller: AuthenticatedUser;
    dto: CreateStudentDto;
    dobDate: Date;
    normalizedEmail: string | undefined;
    normalizedPhone: string | null;
    normalizedParentPhone: string | null;
    normalizedEmergencyPhone: string | null;
    parentName: string | null;
    effectiveRankId: number | undefined;
    clubId: string | null;
    provinceId: string | null;
    linkedUser: {
      id: string;
      email: string;
      personId: string | null;
      provinceId: string | null;
    } | null;
    joinedOnYmd: string;
    joinedOnDate: Date;
  }): Promise<{
    profile: Prisma.StudentProfileGetPayload<{ include: typeof STUDENT_INCLUDE }>;
    enrollmentId: string | null;
  }> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const studentCode = generateStudentCode();
      const inviteCode = await this.uniqueInviteCode();
      try {
        return await this.prisma.$transaction(async (tx) => {
          let enrollmentId: string | null = null;
          if (params.dto.classId !== undefined) {
            await tx.$queryRaw`SELECT id FROM "classes" WHERE id = ${params.dto.classId}::uuid FOR UPDATE`;
            const cls = await tx.class.findUnique({
              where: { id: params.dto.classId },
              select: { id: true, status: true, capacity: true },
            });
            if (cls === null) {
              throw new NotFoundException('Not found');
            }
            if (cls.status !== 'ACTIVE') {
              throw new ConflictException('Class is not active');
            }
            const closedSession = await tx.attendanceSession.findFirst({
              where: {
                classId: params.dto.classId,
                status: 'CLOSED',
                schedule: { sessionDate: { gte: params.joinedOnDate } },
              },
              select: { scheduleId: true },
            });
            if (closedSession !== null) {
              throw new ConflictException(
                'Cannot enroll into dates that already have closed attendance sessions',
              );
            }
            const activeRows = await tx.enrollment.findMany({
              where: {
                classId: params.dto.classId,
                cancelledAt: null,
                OR: [{ leftAt: null }, { leftAt: { gt: params.joinedOnDate } }],
              },
              select: { enrolledAt: true, leftAt: true },
            });
            const peak = computeMaxOccupancyOverRange(
              activeRows.map((row) => ({
                joinedOn: formatUtcDate(row.enrolledAt),
                leftOn: row.leftAt === null ? null : formatUtcDate(row.leftAt),
              })),
              params.joinedOnYmd,
              null,
            );
            if (peak >= cls.capacity) {
              throw new ConflictException('Class is full');
            }
          }

          let personId: string;
          if (params.linkedUser !== null) {
            if (params.linkedUser.personId !== null) {
              personId = params.linkedUser.personId;
              await tx.person.update({
                where: { id: personId },
                data: {
                  fullName: params.dto.fullName,
                  ...(params.normalizedPhone !== null ? { phone: params.normalizedPhone } : {}),
                  ...(params.dto.address !== undefined ? { address: params.dto.address } : {}),
                },
              });
            } else {
              const emailOwner = await tx.person.findUnique({
                where: { email: params.linkedUser.email },
                select: { id: true },
              });
              const createdPerson = await tx.person.create({
                data: {
                  fullName: params.dto.fullName,
                  email: emailOwner === null ? params.linkedUser.email : null,
                  phone: params.normalizedPhone,
                  address: params.dto.address ?? null,
                },
                select: { id: true },
              });
              personId = createdPerson.id;
              await tx.user.update({
                where: { id: params.linkedUser.id },
                data: { personId },
              });
            }
          } else {
            if (params.normalizedEmail !== undefined) {
              const emailOwner = await tx.person.findUnique({
                where: { email: params.normalizedEmail },
                select: { id: true },
              });
              if (emailOwner !== null) {
                throw new ConflictException('Email already exists');
              }
            }
            const createdPerson = await tx.person.create({
              data: {
                fullName: params.dto.fullName,
                email: params.normalizedEmail ?? null,
                phone: params.normalizedPhone,
                address: params.dto.address ?? null,
              },
              select: { id: true },
            });
            personId = createdPerson.id;
          }

          const profile = await tx.studentProfile.create({
            data: {
              userId: params.linkedUser?.id,
              personId,
              studentCode,
              provinceId: params.provinceId,
              clubId: params.clubId,
              fullName: params.dto.fullName,
              dob: params.dobDate,
              gender: params.dto.gender,
              phone: params.normalizedPhone,
              address: params.dto.address ?? null,
              parentName: params.parentName,
              parentPhone: params.normalizedParentPhone,
              emergencyContactName: params.dto.emergencyContactName ?? null,
              emergencyContactPhone: params.normalizedEmergencyPhone,
              medicalNotes: params.dto.medicalNotes ?? null,
              currentBeltRankId: params.effectiveRankId,
              status: params.dto.status ?? 'ACTIVE',
              inviteCode,
            },
            include: STUDENT_INCLUDE,
          });

          if (params.dto.classId !== undefined) {
            const enrollment = await tx.enrollment.create({
              data: {
                studentId: profile.id,
                classId: params.dto.classId,
                enrolledAt: params.joinedOnDate,
              },
              select: { id: true },
            });
            enrollmentId = enrollment.id;
          }

          return { profile, enrollmentId };
        });
      } catch (error) {
        const unique = isUniqueConstraintError(error);
        if (unique !== null) {
          const target = String(unique.meta?.target ?? '');
          if (target.includes('student_code') || target.includes('invite_code')) {
            continue;
          }
          if (target.includes('email')) {
            throw new ConflictException('Email already exists');
          }
          if (target.includes('user_id') || target.includes('person_id')) {
            throw new ConflictException('Student profile already exists for this account');
          }
        }
        if (isEnrollmentOverlapConstraintError(error)) {
          throw new ConflictException(
            'Student already has an overlapping enrollment in this class',
          );
        }
        throw error;
      }
    }
    throw new ConflictException('Could not generate unique student identifiers');
  }

  private rethrowPrismaConflict(error: unknown): never {
    const unique = isUniqueConstraintError(error);
    if (unique !== null) {
      const target = String(unique.meta?.target ?? '');
      if (target.includes('email')) {
        throw new ConflictException('Email already exists');
      }
      throw new ConflictException('Unique constraint violated');
    }
    throw error;
  }

  private async uniqueInviteCode(): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateInviteCode();
      const clash = await this.prisma.studentProfile.findUnique({ where: { inviteCode: code } });
      if (clash === null) {
        return code;
      }
    }
    throw new ConflictException('Could not generate a unique invite code');
  }

  private async assertBeltRankExists(beltRankId: number): Promise<void> {
    const rank = await this.prisma.beltRank.findUnique({ where: { id: beltRankId } });
    if (rank === null) {
      throw new NotFoundException('Not found');
    }
  }
}
