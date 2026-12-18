import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { CallerScope, ScopeService } from '../auth/scope/scope.service';
import { buildStaffClassScopeWhere } from '../billing/billing.helpers';
import {
  formatUtcDate,
  getVietnamDateParts,
  vietnamDateTimeToUtc,
  YYYY_MM_PATTERN,
} from '../classes/vietnam-time';
import type { PrismaService } from '../prisma/prisma.service';
import type { ReportFilterQueryDto } from './dto/reports.dto';

export interface ResolvedReportMonth {
  month: string;
  year: number;
  monthNum: number;
  monthStartDate: Date;
  nextMonthStartDate: Date;
  monthStartYmd: string;
  nextMonthStartYmd: string;
  vnStartUtc: Date;
  vnEndUtc: Date;
}

export function resolveReportMonth(raw?: string, now: Date = new Date()): ResolvedReportMonth {
  let year: number;
  let monthNum: number;
  if (raw === undefined || raw.trim() === '') {
    const today = getVietnamDateParts(now);
    year = today.year;
    monthNum = today.month;
  } else {
    const trimmed = raw.trim();
    if (!YYYY_MM_PATTERN.test(trimmed)) {
      throw new BadRequestException('month must be in YYYY-MM format');
    }
    const [y, m] = trimmed.split('-') as [string, string];
    year = Number(y);
    monthNum = Number(m);
  }
  if (year < 2000 || year > 2100) {
    throw new BadRequestException('month year must be between 2000 and 2100');
  }
  const monthStartDate = new Date(Date.UTC(year, monthNum - 1, 1));
  const nextMonthStartDate = new Date(Date.UTC(year, monthNum, 1));
  const monthStartYmd = formatUtcDate(monthStartDate);
  const nextMonthStartYmd = formatUtcDate(nextMonthStartDate);
  return {
    month: `${year}-${String(monthNum).padStart(2, '0')}`,
    year,
    monthNum,
    monthStartDate,
    nextMonthStartDate,
    monthStartYmd,
    nextMonthStartYmd,
    vnStartUtc: vietnamDateTimeToUtc(monthStartYmd, '00:00'),
    vnEndUtc: vietnamDateTimeToUtc(nextMonthStartYmd, '00:00'),
  };
}

export async function assertReportFiltersInScope(
  prisma: PrismaService,
  scopeService: ScopeService,
  caller: AuthenticatedUser,
  callerScope: CallerScope,
  filters: ReportFilterQueryDto,
): Promise<void> {
  if (filters.wardId !== undefined) {
    if (callerScope.level === 'PROVINCE' || callerScope.level === 'WARD') {
      await scopeService.assertCanAccessWard(caller, filters.wardId);
    } else if (callerScope.level === 'CLUB') {
      if (callerScope.clubId === null) throw new NotFoundException('Not found');
      const count = await prisma.club.count({
        where: { id: callerScope.clubId, wardId: filters.wardId },
      });
      if (count === 0) throw new NotFoundException('Not found');
    } else if (callerScope.level === 'ASSIGNED') {
      const count = await prisma.class.count({
        where: {
          club: { wardId: filters.wardId },
          OR: [
            { instructorId: caller.id },
            ...(callerScope.clubIds.length > 0 ? [{ clubId: { in: callerScope.clubIds } }] : []),
          ],
        },
      });
      if (count === 0) throw new NotFoundException('Not found');
    } else {
      const count =
        callerScope.studentIds.length === 0
          ? 0
          : await prisma.enrollment.count({
              where: {
                studentId: { in: callerScope.studentIds },
                cancelledAt: null,
                class: { club: { wardId: filters.wardId } },
              },
            });
      if (count === 0) throw new NotFoundException('Not found');
    }
  }

  if (filters.clubId !== undefined) {
    if (callerScope.level !== 'SELF') {
      await scopeService.assertCanAccessClub(caller, filters.clubId);
    } else {
      const count =
        callerScope.studentIds.length === 0
          ? 0
          : await prisma.enrollment.count({
              where: {
                studentId: { in: callerScope.studentIds },
                cancelledAt: null,
                class: { clubId: filters.clubId },
              },
            });
      if (count === 0) throw new NotFoundException('Not found');
    }
  }

  if (filters.classId !== undefined) {
    if (callerScope.level !== 'SELF') {
      await scopeService.assertCanAccessClass(caller, filters.classId);
    } else {
      const count =
        callerScope.studentIds.length === 0
          ? 0
          : await prisma.enrollment.count({
              where: {
                studentId: { in: callerScope.studentIds },
                cancelledAt: null,
                classId: filters.classId,
              },
            });
      if (count === 0) throw new NotFoundException('Not found');
    }
  }
}

export function buildScopedClassWhere(
  callerId: string,
  callerScope: CallerScope,
  filters: ReportFilterQueryDto,
): Prisma.ClassWhereInput | null {
  const parts: Prisma.ClassWhereInput[] = [];
  if (callerScope.level === 'SELF') {
    if (callerScope.studentIds.length === 0) {
      return null;
    }
    parts.push({
      enrollments: {
        some: { studentId: { in: callerScope.studentIds }, cancelledAt: null },
      },
    });
  } else {
    const staffWhere = buildStaffClassScopeWhere(callerId, callerScope);
    if (staffWhere === null) {
      return null;
    }
    if (Object.keys(staffWhere).length > 0) {
      parts.push(staffWhere);
    }
  }

  if (filters.wardId !== undefined) {
    parts.push({ club: { wardId: filters.wardId } });
  }
  if (filters.clubId !== undefined) {
    parts.push({ clubId: filters.clubId });
  }
  if (filters.classId !== undefined) {
    parts.push({ id: filters.classId });
  }

  if (parts.length === 0) return {};
  return parts.length === 1 ? parts[0]! : { AND: parts };
}
