import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ScopeService } from '../auth/scope/scope.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';

/**
 * Ownership guard (plan 7.3) — applies to EVERY route carrying a student id.
 * Violations return 404, never 403, so callers cannot probe which student ids exist.
 *
 * - ADMIN: province-scoped access (or unrestricted when unscoped).
 * - MASTER: students in clubs/classes belonging to their assigned master_wards.
 * - STUDENT: own profile (linked via userId or personId).
 * - PARENT: profiles linked through a verified parent_student_links row.
 * - INSTRUCTOR: students currently enrolled (non-cancelled) in a class they teach.
 */
@Injectable()
export class StudentOwnershipService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly scope?: ScopeService,
  ) {}

  async assertCanAccess(caller: AuthenticatedUser, studentId: string): Promise<void> {
    const allowed = await this.canAccess(caller, studentId);
    if (!allowed) {
      throw new NotFoundException('Not found');
    }
  }

  async canAccess(caller: AuthenticatedUser, studentId: string): Promise<boolean> {
    if (this.scope !== undefined) {
      try {
        await this.scope.assertCanAccessStudent(caller, studentId);
        return true;
      } catch (error) {
        if (error instanceof NotFoundException) {
          return false;
        }
        throw error;
      }
    }

    // Fallback path when instantiated without ScopeService in isolated unit tests.
    const profile = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, deletedAt: null },
      select: { id: true, userId: true },
    });
    if (profile === null) {
      return false;
    }
    if (caller.role === 'ADMIN') {
      return true;
    }
    if (caller.role === 'STUDENT') {
      return profile.userId === caller.id;
    }
    if (caller.role === 'PARENT') {
      const link = await this.prisma.parentStudentLink.findFirst({
        where: { parentUserId: caller.id, studentId, verified: true },
        select: { id: true },
      });
      return link !== null;
    }
    if (caller.role === 'INSTRUCTOR') {
      const enrollment = await this.prisma.enrollment.findFirst({
        where: {
          studentId,
          leftAt: null,
          cancelledAt: null,
          class: { instructorId: caller.id },
        },
        select: { id: true },
      });
      return enrollment !== null;
    }
    return false;
  }

  /**
   * Ids of the students whose data this caller may see — the list-scoping half of
   * guard 7.3. Returns null for unrestricted ADMIN; every other role gets an
   * explicit id set that list queries filter by.
   */
  async visibleStudentIds(caller: AuthenticatedUser): Promise<string[] | null> {
    if (this.scope !== undefined) {
      const resolved = await this.scope.resolve(caller);
      if (resolved.level === 'PROVINCE' && resolved.provinceId === null) {
        return null;
      }
      const where = this.scope.buildStudentWhere(caller.id, resolved);
      const rows = await this.prisma.studentProfile.findMany({
        where: { deletedAt: null, AND: [where] },
        select: { id: true },
      });
      return rows.map((row) => row.id);
    }

    if (caller.role === 'ADMIN') {
      return null;
    }
    if (caller.role === 'STUDENT') {
      const profiles = await this.prisma.studentProfile.findMany({
        where: { userId: caller.id, deletedAt: null },
        select: { id: true },
      });
      return profiles.map((profile) => profile.id);
    }
    if (caller.role === 'PARENT') {
      const links = await this.prisma.parentStudentLink.findMany({
        where: { parentUserId: caller.id, verified: true, student: { deletedAt: null } },
        select: { studentId: true },
      });
      return links.map((link) => link.studentId);
    }
    const enrollments = await this.prisma.enrollment.findMany({
      where: { leftAt: null, cancelledAt: null, class: { instructorId: caller.id } },
      select: { studentId: true },
      distinct: ['studentId'],
    });
    return enrollments.map((enrollment) => enrollment.studentId);
  }
}
