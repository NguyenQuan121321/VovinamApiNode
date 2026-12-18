import { Injectable } from '@nestjs/common';
import { ActivityState, ClassStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ScopeService, type CallerScope } from '../auth/scope/scope.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';

/**
 * Hierarchical organization tree (API-146) and scope-filtered UI lookup
 * reference bundle (API-147). Never exposes out-of-scope entities or staff PII.
 */
@Injectable()
export class OrganizationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ScopeService,
  ) {}

  async getNavigation(caller: AuthenticatedUser): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    const empty = { provinces: [] };

    let provinceWhere: Prisma.ProvinceWhereInput | null = null;
    let wardWhere: Prisma.WardWhereInput = {};
    let clubWhere: Prisma.ClubWhereInput = {};

    if (scope.level === 'PROVINCE') {
      provinceWhere = scope.provinceId !== null ? { id: scope.provinceId } : {};
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) {
        return empty;
      }
      provinceWhere = scope.provinceId !== null ? { id: scope.provinceId } : {};
      wardWhere = { id: { in: scope.wardIds } };
    } else if (scope.level === 'CLUB') {
      if (scope.clubId === null) {
        return empty;
      }
      provinceWhere = scope.provinceId !== null ? { id: scope.provinceId } : {};
      wardWhere = { clubs: { some: { id: scope.clubId } } };
      clubWhere = { id: scope.clubId };
    } else if (scope.level === 'ASSIGNED') {
      if (scope.clubIds.length === 0) {
        return empty;
      }
      provinceWhere = scope.provinceId !== null ? { id: scope.provinceId } : {};
      wardWhere = { clubs: { some: { id: { in: scope.clubIds } } } };
      clubWhere = { id: { in: scope.clubIds } };
    } else {
      return empty;
    }

    const provinces = await this.prisma.province.findMany({
      where: provinceWhere,
      orderBy: { name: 'asc' },
      select: {
        id: true,
        code: true,
        name: true,
        status: true,
        wards: {
          where: wardWhere,
          orderBy: { name: 'asc' },
          select: {
            id: true,
            code: true,
            name: true,
            status: true,
            clubs: {
              where: clubWhere,
              orderBy: { name: 'asc' },
              select: {
                id: true,
                code: true,
                name: true,
                status: true,
              },
            },
          },
        },
      },
    });

    return { provinces };
  }

  async getLookups(caller: AuthenticatedUser): Promise<Record<string, unknown>> {
    const scope = await this.scope.resolve(caller);
    const viewableModules = await this.loadViewableModules(caller);

    const hasAny = (...codes: string[]): boolean =>
      viewableModules === null || codes.some((code) => viewableModules.has(code));

    const [beltRanks, provinces, venues, wards, clubs, classes, instructors, roles] =
      await Promise.all([
        this.prisma.beltRank.findMany({
          where: { isActive: true },
          orderBy: { orderIndex: 'asc' },
          select: { id: true, code: true, name: true, rankGroup: true, orderIndex: true },
        }),
        this.loadProvinces(scope),
        hasAny('clubs', 'classes', 'schedules', 'venues') ? this.loadVenues(scope) : [],
        hasAny('wards', 'clubs', 'classes', 'students') ? this.loadWards(scope) : [],
        hasAny('clubs', 'classes', 'students', 'instructors') ? this.loadClubs(scope) : [],
        hasAny('classes', 'enrollments', 'attendance', 'schedules', 'leaves', 'evaluations')
          ? this.loadClasses(scope)
          : [],
        hasAny('instructors', 'classes', 'schedules', 'promotions')
          ? this.loadInstructors(scope)
          : [],
        this.loadRoles(caller),
      ]);

    return {
      beltRanks,
      provinces,
      venues,
      wards,
      clubs,
      classes,
      instructors,
      roles,
    };
  }

  private async loadProvinces(scope: CallerScope) {
    if (scope.provinceId === null && scope.level !== 'PROVINCE') {
      return [];
    }
    return this.prisma.province.findMany({
      where: {
        status: ActivityState.ACTIVE,
        ...(scope.provinceId !== null ? { id: scope.provinceId } : {}),
      },
      orderBy: { name: 'asc' },
      select: { id: true, code: true, name: true },
    });
  }

  private async loadVenues(scope: CallerScope) {
    if (scope.provinceId === null && scope.level !== 'PROVINCE') {
      return [];
    }
    return this.prisma.venue.findMany({
      where: {
        status: ActivityState.ACTIVE,
        ...(scope.provinceId !== null ? { provinceId: scope.provinceId } : {}),
      },
      orderBy: { name: 'asc' },
      select: { id: true, provinceId: true, name: true, locationKey: true, address: true },
    });
  }

  private async loadWards(scope: CallerScope) {
    let where: Prisma.WardWhereInput;
    if (scope.level === 'PROVINCE') {
      where = {
        status: ActivityState.ACTIVE,
        ...(scope.provinceId !== null ? { provinceId: scope.provinceId } : {}),
      };
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) return [];
      where = {
        status: ActivityState.ACTIVE,
        id: { in: scope.wardIds },
        ...(scope.provinceId !== null ? { provinceId: scope.provinceId } : {}),
      };
    } else if (scope.level === 'CLUB') {
      if (scope.clubId === null) return [];
      where = { status: ActivityState.ACTIVE, clubs: { some: { id: scope.clubId } } };
    } else if (scope.level === 'ASSIGNED') {
      if (scope.clubIds.length === 0) return [];
      where = { status: ActivityState.ACTIVE, clubs: { some: { id: { in: scope.clubIds } } } };
    } else {
      if (scope.studentIds.length === 0) return [];
      where = {
        status: ActivityState.ACTIVE,
        clubs: {
          some: {
            classes: {
              some: {
                enrollments: {
                  some: { studentId: { in: scope.studentIds }, leftAt: null, cancelledAt: null },
                },
              },
            },
          },
        },
      };
    }
    return this.prisma.ward.findMany({
      where,
      orderBy: { name: 'asc' },
      select: { id: true, provinceId: true, code: true, name: true },
    });
  }

  private async loadClubs(scope: CallerScope) {
    let where: Prisma.ClubWhereInput;
    if (scope.level === 'PROVINCE') {
      where = {
        status: ActivityState.ACTIVE,
        ...(scope.provinceId !== null ? { ward: { provinceId: scope.provinceId } } : {}),
      };
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) return [];
      where = {
        status: ActivityState.ACTIVE,
        wardId: { in: scope.wardIds },
        ...(scope.provinceId !== null ? { ward: { provinceId: scope.provinceId } } : {}),
      };
    } else if (scope.level === 'CLUB') {
      if (scope.clubId === null) return [];
      where = { status: ActivityState.ACTIVE, id: scope.clubId };
    } else if (scope.level === 'ASSIGNED') {
      if (scope.clubIds.length === 0) return [];
      where = { status: ActivityState.ACTIVE, id: { in: scope.clubIds } };
    } else {
      if (scope.studentIds.length === 0) return [];
      where = {
        status: ActivityState.ACTIVE,
        classes: {
          some: {
            enrollments: {
              some: { studentId: { in: scope.studentIds }, leftAt: null, cancelledAt: null },
            },
          },
        },
      };
    }
    return this.prisma.club.findMany({
      where,
      orderBy: { name: 'asc' },
      select: { id: true, wardId: true, code: true, name: true, monthlyTuition: true },
    });
  }

  private async loadClasses(scope: CallerScope) {
    let where: Prisma.ClassWhereInput;
    if (scope.level === 'PROVINCE') {
      where = {
        status: ClassStatus.ACTIVE,
        ...(scope.provinceId !== null
          ? { OR: [{ clubId: null }, { club: { ward: { provinceId: scope.provinceId } } }] }
          : {}),
      };
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) return [];
      where = {
        status: ClassStatus.ACTIVE,
        club: {
          wardId: { in: scope.wardIds },
          ...(scope.provinceId !== null ? { ward: { provinceId: scope.provinceId } } : {}),
        },
      };
    } else if (scope.level === 'CLUB') {
      if (scope.clubId === null) return [];
      where = { status: ClassStatus.ACTIVE, clubId: scope.clubId };
    } else if (scope.level === 'ASSIGNED') {
      if (scope.clubIds.length === 0 && scope.classIds.length === 0) return [];
      where = {
        status: ClassStatus.ACTIVE,
        OR: [
          ...(scope.classIds.length > 0 ? [{ id: { in: scope.classIds } }] : []),
          ...(scope.clubIds.length > 0 ? [{ clubId: { in: scope.clubIds } }] : []),
        ],
      };
    } else {
      if (scope.studentIds.length === 0) return [];
      where = {
        status: ClassStatus.ACTIVE,
        enrollments: {
          some: { studentId: { in: scope.studentIds }, leftAt: null, cancelledAt: null },
        },
      };
    }
    return this.prisma.class.findMany({
      where,
      orderBy: { name: 'asc' },
      select: { id: true, name: true, clubId: true, defaultVenueId: true, status: true },
    });
  }

  private async loadInstructors(scope: CallerScope) {
    let where: Prisma.InstructorWhereInput;
    if (scope.level === 'PROVINCE') {
      where = {
        status: ActivityState.ACTIVE,
        ...(scope.provinceId !== null ? { club: { ward: { provinceId: scope.provinceId } } } : {}),
      };
    } else if (scope.level === 'WARD') {
      if (scope.wardIds.length === 0) return [];
      where = {
        status: ActivityState.ACTIVE,
        ...(scope.provinceId !== null ? { club: { ward: { provinceId: scope.provinceId } } } : {}),
        OR: [
          { club: { wardId: { in: scope.wardIds } } },
          { clubInstructors: { some: { club: { wardId: { in: scope.wardIds } } } } },
        ],
      };
    } else if (scope.level === 'CLUB') {
      if (scope.clubId === null) return [];
      where = {
        status: ActivityState.ACTIVE,
        OR: [{ clubId: scope.clubId }, { clubInstructors: { some: { clubId: scope.clubId } } }],
      };
    } else if (scope.level === 'ASSIGNED') {
      if (scope.clubIds.length === 0) return [];
      where = {
        status: ActivityState.ACTIVE,
        OR: [
          { clubId: { in: scope.clubIds } },
          { clubInstructors: { some: { clubId: { in: scope.clubIds } } } },
        ],
      };
    } else {
      return [];
    }
    const rows = await this.prisma.instructor.findMany({
      where,
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        personId: true,
        clubId: true,
        status: true,
        person: { select: { fullName: true, userAccount: { select: { id: true } } } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      userId: row.person.userAccount?.id ?? null,
      personId: row.personId,
      clubId: row.clubId,
      fullName: row.person.fullName,
      status: row.status,
    }));
  }

  private async loadViewableModules(caller: AuthenticatedUser): Promise<Set<string> | null> {
    if (caller.role === 'ADMIN' || caller.roleId === undefined || caller.roleId === null) {
      return null;
    }
    const permRepo = this.prisma.rolePermission as unknown as {
      findMany?: (args: {
        where: { roleId: string; action: string };
        select: { moduleCode: true };
      }) => Promise<Array<{ moduleCode: string }>>;
    };
    if (typeof permRepo?.findMany !== 'function') {
      return null;
    }
    const rows = await permRepo.findMany({
      where: { roleId: caller.roleId, action: 'V' },
      select: { moduleCode: true },
    });
    return new Set(rows.map((r) => r.moduleCode));
  }

  private async loadRoles(caller: AuthenticatedUser) {
    let allowed = false;
    if (caller.roleId !== undefined && caller.roleId !== null) {
      const count = await this.prisma.rolePermission.count({
        where: {
          roleId: caller.roleId,
          moduleCode: { in: ['roles', 'users'] },
          action: 'V',
        },
      });
      allowed = count > 0;
    } else {
      allowed = caller.role === 'ADMIN';
    }
    if (!allowed) {
      return [];
    }
    return this.prisma.role.findMany({
      orderBy: [{ isSystem: 'desc' }, { code: 'asc' }],
      select: { id: true, code: true, name: true, isSystem: true },
    });
  }
}
