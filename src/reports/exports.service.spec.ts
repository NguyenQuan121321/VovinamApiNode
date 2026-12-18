import { strFromU8, unzipSync } from 'fflate';
import type { AuditQueryService } from '../audit/audit-query.service';
import type { AuditService } from '../auth/audit/audit.service';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import type { ScopeService } from '../auth/scope/scope.service';
import type { PrismaService } from '../prisma/prisma.service';
import { ExportsService } from './exports.service';

describe('ExportsService', () => {
  const admin: AuthenticatedUser = {
    id: 'a-1',
    role: 'ADMIN',
    roleId: 'role-admin',
    sessionId: 's',
    jti: 'j',
  };
  const instructor: AuthenticatedUser = {
    id: 'i-1',
    role: 'INSTRUCTOR',
    roleId: 'role-instr',
    sessionId: 's',
    jti: 'j',
  };

  function makeDeps() {
    const prisma = {
      rolePermission: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { moduleCode: 'students' },
            { moduleCode: 'classes' },
            { moduleCode: 'enrollments' },
            { moduleCode: 'attendance' },
            { moduleCode: 'promotions' },
            { moduleCode: 'invoices' },
            { moduleCode: 'belt-history' },
            { moduleCode: 'announcements' },
            { moduleCode: 'settings' },
            { moduleCode: 'audit' },
          ]),
      },
      class: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'cls-1',
            name: 'Class A',
            status: 'ACTIVE',
            capacity: 30,
            defaultTuition: 400000,
            club: { name: 'Club 1', ward: { name: 'Ward 1' } },
          },
        ]),
      },
      studentProfile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'stu-1',
            studentCode: 'VS-10000001',
            fullName: 'Nguyen Van A',
            dob: new Date('2010-01-01'),
            gender: 'MALE',
            currentBeltRankId: 1,
            status: 'ACTIVE',
            joinedAt: new Date('2026-01-01'),
            clubId: 'club-1',
            provinceId: 'prov-1',
            personId: 'per-1',
            phone: '0909998888',
            address: '123 Secret St',
            parentName: 'Parent A',
            parentPhone: '0907776666',
            emergencyContactName: null,
            emergencyContactPhone: null,
            medicalNotes: 'None',
            inviteCode: 'SECRETCD',
            userId: null,
            person: { email: 'student@example.com' },
          },
        ]),
      },
      invoice: {
        findMany: jest.fn().mockResolvedValue([
          {
            invoiceNo: 'INV-2026-0001',
            type: 'TUITION',
            status: 'UNPAID',
            subtotal: 400000,
            discount: 0,
            total: 400000,
            dueDate: new Date('2026-12-10'),
            student: { fullName: 'Nguyen Van A' },
          },
        ]),
      },
      enrollment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'enr-1',
            studentId: 'stu-1',
            classId: 'cls-1',
            enrolledAt: new Date('2026-12-01'),
            leftAt: null,
            student: { fullName: 'Nguyen Van A' },
            class: { name: 'Class A' },
          },
        ]),
      },
      attendanceEntry: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'att-1',
            status: 'PRESENT',
            note: null,
            student: { fullName: 'Nguyen Van A' },
            schedule: { sessionDate: new Date('2026-12-10'), class: { name: 'Class A' } },
          },
        ]),
      },
      promotionProposal: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'prop-1',
            status: 'APPROVED',
            student: { fullName: 'Nguyen Van A' },
            proposedRank: { name: 'Blue Belt 2' },
          },
        ]),
      },
      beltHistory: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'bh-1',
            awardedOn: new Date('2026-12-01'),
            note: 'Passed exam',
            student: { fullName: 'Nguyen Van A' },
            rank: { name: 'Blue Belt 2' },
          },
        ]),
      },
      announcement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ann-1',
            title: 'Notice 1',
            audience: 'ALL',
            publishedAt: new Date('2026-12-02T00:00:00Z'),
          },
        ]),
      },
      systemSetting: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'set-1',
            name: 'tuition_exempt_min_level',
            value: 10,
            status: 'ACTIVE',
            description: 'OK',
          },
          {
            id: 'set-bad',
            name: 'api_secret_key',
            value: 'TOPSECRET123',
            status: 'ACTIVE',
            description: 'bad',
          },
        ]),
      },
    };
    const scope = {
      resolve: jest.fn(async (caller: AuthenticatedUser) =>
        caller.role === 'ADMIN'
          ? { level: 'PROVINCE', provinceId: 'prov-1' }
          : { level: 'ASSIGNED', provinceId: 'prov-1', clubIds: ['club-1'], classIds: ['cls-1'] },
      ),
      buildStudentWhere: jest.fn().mockReturnValue({}),
    };
    const auditQuery = {
      listForExport: jest.fn().mockResolvedValue([
        {
          eventId: 'evt-1',
          action: 'class_created',
          actorName: 'Admin',
          actorRole: 'ADMIN',
          entityType: 'classes',
          success: true,
          createdAt: new Date('2026-12-18T00:00:00Z'),
        },
      ]),
    };
    const audit = { record: jest.fn() };
    return {
      service: new ExportsService(
        prisma as unknown as PrismaService,
        scope as unknown as ScopeService,
        auditQuery as unknown as AuditQueryService,
        audit as unknown as AuditService,
      ),
      prisma,
      audit,
    };
  }

  it('exports permission-gated .xlsx workbook for ADMIN without secret leakage', async () => {
    const { service, audit } = makeDeps();
    const buf = await service.exportSystem(admin, { month: '2026-12' });
    const files = unzipSync(new Uint8Array(buf));
    const xmlAll = Object.values(files)
      .map((u) => strFromU8(u))
      .join('\n');

    expect(xmlAll).toContain('Summary');
    expect(xmlAll).toContain('Students');
    expect(xmlAll).toContain('Invoices');
    expect(xmlAll).toContain('BeltHistory');
    expect(xmlAll).toContain('Announcements');
    expect(xmlAll).toContain('tuition_exempt_min_level');
    expect(xmlAll).not.toContain('TOPSECRET123');
    expect(xmlAll).not.toContain('SECRETCD');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'system_exported' }),
    );
  });

  it('redacts student contacts, scopes announcements by class, and omits Invoices/Settings sheets for INSTRUCTOR', async () => {
    const { service, prisma } = makeDeps();
    const buf = await service.exportSystem(instructor, { month: '2026-12' });
    const files = unzipSync(new Uint8Array(buf));
    const workbook = strFromU8(files['xl/workbook.xml']!);
    const xmlAll = Object.values(files)
      .map((u) => strFromU8(u))
      .join('\n');

    expect(workbook).toContain('Students');
    expect(workbook).not.toContain('Invoices');
    expect(workbook).not.toContain('Settings');
    expect(xmlAll).not.toContain('0909998888');
    expect(xmlAll).not.toContain('123 Secret St');
    expect(xmlAll).not.toContain('student@example.com');
    expect(prisma.announcement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { status: 'PUBLISHED' },
            { provinceId: 'prov-1' },
            {
              OR: [{ audience: 'ALL' }, { audience: 'CLASS', classId: { in: ['cls-1'] } }],
            },
          ],
        },
      }),
    );

    // Custom non-INSTRUCTOR role with ASSIGNED scope also gets PII redaction & no Invoices sheet
    const assignedOther: AuthenticatedUser = {
      id: 'i-2',
      role: 'MASTER',
      roleId: 'role-custom',
      sessionId: 's',
      jti: 'j',
    };
    const { service: assignedSvc } = makeDeps();
    const assignedBuf = await assignedSvc.exportSystem(assignedOther, { month: '2026-12' });
    const assignedFiles = unzipSync(new Uint8Array(assignedBuf));
    const assignedWorkbook = strFromU8(assignedFiles['xl/workbook.xml']!);
    const assignedXmlAll = Object.values(assignedFiles)
      .map((u) => strFromU8(u))
      .join('\n');
    expect(assignedWorkbook).not.toContain('Invoices');
    expect(assignedXmlAll).not.toContain('0909998888');

    // SELF student export & empty WARD/CLUB exports
    const { service: selfSvc, prisma: selfPrisma } = makeDeps();
    const stuUser: AuthenticatedUser = {
      id: 'stu-user',
      role: 'STUDENT',
      roleId: 'role-stu',
      sessionId: 's',
      jti: 'j',
    };
    (selfSvc as unknown as { scope: { resolve: jest.Mock } }).scope.resolve.mockResolvedValueOnce({
      level: 'SELF',
      provinceId: 'prov-1',
      personId: 'p-1',
      studentIds: ['stu-1'],
    });
    const selfBuf = await selfSvc.exportSystem(stuUser, { month: '2026-12' });
    expect(selfBuf.subarray(0, 2).toString('utf8')).toBe('PK');

    (selfSvc as unknown as { scope: { resolve: jest.Mock } }).scope.resolve.mockResolvedValueOnce({
      level: 'WARD',
      provinceId: 'prov-1',
      wardIds: [],
    });
    selfPrisma.rolePermission.findMany.mockResolvedValueOnce([
      { moduleCode: 'students' },
      { moduleCode: 'invoices' },
      { moduleCode: 'belt-history' },
      { moduleCode: 'announcements' },
    ]);
    const wardEmptyBuf = await selfSvc.exportSystem(admin, { month: '2026-12' });
    expect(wardEmptyBuf.subarray(0, 2).toString('utf8')).toBe('PK');
  });
});
