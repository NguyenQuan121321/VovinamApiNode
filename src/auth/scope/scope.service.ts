import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { AccountScope, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../guards/authenticated-request';

export type CallerScope =
  | { level: 'PROVINCE'; provinceId: string | null }
  | { level: 'WARD'; provinceId: string | null; wardIds: string[] }
  | { level: 'CLUB'; provinceId: string | null; clubId: string | null }
  | { level: 'ASSIGNED'; provinceId: string | null; clubIds: string[]; classIds: string[] }
  | { level: 'SELF'; provinceId: string | null; personId: string | null; studentIds: string[] };

export interface RoleScopeExpectation {
  roleCode: string;
  isSystem: boolean;
}

export const SYSTEM_ROLE_SCOPE: Record<string, AccountScope> = {
  ADMIN: 'PROVINCE',
  MASTER: 'WARD',
  INSTRUCTOR: 'ASSIGNED',
  STUDENT: 'SELF',
  PARENT: 'SELF',
};

/**
 * Validates role-to-scope invariants (V20-02):
 *   ADMIN -> PROVINCE, MASTER -> WARD, INSTRUCTOR -> ASSIGNED,
 *   STUDENT/PARENT -> SELF. Custom roles accept any scope (defaulting to SELF).
 */
export function validateRoleScopeInvariant(
  role: RoleScopeExpectation,
  requestedScope: AccountScope | undefined,
  units: { wardId?: string | null; wardIds?: string[]; clubId?: string | null },
): AccountScope {
  const expected = role.isSystem ? SYSTEM_ROLE_SCOPE[role.roleCode] : undefined;
  const effective = requestedScope ?? expected ?? 'SELF';

  if (expected !== undefined && effective !== expected) {
    throw new BadRequestException(`Role ${role.roleCode} requires scopeLevel ${expected}`);
  }

  const hasWards =
    (units.wardId !== undefined && units.wardId !== null) ||
    (units.wardIds !== undefined && units.wardIds.length > 0);
  const hasClub = units.clubId !== undefined && units.clubId !== null;

  if (effective === 'PROVINCE' && (hasWards || hasClub)) {
    throw new BadRequestException('PROVINCE scope cannot specify ward or club assignments');
  }
  if (effective === 'SELF' && (hasWards || hasClub)) {
    throw new BadRequestException('SELF scope cannot specify ward or club assignments');
  }
  if (effective === 'ASSIGNED' && hasWards) {
    throw new BadRequestException('ASSIGNED scope cannot specify ward assignments');
  }
  if (effective === 'WARD' && hasClub) {
    throw new BadRequestException('WARD scope cannot specify a club assignment');
  }
  if (effective === 'CLUB' && hasWards) {
    throw new BadRequestException('CLUB scope cannot specify ward assignments');
  }
  return effective;
}

/**
 * Hierarchical data-isolation resolver (V20-02):
 *   PROVINCE -> province_id
 *   WARD     -> master_wards (+ users.ward_id); empty ward set = empty data
 *   CLUB     -> club_id
 *   ASSIGNED -> classes.instructor_id + club_instructors
 *   SELF     -> own student profile / verified parent_student_links
 *
 * Every cross-scope probe answers the uniform 404 (never 403) so callers cannot
 * enumerate IDs outside their unit.
 */
@Injectable()
export class ScopeService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(caller: AuthenticatedUser): Promise<CallerScope> {
    const user = await this.prisma.user.findUnique({
      where: { id: caller.id },
      select: {
        id: true,
        role: true,
        personId: true,
        provinceId: true,
        wardId: true,
        clubId: true,
        scopeLevel: true,
        roleRef: { select: { code: true } },
        person: {
          select: {
            masterProfile: { select: { masterWards: { select: { wardId: true } } } },
            instructorProfile: {
              select: {
                clubId: true,
                clubInstructors: { select: { clubId: true } },
              },
            },
          },
        },
      },
    });
    if (user === null) {
      return { level: 'SELF', provinceId: null, personId: null, studentIds: [] };
    }

    const roleCode = user.roleRef?.code ?? user.role;
    const level: AccountScope = user.scopeLevel ?? SYSTEM_ROLE_SCOPE[roleCode] ?? 'SELF';

    if (level === 'PROVINCE') {
      return { level: 'PROVINCE', provinceId: user.provinceId };
    }
    if (level === 'WARD') {
      const ids = new Set<string>();
      if (user.wardId !== null) ids.add(user.wardId);
      for (const row of user.person?.masterProfile?.masterWards ?? []) {
        ids.add(row.wardId);
      }
      return { level: 'WARD', provinceId: user.provinceId, wardIds: [...ids] };
    }
    if (level === 'CLUB') {
      const clubId = user.clubId ?? user.person?.instructorProfile?.clubId ?? null;
      return { level: 'CLUB', provinceId: user.provinceId, clubId };
    }
    if (level === 'ASSIGNED') {
      const clubIds = new Set<string>();
      if (user.person?.instructorProfile?.clubId !== undefined) {
        clubIds.add(user.person.instructorProfile.clubId);
      }
      for (const row of user.person?.instructorProfile?.clubInstructors ?? []) {
        clubIds.add(row.clubId);
      }
      const classes = await this.prisma.class.findMany({
        where: { instructorId: user.id },
        select: { id: true },
      });
      return {
        level: 'ASSIGNED',
        provinceId: user.provinceId,
        clubIds: [...clubIds],
        classIds: classes.map((c) => c.id),
      };
    }

    const [ownProfiles, parentLinks] = await Promise.all([
      this.prisma.studentProfile.findMany({
        where: {
          deletedAt: null,
          OR: [
            { userId: user.id },
            ...(user.personId !== null ? [{ personId: user.personId }] : []),
          ],
        },
        select: { id: true },
      }),
      this.prisma.parentStudentLink.findMany({
        where: { parentUserId: user.id, verified: true, student: { deletedAt: null } },
        select: { studentId: true },
      }),
    ]);
    const studentIds = new Set<string>([
      ...ownProfiles.map((p) => p.id),
      ...parentLinks.map((l) => l.studentId),
    ]);
    return {
      level: 'SELF',
      provinceId: user.provinceId,
      personId: user.personId,
      studentIds: [...studentIds],
    };
  }

  /** Prisma `where` fragment restricting `users` queries to the caller's scope. */
  async userScopeWhere(caller: AuthenticatedUser): Promise<Prisma.UserWhereInput> {
    const scope = await this.resolve(caller);
    return this.buildUserWhere(caller.id, scope);
  }

  buildUserWhere(callerId: string, scope: CallerScope): Prisma.UserWhereInput {
    if (scope.level === 'PROVINCE') {
      // Matches NULL for unscoped legacy test fixtures and the exact province UUID
      // for scoped admins — two silos that never cross.
      return { provinceId: scope.provinceId };
    }
    if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        // UC-09.12: a newly created MASTER with 0 wards sees an empty dataset.
        return { id: { in: [] } };
      }
      return {
        provinceId: scope.provinceId,
        OR: [
          { wardId: { in: scope.wardIds } },
          {
            person: {
              masterProfile: { masterWards: { some: { wardId: { in: scope.wardIds } } } },
            },
          },
        ],
      };
    }
    if (scope.level === 'CLUB') {
      if (scope.clubId === null) {
        return { id: { in: [] } };
      }
      return {
        provinceId: scope.provinceId,
        OR: [
          { clubId: scope.clubId },
          {
            person: {
              instructorProfile: { clubInstructors: { some: { clubId: scope.clubId } } },
            },
          },
        ],
      };
    }
    return { id: callerId };
  }

  /** Uniform 404 when the target user does not exist or lies outside caller scope. */
  async assertCanAccessUser(caller: AuthenticatedUser, targetUserId: string): Promise<void> {
    const where = await this.userScopeWhere(caller);
    const count = await this.prisma.user.count({
      where: { id: targetUserId, deletedAt: null, AND: [where] },
    });
    if (count === 0) {
      throw new NotFoundException('Not found');
    }
  }

  async assertCanAccessWard(caller: AuthenticatedUser, wardId: string): Promise<void> {
    const ward = await this.prisma.ward.findUnique({
      where: { id: wardId },
      select: { id: true, provinceId: true },
    });
    if (ward === null) {
      throw new NotFoundException('Not found');
    }
    const scope = await this.resolve(caller);
    if (scope.level === 'PROVINCE') {
      if (scope.provinceId !== null && ward.provinceId !== scope.provinceId) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'WARD') {
      if (
        (scope.provinceId !== null && ward.provinceId !== scope.provinceId) ||
        !scope.wardIds.includes(ward.id)
      ) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    throw new NotFoundException('Not found');
  }

  async assertCanAccessClub(caller: AuthenticatedUser, clubId: string): Promise<void> {
    const club = await this.prisma.club.findUnique({
      where: { id: clubId },
      select: { id: true, wardId: true, ward: { select: { provinceId: true } } },
    });
    if (club === null) {
      throw new NotFoundException('Not found');
    }
    const scope = await this.resolve(caller);
    if (scope.level === 'PROVINCE') {
      if (scope.provinceId !== null && club.ward.provinceId !== scope.provinceId) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'WARD') {
      if (
        (scope.provinceId !== null && club.ward.provinceId !== scope.provinceId) ||
        !scope.wardIds.includes(club.wardId)
      ) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'CLUB') {
      if (scope.clubId !== club.id) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'ASSIGNED') {
      if (!scope.clubIds.includes(club.id)) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    throw new NotFoundException('Not found');
  }

  async assertCanAccessClass(caller: AuthenticatedUser, classId: string): Promise<void> {
    const cls = await this.prisma.class.findUnique({
      where: { id: classId },
      select: {
        id: true,
        instructorId: true,
        clubId: true,
        club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
        enrollments: {
          where: { leftAt: null, cancelledAt: null },
          select: { studentId: true },
        },
      },
    });
    if (cls === null) {
      throw new NotFoundException('Not found');
    }
    const scope = await this.resolve(caller);
    if (scope.level === 'PROVINCE') {
      if (
        scope.provinceId !== null &&
        cls.club !== null &&
        cls.club.ward.provinceId !== scope.provinceId
      ) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'WARD') {
      if (
        cls.club === null ||
        (scope.provinceId !== null && cls.club.ward.provinceId !== scope.provinceId) ||
        !scope.wardIds.includes(cls.club.wardId)
      ) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'CLUB') {
      if (scope.clubId === null || cls.clubId !== scope.clubId) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'ASSIGNED') {
      if (cls.instructorId !== caller.id) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'SELF') {
      const enrolled = (cls.enrollments ?? []).some((e) => scope.studentIds.includes(e.studentId));
      if (!enrolled) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    throw new NotFoundException('Not found');
  }

  /** Prisma `where` fragment restricting `student_profiles` queries to the caller's scope. */
  async studentScopeWhere(caller: AuthenticatedUser): Promise<Prisma.StudentProfileWhereInput> {
    const scope = await this.resolve(caller);
    return this.buildStudentWhere(caller.id, scope);
  }

  buildStudentWhere(callerId: string, scope: CallerScope): Prisma.StudentProfileWhereInput {
    if (scope.level === 'PROVINCE') {
      if (scope.provinceId === null) {
        return {};
      }
      return {
        OR: [
          { provinceId: scope.provinceId },
          {
            provinceId: null,
            OR: [
              { club: { ward: { provinceId: scope.provinceId } } },
              {
                clubId: null,
                enrollments: {
                  some: {
                    leftAt: null,
                    cancelledAt: null,
                    class: { club: { ward: { provinceId: scope.provinceId } } },
                  },
                },
              },
            ],
          },
        ],
      };
    }
    if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        return { id: { in: [] } };
      }
      return {
        ...(scope.provinceId !== null
          ? { OR: [{ provinceId: scope.provinceId }, { provinceId: null }] }
          : {}),
        AND: [
          {
            OR: [
              { club: { wardId: { in: scope.wardIds } } },
              {
                enrollments: {
                  some: {
                    leftAt: null,
                    cancelledAt: null,
                    class: { club: { wardId: { in: scope.wardIds } } },
                  },
                },
              },
            ],
          },
        ],
      };
    }
    if (scope.level === 'CLUB') {
      if (scope.clubId === null) {
        return { id: { in: [] } };
      }
      return {
        OR: [
          { clubId: scope.clubId },
          {
            enrollments: {
              some: { leftAt: null, cancelledAt: null, class: { clubId: scope.clubId } },
            },
          },
        ],
      };
    }
    if (scope.level === 'ASSIGNED') {
      return {
        enrollments: {
          some: { leftAt: null, cancelledAt: null, class: { instructorId: callerId } },
        },
      };
    }
    return { id: { in: scope.studentIds } };
  }

  async assertCanAccessStudent(caller: AuthenticatedUser, studentId: string): Promise<void> {
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, deletedAt: null },
      select: {
        id: true,
        userId: true,
        personId: true,
        provinceId: true,
        clubId: true,
        club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
        enrollments: {
          where: { leftAt: null, cancelledAt: null },
          select: {
            class: {
              select: {
                id: true,
                instructorId: true,
                clubId: true,
                club: { select: { wardId: true, ward: { select: { provinceId: true } } } },
              },
            },
          },
        },
      },
    });
    if (student === null) {
      throw new NotFoundException('Not found');
    }
    const scope = await this.resolve(caller);
    if (scope.level === 'PROVINCE') {
      if (scope.provinceId !== null) {
        if (student.provinceId !== null) {
          if (student.provinceId !== scope.provinceId) {
            throw new NotFoundException('Not found');
          }
          return;
        }
        if (student.club !== null) {
          if (student.club.ward.provinceId !== scope.provinceId) {
            throw new NotFoundException('Not found');
          }
          return;
        }
        const clubs = student.enrollments
          .map((e) => e.class.club)
          .filter((c): c is NonNullable<typeof c> => c !== null);
        if (!clubs.some((c) => c.ward.provinceId === scope.provinceId)) {
          throw new NotFoundException('Not found');
        }
      }
      return;
    }
    if (scope.level === 'WARD') {
      if (
        scope.provinceId !== null &&
        student.provinceId !== null &&
        student.provinceId !== scope.provinceId
      ) {
        throw new NotFoundException('Not found');
      }
      const inWard =
        (student.club !== null && scope.wardIds.includes(student.club.wardId)) ||
        student.enrollments.some(
          (e) => e.class.club !== null && scope.wardIds.includes(e.class.club.wardId),
        );
      if (!inWard) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'CLUB') {
      const inClub =
        scope.clubId !== null &&
        (student.clubId === scope.clubId ||
          student.enrollments.some((e) => e.class.clubId === scope.clubId));
      if (!inClub) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    if (scope.level === 'ASSIGNED') {
      const assigned = student.enrollments.some(
        (e) => scope.classIds.includes(e.class.id) || e.class.instructorId === caller.id,
      );
      if (!assigned) {
        throw new NotFoundException('Not found');
      }
      return;
    }
    const isSelf =
      student.userId === caller.id ||
      (scope.personId !== null && student.personId === scope.personId) ||
      scope.studentIds.includes(student.id);
    if (!isSelf) {
      throw new NotFoundException('Not found');
    }
  }
}
