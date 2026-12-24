/**
 * JSON-Schema builders for the enriched OpenAPI contract (plan 9 envelope).
 *
 * @nestjs/swagger only knows about controller DTOs; the runtime responses are
 * dynamically serialized, so the committed contract needs explicit response
 * schemas. These builders compose the shared envelope/pagination/error shapes
 * and the per-entity data schemas registered into components.schemas.
 */

export type JsonSchema = Record<string, unknown>;

/** The uniform success envelope: {"code": <http status>, "message", "data"}. */
export function envelopeOf(data: JsonSchema): JsonSchema {
  return {
    type: 'object',
    required: ['code', 'message', 'data'],
    properties: {
      code: {
        type: 'integer',
        description: 'HTTP status code mirrored in the body.',
        example: 200,
      },
      message: { type: 'string', description: 'Human-readable status message.', example: 'OK' },
      data,
    },
  };
}

/** The uniform error envelope: data is normally null (400 CAPTCHA / 423 lock carry structured challenge/lock metadata). */
export function envelopeError(): JsonSchema {
  return {
    type: 'object',
    required: ['code', 'message', 'data'],
    properties: {
      code: {
        type: 'integer',
        description: 'HTTP status code mirrored in the body.',
        example: 400,
      },
      message: {
        type: 'string',
        description:
          'Short, generic user-facing error description (validation details are joined into this message; internals stay in the server log).',
        example: 'Bad request',
      },
      data: {
        type: 'object',
        nullable: true,
        description:
          'Normally null on errors; auth CAPTCHA (400) and lockout (423) responses return structured challenge/countdown metadata.',
        example: null,
      },
    },
  };
}

/** {items, total, page, limit} — the pagination shape every list returns. */
export function paginated(items: JsonSchema): JsonSchema {
  return {
    type: 'object',
    required: ['items', 'total', 'page', 'limit'],
    properties: {
      items: { type: 'array', items },
      total: {
        type: 'integer',
        description: 'Total rows matching the query across all pages.',
        example: 42,
      },
      page: { type: 'integer', description: 'Current 1-based page.', example: 1 },
      limit: {
        type: 'integer',
        description: 'Page size actually applied (capped at 100).',
        example: 20,
      },
    },
  };
}

const str = (description: string, example: unknown): JsonSchema => ({
  type: 'string',
  description,
  example,
});
const int = (description: string, example: unknown): JsonSchema => ({
  type: 'integer',
  description,
  example,
});
const bool = (description: string, example: unknown): JsonSchema => ({
  type: 'boolean',
  description,
  example,
});
const nullableStr = (description: string, example: unknown): JsonSchema => ({
  type: 'string',
  nullable: true,
  description,
  example,
});
const dateStr = (description: string, example: unknown): JsonSchema => ({
  type: 'string',
  format: 'date',
  description,
  example,
});
const dateTimeStr = (description: string, example: unknown): JsonSchema => ({
  type: 'string',
  format: 'date-time',
  description,
  example,
});
const nullableDateTime = (description: string, example: unknown): JsonSchema => ({
  type: 'string',
  format: 'date-time',
  nullable: true,
  description,
  example,
});
const nullableInt = (description: string, example: unknown): JsonSchema => ({
  type: 'integer',
  nullable: true,
  description,
  example,
});
const enumOf = (description: string, values: readonly string[], example: string) => ({
  type: 'string',
  enum: [...values],
  description,
  example,
});

export { str, int, bool, nullableStr, dateStr, dateTimeStr, nullableDateTime, nullableInt, enumOf };

const vnd = (description: string, example: number) => int(`${description} (VND integer).`, example);
export { vnd };

/** A serialized student profile; field availability varies by role (see serializer). */
export const StudentSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'fullName', 'dob', 'gender', 'status', 'joinedAt'],
  properties: {
    id: str('StudentProfile id (UUID).', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    studentCode: nullableStr('Server-generated read-only business code.', 'VS-A7K2M9Q4'),
    fullName: str('Full name.', 'Võ Văn Thảo'),
    dob: dateStr('Date of birth.', '2008-05-14'),
    gender: enumOf('Recorded gender.', ['MALE', 'FEMALE', 'OTHER'], 'MALE'),
    currentBeltRankId: nullableInt(
      'BeltRank id the student currently holds; null when unranked.',
      2,
    ),
    status: enumOf('Lifecycle status.', ['PENDING', 'ACTIVE', 'PAUSED', 'LEFT'], 'ACTIVE'),
    joinedAt: dateTimeStr('When the profile was created.', '2026-09-01T00:00:00.000Z'),
    clubId: nullableStr('Primary club UUID.', '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    provinceId: nullableStr('Owning province UUID.', '6f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    personId: nullableStr(
      'Linked Person UUID. Hidden from instructors.',
      '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
    ),
    email: nullableStr(
      'Optional contact email. Hidden from instructors.',
      'thao.vovan@example.com',
    ),
    phone: nullableStr(
      'Contact phone. Hidden from instructors; present for admin/master/student/parent views.',
      '0901234567',
    ),
    address: nullableStr('Home address. Hidden from instructors.', '12 Nguyễn Trãi, Q.1, TP.HCM'),
    parentName: nullableStr(
      'Parent/guardian full name (required when age < 18). Hidden from instructors.',
      'Võ Văn Bảo',
    ),
    parentPhone: nullableStr(
      'Parent/guardian phone (required when age < 18). Hidden from instructors.',
      '0909876543',
    ),
    emergencyContactName: nullableStr(
      'Emergency contact person. Hidden from instructors.',
      'Võ Văn Bảo',
    ),
    emergencyContactPhone: nullableStr(
      'Emergency contact phone. Hidden from instructors.',
      '0909876543',
    ),
    medicalNotes: nullableStr(
      'Medical notes; visible to every role for safety.',
      'Mild asthma; inhaler in gym bag',
    ),
    hasLinkedAccount: bool(
      'Whether the profile is linked to a loginable STUDENT account. Absent on instructor views.',
      true,
    ),
    inviteCode: str(
      'Single-use parent invite code; returned only by student creation and invite regeneration.',
      'K7M2PQ4X',
    ),
  },
};

export const ScheduleSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'weekday', 'startTime', 'endTime', 'effectiveFrom'],
  properties: {
    id: str('Schedule id (UUID).', 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
    weekday: int('Day of week, 0 = Sunday .. 6 = Saturday.', 2),
    startTime: str('Start time HH:MM (24h).', '18:00'),
    endTime: str('End time HH:MM (24h).', '19:30'),
    effectiveFrom: dateStr('First date the slot applies.', '2026-09-01'),
    effectiveTo: dateStr('Last date the slot applies; null when open-ended.', '2026-12-31'),
  },
};

export const ClassSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'name', 'instructorId', 'status', 'createdAt', 'updatedAt', 'schedules'],
  properties: {
    id: str('Class id (UUID).', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    name: str('Class name.', 'Cơ bản A1 — Thứ 3/5'),
    clubId: nullableStr('Owning club UUID.', '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    clubName: nullableStr('Owning club name.', 'CLB Vovinam Tao Đàn'),
    wardId: nullableStr('Ward UUID of the owning club.', '6f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    provinceId: nullableStr(
      'Province UUID of the owning club.',
      '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
    ),
    instructorId: str(
      'User id of the assigned instructor.',
      '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
    ),
    instructorName: nullableStr('Assigned instructor full name.', 'Trần Quốc Bảo'),
    instructorProfileId: nullableStr(
      'Instructor profile UUID.',
      '4f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
    ),
    defaultVenueId: nullableStr(
      'Default training venue UUID.',
      '3f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
    ),
    venueId: nullableStr('Alias of defaultVenueId.', '3f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    venueName: nullableStr('Default venue name.', 'Sân tập Q.1'),
    location: nullableStr('Training location.', 'Sân A — CLB Q.1'),
    capacity: nullableInt('Maximum number of simultaneously active enrollments.', 30),
    defaultTuition: nullableInt('Default monthly tuition (VND).', 400000),
    scheduleSlots: {
      type: 'array',
      nullable: true,
      description: 'R3 per-class weekly schedule slots used by club sync-schedules.',
      items: {
        type: 'object',
        required: ['weekday', 'startTime', 'endTime'],
        properties: {
          weekday: int('Weekday 0..6.', 2),
          startTime: str('Start time HH:mm.', '18:00'),
          endTime: str('End time HH:mm.', '19:30'),
        },
      },
    },
    status: enumOf('Lifecycle status.', ['ACTIVE', 'PAUSED', 'ARCHIVED'], 'ACTIVE'),
    createdAt: dateTimeStr('Created at.', '2026-09-01T00:00:00.000Z'),
    updatedAt: dateTimeStr('Last update.', '2026-09-10T00:00:00.000Z'),
    schedules: { type: 'array', items: { $ref: '#/components/schemas/ClassScheduleResponse' } },
    activeEnrollmentCount: int(
      'Currently active enrollments; present on the class detail endpoint only.',
      24,
    ),
  },
};

export const EnrollmentSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'studentId',
    'student',
    'classId',
    'className',
    'classStatus',
    'joinedOn',
    'enrolledAt',
    'status',
  ],
  properties: {
    id: str('Enrollment id (UUID).', 'a1b2c3d4-2222-4bad-9bdd-2b0d7b3dcb6d'),
    studentId: str('StudentProfile id.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    student: { $ref: '#/components/schemas/StudentProfileResponse' },
    classId: str('Class id.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: str('Class name (denormalized for convenience).', 'Cơ bản A1 — Thứ 3/5'),
    classStatus: enumOf('Class status.', ['ACTIVE', 'PAUSED', 'ARCHIVED'], 'ACTIVE'),
    clubId: nullableStr('Club UUID.', '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    clubName: nullableStr('Club name.', 'CLB Vovinam Tao Đàn'),
    joinedOn: dateStr('Enrollment start calendar date (YYYY-MM-DD).', '2026-09-02'),
    leftOn: nullableStr('Enrollment end calendar date (exclusive); null while active.', null),
    enrolledAt: dateTimeStr('Enrollment timestamp.', '2026-09-02T00:00:00.000Z'),
    leftAt: nullableDateTime('When the student left (soft leave); null while enrolled.', null),
    status: enumOf(
      'Derived enrollment status.',
      ['UPCOMING', 'ACTIVE', 'LEFT', 'CANCELLED'],
      'ACTIVE',
    ),
    cancelledAt: nullableDateTime(
      'Cancellation timestamp if unused future enrollment was cancelled.',
      null,
    ),
    cancelledBy: nullableStr('User id who cancelled the enrollment.', null),
    cancellationReason: nullableStr('Cancellation reason.', null),
  },
};

export const AttendanceEntrySchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'scheduleId',
    'classId',
    'className',
    'sessionDate',
    'startTime',
    'endTime',
    'sessionStatus',
    'studentId',
    'studentName',
    'enrollmentId',
    'status',
  ],
  properties: {
    id: str('AttendanceEntry UUID.', 'c3d4e5f6-4444-4bad-9bdd-2b0d7b3dcb6d'),
    scheduleId: str('TrainingSchedule UUID.', 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
    classId: str('Class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: str('Class name.', 'Cơ bản A1 — Thứ 3/5'),
    clubId: nullableStr('Club UUID.', '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    clubName: nullableStr('Club name.', 'CLB Vovinam Tao Đàn'),
    sessionDate: dateStr('Training session date YYYY-MM-DD.', '2026-09-22'),
    startTime: str('Local Vietnam start time HH:mm.', '18:00'),
    endTime: str('Local Vietnam end time HH:mm.', '19:30'),
    sessionStatus: enumOf('Session lock state.', ['OPEN', 'CLOSED'], 'OPEN'),
    studentId: str('StudentProfile UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    studentCode: nullableStr('Student business code.', 'VS-A7K2M9Q4'),
    studentName: str('Student full name.', 'Võ Văn Thảo'),
    fullName: str('Student full name alias.', 'Võ Văn Thảo'),
    enrollmentId: str('Covering Enrollment UUID.', 'a1b2c3d4-2222-4bad-9bdd-2b0d7b3dcb6d'),
    status: enumOf(
      'Attendance status.',
      ['UNMARKED', 'PRESENT', 'LATE', 'ABSENT', 'EXCUSED'],
      'PRESENT',
    ),
    note: nullableStr('Optional note.', 'On time'),
    confirmedAt: nullableDateTime('Confirmation timestamp.', '2026-09-22T11:05:00.000Z'),
    confirmedBy: nullableStr('Confirmer user UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    confirmedByName: nullableStr('Confirmer display name.', 'Trần Quốc Bảo'),
  },
};

export const AttendanceChangeSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'scheduleId',
    'studentId',
    'action',
    'beforeStatus',
    'afterStatus',
    'reason',
    'actorId',
    'actorName',
    'createdAt',
  ],
  properties: {
    id: str('AttendanceChange UUID.', 'e3d4e5f6-4444-4bad-9bdd-2b0d7b3dcb6d'),
    scheduleId: str('TrainingSchedule UUID.', 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
    studentId: str('StudentProfile UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    action: enumOf('Audit action kind.', ['UNDO', 'CORRECTION'], 'CORRECTION'),
    beforeStatus: enumOf(
      'Previous attendance status.',
      ['UNMARKED', 'PRESENT', 'LATE', 'ABSENT', 'EXCUSED'],
      'ABSENT',
    ),
    afterStatus: enumOf(
      'New attendance status.',
      ['UNMARKED', 'PRESENT', 'LATE', 'ABSENT', 'EXCUSED'],
      'EXCUSED',
    ),
    reason: str('Mandatory reason for the change.', 'Approved medical leave'),
    actorId: str('Actor user UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    actorName: str('Actor display name at change time.', 'Trần Quốc Bảo'),
    unlockRequestId: nullableStr('Linked unlock request UUID when post-unlock.', null),
    createdAt: dateTimeStr('Change timestamp.', '2026-09-22T13:00:00.000Z'),
  },
};

export const AttendanceUnlockRequestSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'scheduleId', 'requestedBy', 'reason', 'status', 'createdAt'],
  properties: {
    id: str('Unlock request UUID.', 'f3d4e5f6-4444-4bad-9bdd-2b0d7b3dcb6d'),
    scheduleId: str('TrainingSchedule UUID.', 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
    requestedBy: str('Requester user UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    requestedByName: nullableStr('Requester display name.', 'Trần Quốc Bảo'),
    reason: str('Unlock request reason.', 'Missed late arrival after closing'),
    status: enumOf('Review state.', ['PENDING', 'APPROVED', 'REJECTED'], 'PENDING'),
    reviewedBy: nullableStr('Reviewer user UUID.', null),
    reviewedByName: nullableStr('Reviewer display name.', null),
    reviewedAt: nullableDateTime('Review timestamp.', null),
    reviewReason: nullableStr('Review decision reason.', null),
    createdAt: dateTimeStr('Created at.', '2026-09-22T13:00:00.000Z'),
  },
};

export const AttendanceWorkflowSessionSchema: JsonSchema = {
  type: 'object',
  required: [
    'scheduleId',
    'classId',
    'className',
    'instructorId',
    'venueId',
    'venueName',
    'sessionDate',
    'startTime',
    'endTime',
    'startsAt',
    'endsAt',
    'scheduleStatus',
    'sessionStatus',
  ],
  properties: {
    scheduleId: str('TrainingSchedule UUID.', 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
    classId: str('Class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: str('Class name.', 'Cơ bản A1 — Thứ 3/5'),
    clubId: nullableStr('Club UUID.', '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    clubName: nullableStr('Club name.', 'CLB Vovinam Tao Đàn'),
    instructorId: str('Instructor user UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    instructorName: nullableStr('Instructor display name.', 'Trần Quốc Bảo'),
    venueId: str('Venue UUID.', '4a0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    venueName: str('Venue name.', 'Sân tập Q.1'),
    sessionDate: dateStr('Session date YYYY-MM-DD.', '2026-09-22'),
    startTime: str('Start time HH:mm.', '18:00'),
    endTime: str('End time HH:mm.', '19:30'),
    startsAt: dateTimeStr('UTC start timestamp.', '2026-09-22T11:00:00.000Z'),
    endsAt: dateTimeStr('UTC end timestamp.', '2026-09-22T12:30:00.000Z'),
    scheduleStatus: enumOf('Schedule state.', ['SCHEDULED', 'COMPLETED', 'CANCELLED'], 'SCHEDULED'),
    sessionStatus: enumOf('Attendance session state.', ['OPEN', 'CLOSED'], 'OPEN'),
    closedAt: nullableDateTime('Closed timestamp.', null),
    closedBy: nullableStr('User UUID who closed the session.', null),
    unlockedAt: nullableDateTime('Last unlock timestamp.', null),
    unlockedBy: nullableStr('User UUID who unlocked the session.', null),
    unlockRequestId: nullableStr('Latest unlock request UUID.', null),
    pendingUnlockRequest: {
      allOf: [{ $ref: '#/components/schemas/AttendanceUnlockRequestResponse' }],
      nullable: true,
    },
    entryCount: int('Number of persisted attendance entries.', 12),
  },
};

export const AttendanceWorkflowRosterSchema: JsonSchema = {
  type: 'object',
  required: ['scheduleId', 'classId', 'sessionStatus', 'summary', 'roster', 'changes'],
  properties: {
    ...(AttendanceWorkflowSessionSchema.properties as JsonSchema),
    summary: {
      type: 'object',
      required: ['totalEligible', 'UNMARKED', 'PRESENT', 'LATE', 'ABSENT', 'EXCUSED'],
      properties: {
        totalEligible: int('Total enrolled students eligible on sessionDate.', 15),
        UNMARKED: int('Unmarked students.', 3),
        PRESENT: int('Present students.', 10),
        LATE: int('Late students.', 1),
        ABSENT: int('Absent students.', 0),
        EXCUSED: int('Excused students.', 1),
      },
    },
    roster: {
      type: 'array',
      items: {
        type: 'object',
        required: ['enrollmentId', 'studentId', 'fullName', 'status', 'hasApprovedLeave'],
        properties: {
          entryId: nullableStr('Existing AttendanceEntry UUID (null if UNMARKED).', null),
          enrollmentId: str('Covering Enrollment UUID.', 'a1b2c3d4-2222-4bad-9bdd-2b0d7b3dcb6d'),
          studentId: str('StudentProfile UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
          studentCode: nullableStr('Student code.', 'VS-A7K2M9Q4'),
          fullName: str('Student full name.', 'Võ Văn Thảo'),
          status: enumOf(
            'Current entry status.',
            ['UNMARKED', 'PRESENT', 'LATE', 'ABSENT', 'EXCUSED'],
            'PRESENT',
          ),
          note: nullableStr('Entry note.', null),
          confirmedAt: nullableDateTime('Confirmed at.', null),
          confirmedBy: nullableStr('Confirmer user UUID.', null),
          confirmedByName: nullableStr('Confirmer display name.', null),
          hasApprovedLeave: bool('True when an APPROVED leave exists for this schedule.', false),
          leaveStatus: nullableStr('Active leave status (PENDING|APPROVED|null).', null),
          leaveId: nullableStr('Active leave request UUID.', null),
        },
      },
    },
    changes: {
      type: 'array',
      items: { $ref: '#/components/schemas/AttendanceChangeResponse' },
    },
  },
};

export const BeltRankSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'code', 'name', 'rankGroup', 'orderIndex', 'level', 'isActive', 'status'],
  properties: {
    id: int('BeltRank id.', 2),
    code: str('Club code.', 'VANG_1'),
    name: str('Display name.', 'Vai đai vàng đệ nhất'),
    rankGroup: enumOf('Rank group.', ['LAM', 'VANG', 'DO', 'HUYEN'], 'VANG'),
    orderIndex: int('Global ordering; promotion always targets a higher order.', 4),
    level: int('Alias of orderIndex (BA level).', 4),
    color: nullableStr('Display color label or hex code.', '#FFD700'),
    description: nullableStr('Rank curriculum description.', 'Võ sinh trung cấp đai vàng'),
    isActive: bool('Deactivated ranks cannot be exam/proposal targets.', true),
    status: enumOf('Activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
  },
};

export const BeltExamSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'code',
    'title',
    'examDate',
    'targetRankId',
    'rankId',
    'targetRank',
    'feeAmount',
    'fee',
    'registrationDeadline',
    'status',
    'approvalStatus',
    'resultsLocked',
    'version',
  ],
  properties: {
    id: str('Exam id (UUID).', 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d'),
    code: str('Exam code.', 'EXAM-2026-03'),
    title: str('Exam title.', 'Kỳ thi thăng đai vàng — tháng 3'),
    examDate: dateStr('Exam date.', '2026-03-28'),
    startTime: nullableStr('Exam start time HH:mm (VN).', '08:00'),
    location: nullableStr('Exam venue.', 'Nhà thi đấu Q.1'),
    targetRankId: int('Target BeltRank id.', 4),
    rankId: int('Alias of targetRankId.', 4),
    targetRank: {
      type: 'object',
      required: ['code', 'name'],
      properties: {
        id: int('Target rank id.', 4),
        code: str('Target rank code.', 'VANG_1'),
        name: str('Target rank name.', 'Vai đai vàng đệ nhất'),
        orderIndex: int('Target rank orderIndex.', 4),
      },
    },
    feeAmount: vnd('Exam fee', 150000),
    fee: vnd('Alias of feeAmount', 150000),
    capacity: nullableInt('Maximum active registrations/candidates; null when unbounded.', 40),
    registrationDeadline: dateTimeStr(
      'Registration cutoff; later registrations are rejected.',
      '2026-03-20T00:00:00.000Z',
    ),
    status: enumOf('Lifecycle.', ['DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED'], 'OPEN'),
    approvalStatus: enumOf(
      'v20 exam approval state.',
      ['PENDING', 'APPROVED', 'REJECTED'],
      'APPROVED',
    ),
    provinceId: nullableStr('Organizing province UUID.', null),
    wardId: nullableStr('Organizing ward UUID.', null),
    hostClubId: nullableStr('Host club UUID.', null),
    examScope: nullableStr('Exam scope (PROVINCE|WARD|CLUB).', 'WARD'),
    rankRange: nullableStr('Textual rank range.', 'LAM_1..VANG_3'),
    examinerIds: {
      type: 'array',
      description: 'Assigned examiner user UUIDs.',
      items: { type: 'string' },
    },
    createdBy: nullableStr('Creator user UUID.', null),
    reviewedBy: nullableStr('Reviewer user UUID.', null),
    reviewedName: nullableStr('Reviewer display name.', null),
    reviewedRole: nullableStr('Reviewer role code.', null),
    reviewedAt: nullableDateTime('Approval/rejection timestamp.', null),
    reviewReason: nullableStr('Approval/rejection reason.', null),
    completedAt: nullableDateTime('Exam completion timestamp.', null),
    completedBy: nullableStr('User UUID who completed the exam.', null),
    resultsLocked: bool('True once exam results are locked.', false),
    resultsLockedAt: nullableDateTime('Lock timestamp.', null),
    resultsLockedBy: nullableStr('User UUID who locked results.', null),
    resultsUnlockedAt: nullableDateTime('Unlock timestamp.', null),
    resultsUnlockedBy: nullableStr('ADMIN user UUID who unlocked results.', null),
    resultsUnlockReason: nullableStr('Mandatory reason for unlocking results.', null),
    version: int('Optimistic-lock version.', 1),
    registeredCount: int(
      'Active (non-cancelled) v3 registrations; present on the detail endpoint only.',
      12,
    ),
    candidateCount: int(
      'Active (non-rejected) v20 exam candidates; present on the detail endpoint only.',
      18,
    ),
    createdAt: dateTimeStr('Created at.', '2026-03-01T00:00:00.000Z'),
    updatedAt: dateTimeStr('Updated at.', '2026-03-01T00:00:00.000Z'),
  },
};

export const ExamCandidateSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'examId', 'studentId', 'studentName', 'isGuest', 'approvalStatus', 'createdAt'],
  properties: {
    id: str('ExamCandidate UUID.', 'e1b2c3d4-5555-4bad-9bdd-2b0d7b3dcb6d'),
    examId: str('BeltExam UUID.', 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d'),
    studentId: str('StudentProfile UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    studentCode: nullableStr('Student business code.', 'VS-A7K2M9Q4'),
    studentName: str('Student full name.', 'Võ Văn Thảo'),
    clubId: nullableStr('Candidate Club UUID.', null),
    sourceWardId: nullableStr('Guest candidate source Ward UUID.', null),
    isGuest: bool('True when candidate originates from another ward.', false),
    targetRankId: nullableInt('Target BeltRank id.', 4),
    fee: nullableInt('Exam fee in VND.', 150000),
    invoiceId: nullableStr('Generated EXAM_FEE Invoice UUID.', null),
    feeSentAt: nullableDateTime('Timestamp when fee invoice was sent.', null),
    approvalStatus: enumOf(
      'Candidate approval state.',
      ['PENDING', 'APPROVED', 'REJECTED'],
      'APPROVED',
    ),
    approvedBy: nullableStr('Reviewer user UUID.', null),
    approvedAt: nullableDateTime('Approval/rejection timestamp.', null),
    rejectReason: nullableStr('Rejection reason.', null),
    createdBy: nullableStr('Creator user UUID.', null),
    createdAt: dateTimeStr('Created at.', '2026-03-01T00:00:00.000Z'),
  },
};

export const ExamResultSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'examId',
    'studentId',
    'studentName',
    'classId',
    'className',
    'quyenScore',
    'theoryFitnessScore',
    'basicScore',
    'sparringScore',
    'totalScore',
    'status',
    'version',
    'createdAt',
  ],
  properties: {
    id: str('ExamResult UUID.', 'f1b2c3d4-6666-4bad-9bdd-2b0d7b3dcb6d'),
    examId: str('BeltExam UUID.', 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d'),
    examCode: str('Exam code.', 'EXAM-2026-03'),
    examTitle: str('Exam title.', 'Kỳ thi thăng đai vàng — tháng 3'),
    examDate: dateStr('Exam date.', '2026-03-28'),
    studentId: str('StudentProfile UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    studentCode: nullableStr('Student business code.', 'VS-A7K2M9Q4'),
    studentName: str('Student full name.', 'Võ Văn Thảo'),
    classId: str('Class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: str('Class name.', 'Cơ bản A1'),
    proposalId: nullableStr('Optional linked PromotionProposal UUID.', null),
    quyenScore: { type: 'number', description: 'Quyen score (>= 0).', example: 8.5 },
    theoryFitnessScore: {
      type: 'number',
      description: 'Theory & fitness score (>= 0).',
      example: 8.0,
    },
    basicScore: { type: 'number', description: 'Basic technique score (>= 0).', example: 8.5 },
    sparringScore: { type: 'number', description: 'Sparring score (>= 0).', example: 7.5 },
    totalScore: {
      type: 'number',
      nullable: true,
      description: 'Service-computed total score.',
      example: 32.5,
    },
    note: nullableStr('Examiner note.', 'Đạt yêu cầu'),
    enteredBy: str('User UUID who entered the scores.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    status: enumOf('Result decision state.', ['PENDING', 'PASS', 'FAIL', 'REJECTED'], 'PENDING'),
    reviewedBy: nullableStr('ADMIN reviewer UUID.', null),
    reviewedName: nullableStr('Reviewer display name.', null),
    reviewedRole: nullableStr('Reviewer role code.', null),
    reviewedAt: nullableDateTime('Decision timestamp.', null),
    reviewReason: nullableStr('Decision reason (mandatory on FAIL/REJECTED).', null),
    beltHistoryId: nullableStr('Created BeltHistory UUID on PASS.', null),
    version: int('Optimistic-lock version.', 1),
    createdAt: dateTimeStr('Created at.', '2026-03-28T10:00:00.000Z'),
  },
};

export const BeltHistorySchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'studentId',
    'studentName',
    'rankId',
    'rank',
    'awardedOn',
    'awardedBy',
    'createdAt',
  ],
  properties: {
    id: str('BeltHistory UUID.', 'a9b8c7d6-7777-4bad-9bdd-2b0d7b3dcb6d'),
    studentId: str('StudentProfile UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    studentCode: nullableStr('Student business code.', 'VS-A7K2M9Q4'),
    studentName: str('Student full name.', 'Võ Văn Thảo'),
    rankId: int('Awarded BeltRank id.', 4),
    rank: {
      type: 'object',
      required: ['id', 'code', 'name', 'rankGroup', 'orderIndex'],
      properties: {
        id: int('BeltRank id.', 4),
        code: str('Rank code.', 'VANG_1'),
        name: str('Rank name.', 'Vai đai vàng đệ nhất'),
        rankGroup: enumOf('Rank group.', ['LAM', 'VANG', 'DO', 'HUYEN'], 'VANG'),
        orderIndex: int('Rank orderIndex.', 4),
      },
    },
    examResultId: nullableStr(
      'Originating ExamResult UUID.',
      'f1b2c3d4-6666-4bad-9bdd-2b0d7b3dcb6d',
    ),
    classId: nullableStr('Class UUID from ExamResult.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: nullableStr('Class name.', 'Cơ bản A1'),
    awardedOn: dateStr('Exam/award date.', '2026-03-28'),
    awardedBy: str('ADMIN user UUID who approved PASS.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    awardedByName: str('Awarder display name.', 'Quản trị viên'),
    note: nullableStr('Promotion note.', null),
    createdAt: dateTimeStr('Created at.', '2026-03-29T01:00:00.000Z'),
  },
};

export const InvoiceItemSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'description', 'quantity', 'unitAmount', 'amount'],
  properties: {
    id: str('Item id (UUID).', 'e5f6a7b8-6666-4bad-9bdd-2b0d7b3dcb6d'),
    description: str('Line description.', 'Tuition 9/2026 — Cơ bản A1'),
    quantity: int('Quantity.', 1),
    unitAmount: vnd('Unit price', 400000),
    amount: vnd('Line total = quantity × unitAmount', 400000),
  },
};

export const InvoiceSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'invoiceNo',
    'code',
    'studentId',
    'type',
    'subtotal',
    'discount',
    'total',
    'amount',
    'status',
    'dueDate',
    'issuedAt',
  ],
  properties: {
    id: str('Invoice id (UUID).', 'f47ac10b-58cc-4372-a567-0e02b2c3d479'),
    invoiceNo: str('Sequential human code INV-<year>-NNNN.', 'INV-2026-0007'),
    code: str('BA alias of invoiceNo.', 'INV-2026-0007'),
    studentId: str('StudentProfile id billed.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    studentName: nullableStr('Billed student full name.', 'Võ Văn Thảo'),
    studentCode: nullableStr('Billed student business code.', 'VS-A7K2M9Q4'),
    type: enumOf(
      'Invoice type.',
      ['TUITION', 'EXAM_FEE', 'UNIFORM', 'INSURANCE', 'CLUB_FUND', 'OTHER'],
      'TUITION',
    ),
    title: nullableStr('Optional fee title (for other fees).', 'Đồng phục Vovinam 2026'),
    classId: nullableStr(
      'Class UUID for class-scoped tuition/fees.',
      '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
    ),
    className: nullableStr('Class name.', 'Cơ bản A1 — Thứ 3/5'),
    period: {
      type: 'string',
      format: 'date',
      nullable: true,
      description: 'Month-start billing period YYYY-MM-01.',
      example: '2026-09-01',
    },
    periodMonth: nullableInt('Billing period month (1..12).', 9),
    periodYear: nullableInt('Billing period year.', 2026),
    tuitionRateId: nullableStr('Applied TuitionRate UUID, if any.', null),
    reliefId: nullableStr('Applied approved TuitionRelief UUID, if any.', null),
    reliefPercent: {
      type: 'number',
      description: 'Applied tuition relief percentage (0..100).',
      example: 0,
    },
    baseAmount: vnd('Base rate before override/relief', 400000),
    adjustedBaseAmount: {
      type: 'integer',
      nullable: true,
      description: 'ADMIN-only overridden base amount in VND.',
      example: null,
    },
    priceOverrideReason: nullableStr('Reason for ADMIN base-price override.', null),
    subtotal: vnd('Sum of line items (or effective base)', 400000),
    discount: vnd('Total discount applied (relief + manual/code discount)', 0),
    total: vnd('Amount payable = subtotal − discount', 400000),
    amount: vnd('BA alias of total', 400000),
    status: enumOf(
      'Payment status.',
      ['UNPAID', 'PAID', 'OVERDUE', 'CANCELLED', 'REFUNDED', 'WAIVED'],
      'UNPAID',
    ),
    dueDate: dateTimeStr('Payment due date.', '2026-10-15T00:00:00.000Z'),
    issuedAt: dateTimeStr('Issue timestamp.', '2026-09-25T00:00:00.000Z'),
    issuedBy: str('Issuer user UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    note: nullableStr('Free-text note.', 'Võ phục mới'),
    items: {
      type: 'array',
      description: 'Line items; present on the detail/create/update endpoints.',
      items: { $ref: '#/components/schemas/InvoiceItemResponse' },
    },
  },
};

export const TuitionRateSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'classId', 'className', 'period', 'amount', 'status', 'createdAt'],
  properties: {
    id: str('TuitionRate UUID.', 'a1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
    classId: str('Target class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: str('Target class name.', 'Cơ bản A1 — Thứ 3/5'),
    clubId: nullableStr('Owning club UUID.', '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    clubName: nullableStr('Owning club name.', 'CLB Vovinam Tao Đàn'),
    name: nullableStr('Rate label.', 'Học phí tháng 10/2026'),
    period: dateStr('Normalized month-start period YYYY-MM-01.', '2026-10-01'),
    amount: vnd('Monthly tuition rate', 400000),
    status: enumOf('Rate lifecycle status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
    createdAt: dateTimeStr('Created at.', '2026-09-25T00:00:00.000Z'),
  },
};

export const TuitionReliefSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'studentId',
    'studentName',
    'classId',
    'className',
    'period',
    'reliefType',
    'percent',
    'reason',
    'submittedBy',
    'status',
    'version',
    'createdAt',
  ],
  properties: {
    id: str('TuitionRelief UUID.', 'b1b2c3d4-2222-4bad-9bdd-2b0d7b3dcb6d'),
    studentId: str('StudentProfile UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    studentCode: nullableStr('Student business code.', 'VS-A7K2M9Q4'),
    studentName: str('Student full name.', 'Võ Văn Thảo'),
    classId: str('Class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: str('Class name.', 'Cơ bản A1 — Thứ 3/5'),
    clubId: nullableStr('Owning club UUID.', '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    clubName: nullableStr('Owning club name.', 'CLB Vovinam Tao Đàn'),
    period: dateStr('Normalized month-start period YYYY-MM-01.', '2026-10-01'),
    reliefType: enumOf('Relief kind.', ['REDUCTION', 'EXEMPTION'], 'REDUCTION'),
    percent: { type: 'number', description: 'Relief percentage (0..100).', example: 25 },
    reason: str('Proposal justification.', 'Gia đình chính sách'),
    submittedBy: str('Submitter user UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    submittedByName: nullableStr('Submitter display name.', 'Trần Quốc Bảo'),
    status: enumOf('Review status.', ['PENDING', 'APPROVED', 'REJECTED'], 'PENDING'),
    reviewedBy: nullableStr('Reviewer user UUID.', null),
    reviewedName: nullableStr('Reviewer display name.', null),
    reviewedRole: nullableStr('Reviewer role code.', null),
    reviewedAt: nullableDateTime('Review timestamp.', null),
    reviewReason: nullableStr('Review decision note or rejection reason.', null),
    version: int('Optimistic-lock version.', 1),
    createdAt: dateTimeStr('Created at.', '2026-09-25T00:00:00.000Z'),
  },
};

export const InvoiceBatchResultSchema: JsonSchema = {
  type: 'object',
  required: [
    'classId',
    'period',
    'dueDate',
    'createdCount',
    'waivedCount',
    'skippedExistingCount',
    'skippedBeltExemptCount',
    'skippedOtherCount',
    'created',
    'skipped',
  ],
  properties: {
    classId: str('Target class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    period: dateStr('Normalized month-start period YYYY-MM-01.', '2026-10-01'),
    dueDate: dateStr('Due date YYYY-MM-DD.', '2026-10-10'),
    createdCount: int('Number of invoices created (including WAIVED).', 12),
    waivedCount: int('Number of 0-VND invoices auto-settled as WAIVED.', 1),
    skippedExistingCount: int('Students skipped because an invoice already existed.', 2),
    skippedBeltExemptCount: int('Students skipped by configurable belt-rank exemption.', 1),
    skippedOtherCount: int('Students skipped due to inactive status or missing enrollment.', 0),
    created: { type: 'array', items: { $ref: '#/components/schemas/InvoiceResponse' } },
    skipped: {
      type: 'array',
      items: {
        type: 'object',
        required: ['studentId', 'reason'],
        properties: {
          studentId: str('Skipped student UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
          reason: str('Skip reason code.', 'belt_rank_exempt'),
        },
      },
    },
  },
};

export const OtherFeesResultSchema: JsonSchema = {
  type: 'object',
  required: ['createdCount', 'totalAmount', 'items'],
  properties: {
    createdCount: int('Number of other-fee invoices created.', 15),
    totalAmount: vnd('Sum of created invoice amounts', 5250000),
    items: { type: 'array', items: { $ref: '#/components/schemas/InvoiceResponse' } },
  },
};

export const PaymentSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'invoiceId', 'orderRef', 'gateway', 'amount', 'status'],
  properties: {
    id: str('PaymentTransaction id (UUID).', 'a7b8c9d0-7777-4bad-9bdd-2b0d7b3dcb6d'),
    invoiceId: str('Invoice the payment belongs to.', 'f47ac10b-58cc-4372-a567-0e02b2c3d479'),
    orderRef: str(
      'Transfer content reference (VV + 8 chars); the webhook reconciles on it.',
      'VVAB23CDE4',
    ),
    gateway: enumOf(
      'Settlement channel.',
      ['BANK_TRANSFER', 'PAYOS', 'SEPAY', 'CASH'],
      'BANK_TRANSFER',
    ),
    amount: vnd('Transferred amount', 400000),
    status: enumOf(
      'Payment state.',
      ['PENDING', 'SUCCESS', 'FAILED', 'DISPUTED', 'REFUNDED'],
      'SUCCESS',
    ),
    paidAt: dateTimeStr(
      'When the payment succeeded; null while pending.',
      '2026-09-25T01:00:00.000Z',
    ),
    expiresAt: dateTimeStr(
      'QR expiry (30 minutes); settlement can still arrive later.',
      '2026-09-25T01:30:00.000Z',
    ),
    note: nullableStr('Cash note or gateway mismatch detail.', 'Cash at dojo, receipt #014'),
  },
};

export const DiscountCodeSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'code', 'validFrom', 'validUntil', 'isActive'],
  properties: {
    id: str('DiscountCode id (UUID).', 'b8c9d0e1-8888-4bad-9bdd-2b0d7b3dcb6d'),
    code: str('Code (uppercase).', 'TET2026'),
    description: nullableStr('Internal description.', 'Tết promotion for tuition'),
    percentOff: int('Percent discount when the code is percent-based.', 10),
    amountOff: vnd('Fixed discount when the code is amount-based', 50000),
    validFrom: dateTimeStr('First valid moment.', '2026-01-01T00:00:00.000Z'),
    validUntil: dateTimeStr('Last valid moment.', '2026-02-28T23:59:59.000Z'),
    isActive: bool('Inactive codes are refused at invoice time.', true),
  },
};

export const NotificationSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'channel', 'templateCode', 'eventCode', 'status', 'isRead', 'createdAt'],
  properties: {
    id: str('Notification id (UUID).', 'c9d0e1f2-9999-4bad-9bdd-2b0d7b3dcb6d'),
    channel: enumOf('Delivery channel.', ['INAPP', 'EMAIL', 'ZNS', 'SMS'], 'INAPP'),
    templateCode: str('Template code, e.g. ANNOUNCEMENT or invoice_issued.', 'ANNOUNCEMENT'),
    eventCode: str('Logical event code.', 'ANNOUNCEMENT'),
    title: nullableStr('Optional notification title.', 'Nghỉ lễ 2/9'),
    body: nullableStr('Optional notification body.', 'CLB nghỉ các ngày 1-2/9.'),
    announcementId: nullableStr('Related announcement UUID when applicable.', null),
    workflowModule: nullableStr('Deep-link target module.', 'announcements'),
    workflowRecordId: nullableStr('Deep-link target record UUID.', null),
    payload: {
      type: 'object',
      description: 'Template payload; render the message from this.',
      properties: {
        message: str(
          'Human-readable message.',
          'Invoice INV-2026-0007 (TUITION) issued — total 400000 VND, due 2026-10-15',
        ),
      },
    },
    status: enumOf('Outbox status.', ['QUEUED', 'SENDING', 'SENT', 'FAILED', 'SKIPPED'], 'SENT'),
    readAt: nullableDateTime('When the user marked it read; null while unread.', null),
    isRead: bool('Whether the caller has read this notification.', false),
    sentAt: nullableDateTime('When the worker delivered it.', '2026-09-25T01:00:00.000Z'),
    createdAt: dateTimeStr('Created at.', '2026-09-25T00:00:00.000Z'),
  },
};

export const ConsentSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'purpose', 'consentedAt', 'active'],
  properties: {
    id: str('ConsentLog id (UUID).', 'd0e1f2a3-aaaa-4bad-9bdd-2b0d7b3dcb6d'),
    purpose: enumOf(
      'Consent purpose.',
      ['DATA_PROCESSING', 'MEDIA_USAGE', 'MARKETING_NOTICE'],
      'MEDIA_USAGE',
    ),
    consentedByUserId: nullableStr(
      'Acting parent when granted on behalf of a minor; null for self-consent.',
      '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
    ),
    consentedAt: dateTimeStr('Grant timestamp.', '2026-09-25T00:00:00.000Z'),
    revokedAt: nullableDateTime('Revocation timestamp; null while active.', null),
    active: bool('True while not revoked.', true),
    alreadyActive: bool(
      'True when the grant was idempotent (an active grant already existed).',
      false,
    ),
  },
};

export const AnnouncementSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'title',
    'body',
    'audience',
    'status',
    'version',
    'createdBy',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    id: str('Announcement id (UUID).', 'e1f2a3b4-bbbb-4bad-9bdd-2b0d7b3dcb6d'),
    title: str('Title.', 'Nghỉ lễ 2/9'),
    body: str('Body (Markdown/plain text).', 'CLB nghỉ các ngày 1-2/9.'),
    audience: enumOf('Audience.', ['ALL', 'CLASS'], 'CLASS'),
    classId: nullableStr(
      'Target class when audience=CLASS; null when club-wide.',
      '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
    ),
    className: nullableStr('Class name for CLASS announcements.', 'Cơ bản A1 — Thứ 3/5'),
    provinceId: nullableStr('Owning province UUID.', '6f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    status: enumOf('Lifecycle state.', ['DRAFT', 'PUBLISHED'], 'DRAFT'),
    version: int('Optimistic-lock version.', 1),
    createdBy: str('Author user UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    publishedBy: nullableStr('Publisher user UUID once published.', null),
    publishedAt: nullableDateTime('Publication timestamp (null while DRAFT).', null),
    createdAt: dateTimeStr('Created at.', '2026-09-25T00:00:00.000Z'),
    updatedAt: dateTimeStr('Last update.', '2026-09-25T00:00:00.000Z'),
  },
};

export const AnnouncementPublishSchema: JsonSchema = {
  type: 'object',
  required: [...(AnnouncementSchema.required as string[]), 'notificationId', 'recipientCount'],
  properties: {
    ...(AnnouncementSchema.properties as Record<string, JsonSchema>),
    notificationId: str('Created notification UUID.', 'c9d0e1f2-9999-4bad-9bdd-2b0d7b3dcb6d'),
    recipientCount: int('Number of fanned-out notification_recipients rows.', 24),
  },
};

export const SystemSettingSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'provinceId', 'name', 'value', 'status', 'createdAt', 'updatedAt'],
  properties: {
    id: str('SystemSetting UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9b01'),
    provinceId: str('Owning province UUID.', '6f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    name: str('Setting key unique per province.', 'tuition_exempt_min_level'),
    value: {
      description: 'Non-secret JSON value (null, number, boolean, string, object, or array).',
      nullable: true,
    },
    description: nullableStr(
      'Setting description.',
      'Minimum belt orderIndex exempt from batch tuition.',
    ),
    status: enumOf('Lifecycle state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
    updatedBy: nullableStr('Last updater user UUID.', null),
    updatedAt: dateTimeStr('Updated at.', '2026-12-18T00:00:00.000Z'),
    createdAt: dateTimeStr('Created at.', '2026-12-18T00:00:00.000Z'),
  },
};

export const ScopedAuditEntrySchema: JsonSchema = {
  type: 'object',
  required: ['id', 'eventId', 'sequenceId', 'event', 'action', 'success', 'createdAt'],
  properties: {
    id: str('Audit entry event UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9b02'),
    eventId: str('Audit entry event UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9b02'),
    sequenceId: int('Monotonic database sequence id.', 101),
    event: str('Event name.', 'announcement_published'),
    action: str('Action alias.', 'announcement_published'),
    provinceId: nullableStr('Owning province UUID.', '6f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    actorId: nullableStr('Actor user UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    actorName: nullableStr('Actor display name.', 'Nguyễn Minh An'),
    actorRole: nullableStr('Actor role code.', 'ADMIN'),
    entityType: nullableStr('Entity table/resource name.', 'announcements'),
    entityId: nullableStr('Target entity UUID.', 'e1f2a3b4-bbbb-4bad-9bdd-2b0d7b3dcb6d'),
    beforeData: {
      type: 'object',
      nullable: true,
      description: 'Allowlisted pre-mutation snapshot.',
    },
    afterData: {
      type: 'object',
      nullable: true,
      description: 'Allowlisted post-mutation snapshot.',
    },
    scopeSnapshot: {
      type: 'object',
      nullable: true,
      description: 'Unit scope snapshot at mutation time.',
    },
    reason: nullableStr('Optional reason.', null),
    requestId: nullableStr(
      'HTTP X-Request-Id correlation UUID.',
      '123e4567-e89b-42d3-a452-426614174000',
    ),
    success: bool('Outcome flag.', true),
    detail: nullableStr('Summary detail.', 'announcement:e1f2a3b4'),
    createdAt: dateTimeStr('Recorded timestamp.', '2026-12-18T00:00:00.000Z'),
  },
};

export const DashboardSchema: JsonSchema = {
  type: 'object',
  required: ['month', 'scopeLevel', 'kpis', 'upcomingSchedules'],
  properties: {
    month: str('Current Vietnam month YYYY-MM.', '2026-12'),
    scopeLevel: enumOf(
      'Resolved caller scope.',
      ['PROVINCE', 'WARD', 'CLUB', 'ASSIGNED', 'SELF'],
      'PROVINCE',
    ),
    kpis: {
      type: 'object',
      required: [
        'activeClasses',
        'activeStudents',
        'attendanceRate',
        'presentCount',
        'outstandingAmount',
        'cashflowAmount',
        'unpaidInvoiceCount',
        'unreadNotifications',
      ],
      properties: {
        activeClasses: int('Scoped classes count.', 4),
        activeStudents: int('Distinct non-cancelled active students.', 45),
        attendanceRate: { type: 'number', example: 92.5 },
        presentCount: int('Present entries count.', 110),
        outstandingAmount: vnd('Unpaid/overdue tuition amount', 2000000),
        cashflowAmount: vnd('Collected cashflow excluding WAIVED', 8500000),
        unpaidInvoiceCount: int('Unpaid/overdue invoice count.', 5),
        unreadNotifications: int('Caller unread notifications.', 2),
      },
    },
    upcomingSchedules: { type: 'array', items: { type: 'object' } },
  },
};

export const DomainReportSchema: JsonSchema = {
  type: 'object',
  required: ['month', 'scopeLevel', 'summary', 'charts'],
  properties: {
    month: str('Report month YYYY-MM.', '2026-12'),
    scopeLevel: enumOf(
      'Resolved caller scope.',
      ['PROVINCE', 'WARD', 'CLUB', 'ASSIGNED', 'SELF'],
      'PROVINCE',
    ),
    summary: { type: 'object', description: 'Domain-specific KPI summary.' },
    byClass: { type: 'array', items: { type: 'object' } },
    byRank: { type: 'array', items: { type: 'object' } },
    charts: { type: 'object', description: 'Chart series arrays.' },
  },
};

export const ReportChartSchema: JsonSchema = {
  type: 'object',
  required: ['month', 'scopeLevel', 'summary', 'charts'],
  properties: {
    month: str('Report month YYYY-MM.', '2026-12'),
    scopeLevel: enumOf(
      'Resolved caller scope.',
      ['PROVINCE', 'WARD', 'CLUB', 'ASSIGNED', 'SELF'],
      'PROVINCE',
    ),
    summary: { type: 'object', description: 'Domain-specific KPI summary.' },
    charts: { type: 'object', description: 'Chart series arrays.' },
  },
};

export const OverviewReportSchema: JsonSchema = {
  type: 'object',
  required: ['month', 'scopeLevel', 'filters', 'students', 'attendance', 'tuition', 'promotions'],
  properties: {
    month: str('Report month YYYY-MM.', '2026-12'),
    scopeLevel: enumOf(
      'Resolved caller scope.',
      ['PROVINCE', 'WARD', 'CLUB', 'ASSIGNED', 'SELF'],
      'PROVINCE',
    ),
    filters: { type: 'object' },
    students: DomainReportSchema,
    attendance: DomainReportSchema,
    tuition: DomainReportSchema,
    promotions: DomainReportSchema,
  },
};

export const LeaveRequestSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'studentId',
    'studentName',
    'classId',
    'className',
    'sessionDate',
    'reason',
    'status',
    'version',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    id: str('LeaveRequest id (UUID).', 'f2a3b4c5-cccc-4bad-9bdd-2b0d7b3dcb6d'),
    studentId: str('StudentProfile id.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    studentCode: nullableStr('Student code.', 'VS-A7K2M9Q4'),
    studentName: str('Student full name.', 'Võ Văn Thảo'),
    classId: str('Class id.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: str('Class name.', 'Cơ bản A1 — Thứ 3/5'),
    scheduleId: nullableStr(
      'Linked TrainingSchedule UUID.',
      'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d',
    ),
    sessionDate: dateStr('Session date that will be missed.', '2026-09-29'),
    startTime: nullableStr('Local Vietnam start time HH:mm.', '18:00'),
    endTime: nullableStr('Local Vietnam end time HH:mm.', '19:30'),
    reason: str('Reason for the absence.', 'School event in the evening'),
    status: enumOf('Workflow status.', ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'], 'PENDING'),
    version: int('Optimistic-locking version.', 1),
    reviewedByUserId: nullableStr('Reviewer user UUID.', null),
    reviewedName: nullableStr('Reviewer display name.', null),
    reviewedRole: nullableStr('Reviewer role code.', null),
    reviewNote: nullableStr('Reviewer note.', 'Approved'),
    reviewedAt: nullableDateTime('Review timestamp; null while pending.', null),
    createdAt: dateTimeStr('Created at.', '2026-09-25T00:00:00.000Z'),
    updatedAt: dateTimeStr('Updated at.', '2026-09-25T00:00:00.000Z'),
  },
};

export const PromotionProposalSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'studentId',
    'studentName',
    'proposedRankId',
    'rankId',
    'proposedRank',
    'status',
    'version',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    id: str('Proposal id (UUID).', 'a3b4c5d6-dddd-4bad-9bdd-2b0d7b3dcb6d'),
    studentId: str('StudentProfile id.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    studentCode: nullableStr('Student business code.', 'VS-A7K2M9Q4'),
    studentName: str('Student full name.', 'Võ Văn Thảo'),
    classId: nullableStr('Class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: nullableStr('Class name.', 'Cơ bản A1'),
    proposedRankId: int('Proposed BeltRank id.', 4),
    rankId: int('Alias of proposedRankId.', 4),
    proposedRank: {
      type: 'object',
      required: ['code', 'name', 'orderIndex'],
      properties: {
        id: int('BeltRank id.', 4),
        code: str('Proposed rank code.', 'VANG_1'),
        name: str('Proposed rank name.', 'Vai đai vàng đệ nhất'),
        orderIndex: int('Proposed rank order index.', 4),
      },
    },
    note: nullableStr('Proposer note.', 'Consistent training, ready for the exam'),
    reason: nullableStr('Alias of note.', 'Consistent training, ready for the exam'),
    status: enumOf('Workflow status.', ['PENDING', 'APPROVED', 'REJECTED'], 'PENDING'),
    reviewedByUserId: nullableStr('Reviewer user UUID.', null),
    reviewedName: nullableStr('Reviewer display name.', null),
    reviewedRole: nullableStr('Reviewer role code.', null),
    reviewNote: nullableStr('Master decision note.', null),
    reviewReason: nullableStr('Alias of reviewNote.', null),
    reviewedAt: nullableDateTime('Review timestamp; null while pending.', null),
    version: int('Optimistic-lock version.', 1),
    createdAt: dateTimeStr('Created at.', '2026-09-25T00:00:00.000Z'),
    updatedAt: dateTimeStr('Updated at.', '2026-09-25T00:00:00.000Z'),
  },
};

export const EvaluationSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'studentId',
    'studentName',
    'evaluatorId',
    'authorUserId',
    'rating',
    'status',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    id: str('Evaluation id (UUID).', 'b4c5d6e7-eeee-4bad-9bdd-2b0d7b3dcb6d'),
    studentId: str('StudentProfile id.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    studentCode: nullableStr('Student code.', 'VS-A7K2M9Q4'),
    studentName: str('Student full name.', 'Võ Văn Thảo'),
    classId: nullableStr('Class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: nullableStr('Class name.', 'Cơ bản A1 — Thứ 3/5'),
    evaluatorId: str('Evaluator user UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    authorUserId: str('Author user id alias.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    evaluatorName: str('Evaluator display name.', 'Trần Quốc Bảo'),
    period: nullableStr('Month-start evaluation date YYYY-MM-01.', '2026-09-01'),
    periodMonth: nullableInt('Period bucket month (1..12).', 9),
    periodYear: nullableInt('Period bucket year.', 2026),
    rating: { type: 'number', description: 'Rating in 0..10 (numeric(4,2)).', example: 8.5 },
    comment: nullableStr(
      'Comment shown to the student and their parents.',
      'Strong progress on đòn thế',
    ),
    status: enumOf('Lifecycle status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
    createdAt: dateTimeStr('Created at.', '2026-09-25T00:00:00.000Z'),
    updatedAt: dateTimeStr('Updated at.', '2026-09-25T00:00:00.000Z'),
  },
};

export const UserAccountSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'email',
    'role',
    'emailVerified',
    'isActive',
    'status',
    'createdAt',
    'wardIds',
    'managesGlobalRoles',
  ],
  properties: {
    id: str('User id (UUID).', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    email: str('Account email.', 'hlv.hong@example.com'),
    role: str('Effective role code (system or custom dynamic role).', 'INSTRUCTOR'),
    roleId: nullableStr('Linked Role UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a02'),
    roleName: nullableStr('Display name of the linked role.', 'Huấn luyện viên'),
    emailVerified: bool('Whether the email is verified.', true),
    isActive: bool('Deactivated accounts cannot log in.', true),
    status: enumOf('Account activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
    deletedAt: nullableDateTime('Soft-deactivation timestamp; null while active.', null),
    createdAt: dateTimeStr('Created at.', '2026-09-01T00:00:00.000Z'),
    personId: nullableStr('Linked Person identity UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a03'),
    fullName: nullableStr('Display name from linked Person.', 'Nguyen Thi Hong'),
    phone: nullableStr('Normalized phone number from linked Person.', '0901234567'),
    scopeLevel: nullableStr(
      'Hierarchical scope anchor (PROVINCE, WARD, CLUB, ASSIGNED, SELF).',
      'ASSIGNED',
    ),
    provinceId: nullableStr('Owning province UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a04'),
    wardId: nullableStr('Primary assigned ward UUID.', null),
    wardIds: {
      type: 'array',
      description: 'Assigned ward UUIDs (from master_wards or primary wardId).',
      items: { type: 'string', format: 'uuid' },
    },
    clubId: nullableStr('Assigned club UUID.', null),
    managesGlobalRoles: bool('Whether the user may manage global roles and permissions.', false),
  },
};

export const AuditEntrySchema: JsonSchema = {
  type: 'object',
  required: ['id', 'event', 'success', 'createdAt'],
  properties: {
    id: str('AuditLog id (UUID).', 'c5d6e7f8-ffff-4bad-9bdd-2b0d7b3dcb6d'),
    event: str('Event name, e.g. login, user_updated, invoice_created.', 'login'),
    ip: nullableStr('Client IP when recorded.', '203.0.113.7'),
    success: bool('Whether the recorded action succeeded.', true),
    detail: nullableStr('Truncated detail string (≤500 chars).', 'unverified'),
    createdAt: dateTimeStr('Recorded at.', '2026-09-25T00:00:00.000Z'),
  },
};

export const SessionSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'lastActiveAt', 'createdAt'],
  properties: {
    id: str(
      'Session id (UUID); pass to DELETE /auth/sessions/{id}.',
      'd6e7f8a9-0a0a-4bad-9bdd-2b0d7b3dcb6d',
    ),
    ip: nullableStr('Login/last-active IP.', '203.0.113.7'),
    userAgent: nullableStr('Browser user agent.', 'Mozilla/5.0'),
    deviceName: nullableStr('Friendly device label when provided.', 'Pixel 8'),
    lastActiveAt: dateTimeStr('Last activity seen for the session.', '2026-09-25T01:00:00.000Z'),
    createdAt: dateTimeStr('Login time.', '2026-09-24T01:00:00.000Z'),
  },
};

export const PublicUserSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'email', 'role', 'emailVerified', 'createdAt'],
  properties: {
    id: str('User id (UUID).', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    email: str('Account email.', 'thao.vovan@example.com'),
    role: str('Effective role code (system or custom dynamic role).', 'STUDENT'),
    emailVerified: bool('Whether the email is verified.', true),
    createdAt: dateTimeStr('Account created at.', '2026-09-01T00:00:00.000Z'),
  },
};

export const AuthMeSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'email',
    'role',
    'emailVerified',
    'createdAt',
    'wardIds',
    'managesGlobalRoles',
    'permissions',
  ],
  properties: {
    id: str('User id (UUID).', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    email: str('Account email.', 'thao.vovan@example.com'),
    role: str('Effective role code.', 'STUDENT'),
    emailVerified: bool('Whether the email is verified.', true),
    createdAt: dateTimeStr('Account created at.', '2026-09-01T00:00:00.000Z'),
    fullName: nullableStr('Full name from linked Person.', 'Vo Van Thao'),
    phone: nullableStr('Normalized phone number from linked Person.', '0901234567'),
    scopeLevel: nullableStr(
      'Hierarchical scope anchor (PROVINCE, WARD, CLUB, ASSIGNED, SELF).',
      'SELF',
    ),
    provinceId: nullableStr('Owning province UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a04'),
    wardIds: {
      type: 'array',
      description: 'Assigned ward UUIDs for WARD-scoped callers.',
      items: { type: 'string', format: 'uuid' },
    },
    clubId: nullableStr('Assigned club UUID.', null),
    managesGlobalRoles: bool('Whether the caller can manage global roles and permissions.', false),
    permissions: {
      type: 'object',
      description: 'Effective moduleCode -> action letters (VCEDAP) map for the caller role.',
      additionalProperties: { type: 'string' },
      example: { students: 'VE', attendance: 'V' },
    },
  },
};

export const CaptchaChallengeSchema: JsonSchema = {
  type: 'object',
  required: ['captchaToken', 'captchaSvg'],
  properties: {
    captchaToken: str(
      'Opaque 32-hex-char one-shot token to submit with login.',
      'b1946ac92492d2347c6235b4dce1cf66',
    ),
    captchaSvg: str('Base64-encoded SVG challenge image (5-minute TTL).', 'PHN2ZyB4bWxucz0i...'),
  },
};

export const ProfileUpdateSchema: JsonSchema = {
  type: 'object',
  required: ['fullName', 'phone'],
  properties: {
    fullName: nullableStr('Updated full name.', 'Vo Van Thao'),
    phone: nullableStr('Normalized phone number (0-prefixed).', '0901234567'),
  },
};

export const AccountChoiceSchema: JsonSchema = {
  type: 'object',
  required: ['accountId', 'email', 'role'],
  properties: {
    accountId: str(
      'Account UUID to select on the follow-up login call.',
      '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
    ),
    email: str('Account email.', 'thao.vovan@example.com'),
    fullName: nullableStr('Display name from linked Person.', 'Vo Van Thao'),
    role: str('Effective role code.', 'STUDENT'),
    scopeLevel: nullableStr('Hierarchical scope level.', 'SELF'),
  },
};

const roleProperties: Record<string, JsonSchema> = {
  id: str('Role UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a02'),
  code: str('Read-only business code (server-generated for custom roles).', 'R-A7B9C2D4'),
  name: str('Display name.', 'Club Lead'),
  description: nullableStr('Role description.', 'Manages club operations'),
  isSystem: bool('System roles cannot be renamed or deleted.', false),
  userCount: int('Number of user accounts referencing this role.', 3),
  createdAt: dateTimeStr('Created at.', '2026-09-01T00:00:00.000Z'),
};

export const RoleSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'code', 'name', 'isSystem', 'userCount', 'createdAt'],
  properties: roleProperties,
};

export const RoleDetailSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'code', 'name', 'isSystem', 'userCount', 'createdAt', 'permissions'],
  properties: {
    ...roleProperties,
    permissions: {
      type: 'object',
      description: 'Map of moduleCode -> granted action letters (VCEDAP).',
      additionalProperties: { type: 'string' },
      example: { classes: 'VCE', attendance: 'V' },
    },
  },
};

export const AppModuleSchema: JsonSchema = {
  type: 'object',
  required: ['code', 'name'],
  properties: {
    code: str('Unique module key.', 'students'),
    name: str('Module display name.', 'Hồ sơ võ sinh'),
  },
};

export const PermissionsMatrixSchema: JsonSchema = {
  type: 'object',
  required: ['roleId', 'roleCode', 'managesGlobalRoles', 'permissions', 'modules'],
  properties: {
    roleId: nullableStr('Caller role UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a02'),
    roleCode: str('Caller role code.', 'ADMIN'),
    managesGlobalRoles: bool('Whether caller may modify global roles and permissions.', true),
    permissions: {
      type: 'object',
      description: 'Caller effective moduleCode -> action letters map.',
      additionalProperties: { type: 'string' },
      example: { users: 'VCED', roles: 'VCED' },
    },
    modules: {
      type: 'array',
      description: 'Catalog of configurable application modules.',
      items: { $ref: '#/components/schemas/AppModuleResponse' },
    },
    roles: {
      type: 'array',
      description: 'All roles (included when caller holds roles:V).',
      items: {
        type: 'object',
        required: ['id', 'code', 'name', 'isSystem'],
        properties: {
          id: str('Role UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a02'),
          code: str('Role code.', 'ADMIN'),
          name: str('Role name.', 'Quản trị viên'),
          isSystem: bool('Whether the role is built-in.', true),
        },
      },
    },
    matrix: {
      type: 'object',
      description:
        'Full moduleCode -> roleCode -> action letters map (included when caller holds roles:V).',
      additionalProperties: {
        type: 'object',
        additionalProperties: { type: 'string' },
      },
      example: { evaluations: { ADMIN: 'VCED', INSTRUCTOR: 'VCE' } },
    },
  },
};

export const SessionTokensSchema: JsonSchema = {
  type: 'object',
  required: ['accessToken', 'refreshToken', 'sessionId'],
  properties: {
    accessToken: str(
      'JWT access token; send as `Authorization: Bearer <token>`.',
      'eyJhbGciOiJIUzI1NiIs...',
    ),
    refreshToken: str(
      'Opaque refresh token; rotate via POST /auth/refresh-token.',
      'cJhbGciOiJIUzI1NiIs...',
    ),
    sessionId: str(
      'Session created by this login (manageable under GET /auth/sessions).',
      'd6e7f8a9-0a0a-4bad-9bdd-2b0d7b3dcb6d',
    ),
  },
};

export const ProvinceSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'code', 'name', 'status', 'wardCount', 'venueCount', 'createdAt'],
  properties: {
    id: str('Province UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a04'),
    code: str('Province code.', 'HCM'),
    name: str('Province display name.', 'Thành phố Hồ Chí Minh'),
    status: enumOf('Activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
    wardCount: int('Number of wards in the province.', 4),
    venueCount: int('Number of venues in the province.', 6),
    createdAt: dateTimeStr('Created at.', '2026-09-01T00:00:00.000Z'),
  },
};

export const WardSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'provinceId',
    'provinceName',
    'code',
    'name',
    'status',
    'clubCount',
    'createdAt',
  ],
  properties: {
    id: str('Ward UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a05'),
    provinceId: str('Owning province UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a04'),
    provinceName: str('Owning province name.', 'Thành phố Hồ Chí Minh'),
    code: str('Server-generated read-only ward code (unique within province).', 'W-AB12CD34'),
    name: str('Ward display name.', 'Phường Bến Nghé'),
    address: nullableStr('Ward address.', '45 Lê Lợi, Q.1'),
    status: enumOf('Activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
    clubCount: int('Number of clubs in this ward.', 2),
    masterId: nullableStr('Assigned responsible Master UUID, if any.', null),
    masterName: nullableStr('Assigned responsible Master full name, if any.', null),
    createdAt: dateTimeStr('Created at.', '2026-09-01T00:00:00.000Z'),
  },
};

export const ClubInstructorAssignmentSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'clubId', 'instructorId', 'fullName', 'assignedAt'],
  properties: {
    id: str('ClubInstructor assignment UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a10'),
    clubId: str('Club UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a07'),
    instructorId: str('Instructor profile UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a06'),
    fullName: str('Instructor full name.', 'Trần Quốc Bảo'),
    assignedBy: nullableStr('Assigning user UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    assignedAt: dateTimeStr('Assignment timestamp.', '2026-09-01T00:00:00.000Z'),
  },
};

export const ClubSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'wardId',
    'wardName',
    'provinceId',
    'code',
    'name',
    'address',
    'status',
    'classCount',
    'instructorCount',
    'instructors',
    'createdAt',
  ],
  properties: {
    id: str('Club UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a07'),
    wardId: str('Owning ward UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a05'),
    wardName: str('Owning ward name.', 'Phường Bến Nghé'),
    provinceId: str('Owning province UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a04'),
    code: str('Server-generated read-only club code (unique within ward).', 'C-EF56GH78'),
    name: str('Club display name.', 'CLB Vovinam Tao Đàn'),
    address: str('Club training address.', '12 Đường Võ Đạo, Q.1'),
    monthlyTuition: nullableInt('Fallback monthly tuition in VND.', 300000),
    scheduleSlots: {
      type: 'array',
      nullable: true,
      description: 'Optional fallback weekly schedule slots.',
      items: {
        type: 'object',
        required: ['weekday', 'startTime', 'endTime'],
        properties: {
          weekday: int('Weekday 0..6.', 1),
          startTime: str('Start HH:mm.', '18:00'),
          endTime: str('End HH:mm.', '19:30'),
        },
      },
    },
    status: enumOf('Activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
    classCount: int('Number of classes in this club.', 3),
    instructorCount: int('Number of assigned instructors.', 2),
    instructors: {
      type: 'array',
      description: 'Instructors assigned to this club via club_instructors.',
      items: {
        type: 'object',
        required: ['id', 'instructorId', 'fullName', 'status', 'assignedAt'],
        properties: {
          id: str('ClubInstructor row UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a10'),
          instructorId: str('Instructor UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a06'),
          fullName: str('Instructor full name.', 'Trần Quốc Bảo'),
          status: enumOf('Instructor status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
          assignedAt: dateTimeStr('Assignment timestamp.', '2026-09-01T00:00:00.000Z'),
        },
      },
    },
    createdAt: dateTimeStr('Created at.', '2026-09-01T00:00:00.000Z'),
  },
};

export const VenueSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'provinceId',
    'provinceName',
    'name',
    'locationKey',
    'status',
    'classCount',
    'scheduleCount',
    'createdAt',
  ],
  properties: {
    id: str('Venue UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a08'),
    provinceId: str('Owning province UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a04'),
    provinceName: str('Owning province name.', 'Thành phố Hồ Chí Minh'),
    name: str('Venue display name.', 'Nhà thi đấu Quận 1'),
    locationKey: str('Normalized unique key within province.', 'NHA-THI-DAU-QUAN-1'),
    address: nullableStr('Venue street address.', '123 Nguyễn Du, Q.1'),
    status: enumOf('Activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
    classCount: int('Classes referencing this default venue.', 2),
    scheduleCount: int('Training schedules held at this venue.', 12),
    createdAt: dateTimeStr('Created at.', '2026-09-01T00:00:00.000Z'),
  },
};

export const OrganizationNavigationSchema: JsonSchema = {
  type: 'object',
  required: ['provinces'],
  properties: {
    provinces: {
      type: 'array',
      description: 'Scope-filtered Province -> Wards -> Clubs tree.',
      items: {
        type: 'object',
        required: ['id', 'code', 'name', 'status', 'wards'],
        properties: {
          id: str('Province UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a04'),
          code: str('Province code.', 'HCM'),
          name: str('Province name.', 'Thành phố Hồ Chí Minh'),
          status: enumOf('Activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
          wards: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'code', 'name', 'status', 'clubs'],
              properties: {
                id: str('Ward UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a05'),
                code: str('Ward code.', 'W-AB12CD34'),
                name: str('Ward name.', 'Phường Bến Nghé'),
                status: enumOf('Activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
                clubs: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['id', 'code', 'name', 'status'],
                    properties: {
                      id: str('Club UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a07'),
                      code: str('Club code.', 'C-EF56GH78'),
                      name: str('Club name.', 'CLB Vovinam Tao Đàn'),
                      status: enumOf('Activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

export const LookupsSchema: JsonSchema = {
  type: 'object',
  required: [
    'beltRanks',
    'provinces',
    'venues',
    'wards',
    'clubs',
    'classes',
    'instructors',
    'roles',
  ],
  properties: {
    beltRanks: { type: 'array', items: { type: 'object' } },
    provinces: { type: 'array', items: { type: 'object' } },
    venues: { type: 'array', items: { type: 'object' } },
    wards: { type: 'array', items: { type: 'object' } },
    clubs: { type: 'array', items: { type: 'object' } },
    classes: { type: 'array', items: { type: 'object' } },
    instructors: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'userId', 'fullName'],
        properties: {
          id: str('InstructorProfile UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a06'),
          userId: nullableStr(
            'Linked instructor User UUID (for class instructorId assignment).',
            '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
          ),
          fullName: str('Instructor full name.', 'Trần Quốc Bảo'),
          phone: nullableStr('Instructor contact phone (when permitted).', '0901234567'),
          clubId: nullableStr('Primary club UUID.', null),
        },
      },
    },
    roles: { type: 'array', items: { type: 'object' } },
  },
};

export const MasterSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'personId',
    'provinceId',
    'provinceName',
    'fullName',
    'status',
    'wardIds',
    'wards',
    'createdAt',
  ],
  properties: {
    id: str('Master profile UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a09'),
    personId: str('Linked Person identity UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a03'),
    provinceId: str('Owning province UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a04'),
    provinceName: str('Owning province name.', 'Thành phố Hồ Chí Minh'),
    fullName: str('Full name.', 'Nguyễn Minh An'),
    email: nullableStr('Optional contact email.', 'master.an@example.com'),
    phone: nullableStr('Optional normalized contact phone.', '0901234567'),
    address: nullableStr('Optional contact address.', '12 Nguyễn Trãi, Q.1'),
    qualification: nullableStr('Coaching qualification.', 'Chuẩn Hồng đai'),
    status: enumOf('Activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
    userId: nullableStr('Linked login User UUID when provisioned.', null),
    wardIds: {
      type: 'array',
      description: 'Assigned ward UUIDs from master_wards (empty array for 0-ward isolation).',
      items: { type: 'string', format: 'uuid' },
    },
    wards: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'code', 'name', 'assignedAt'],
        properties: {
          id: str('Ward UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a05'),
          code: str('Ward code.', 'W-AB12CD34'),
          name: str('Ward name.', 'Phường Bến Nghé'),
          assignedAt: dateTimeStr('Assignment timestamp.', '2026-09-01T00:00:00.000Z'),
        },
      },
    },
    createdAt: dateTimeStr('Created at.', '2026-09-01T00:00:00.000Z'),
  },
};

export const InstructorSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'personId',
    'clubId',
    'clubCode',
    'clubName',
    'wardId',
    'wardName',
    'provinceId',
    'fullName',
    'status',
    'assignedClubIds',
    'assignedClubs',
    'createdAt',
  ],
  properties: {
    id: str('Instructor profile UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a06'),
    personId: str('Immutable linked Person UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a03'),
    clubId: str('Immutable origin club UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a07'),
    clubCode: str('Origin club code.', 'C-EF56GH78'),
    clubName: str('Origin club name.', 'CLB Vovinam Tao Đàn'),
    wardId: str('Origin ward UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a05'),
    wardName: str('Origin ward name.', 'Phường Bến Nghé'),
    provinceId: str('Owning province UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a04'),
    fullName: str('Full name.', 'Trần Quốc Bảo'),
    email: nullableStr('Optional contact email.', 'hlv.bao@example.com'),
    phone: nullableStr('Optional normalized contact phone.', '0901234567'),
    address: nullableStr('Optional contact address.', '12 Đường Võ Đạo, Q.1'),
    qualification: nullableStr('Coaching qualification.', 'HLV cấp II'),
    status: enumOf('Activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
    userId: nullableStr('Linked login User UUID when provisioned.', null),
    assignedClubIds: {
      type: 'array',
      description: 'Additional club UUIDs assigned via club_instructors.',
      items: { type: 'string', format: 'uuid' },
    },
    assignedClubs: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'code', 'name', 'wardId', 'assignedAt'],
        properties: {
          id: str('Club UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a07'),
          code: str('Club code.', 'C-EF56GH78'),
          name: str('Club name.', 'CLB Vovinam Tao Đàn'),
          wardId: str('Ward UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a05'),
          assignedAt: dateTimeStr('Assignment timestamp.', '2026-09-01T00:00:00.000Z'),
        },
      },
    },
    createdAt: dateTimeStr('Created at.', '2026-09-01T00:00:00.000Z'),
  },
};

export const TrainingScheduleSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'classId',
    'className',
    'instructorId',
    'venueId',
    'venueName',
    'sessionDate',
    'startTime',
    'endTime',
    'startsAt',
    'endsAt',
    'status',
    'createdAt',
  ],
  properties: {
    id: str('TrainingSchedule UUID.', 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
    classId: str('Class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: str('Class name.', 'Cơ bản A1 — Thứ 3/5'),
    clubId: nullableStr('Club UUID.', '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    clubName: nullableStr('Club name.', 'CLB Vovinam Tao Đàn'),
    instructorId: str('Instructor User UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    instructorName: nullableStr('Instructor full name.', 'Trần Quốc Bảo'),
    venueId: str('Venue UUID.', '4a0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    venueName: str('Venue name.', 'Sân tập Q.1'),
    sessionDate: dateStr('Vietnam business date YYYY-MM-DD.', '2026-12-21'),
    startTime: str('Local Vietnam start time HH:mm.', '18:00'),
    endTime: str('Local Vietnam end time HH:mm.', '19:30'),
    startsAt: dateTimeStr('UTC start timestamp.', '2026-12-21T11:00:00.000Z'),
    endsAt: dateTimeStr('UTC end timestamp.', '2026-12-21T12:30:00.000Z'),
    status: enumOf(
      'Schedule status (CLOSED sessions read as COMPLETED).',
      ['SCHEDULED', 'COMPLETED', 'CANCELLED'],
      'SCHEDULED',
    ),
    sessionStatus: nullableStr('Linked attendance session state (OPEN|CLOSED|null).', null),
    createdAt: dateTimeStr('Created at.', '2026-12-17T00:00:00.000Z'),
  },
};

export const BatchTransferResultSchema: JsonSchema = {
  type: 'object',
  required: ['updated', 'skipped', 'failedIds', 'errors'],
  properties: {
    updated: int('Count of enrollments transferred.', 2),
    skipped: int('Count of enrollments already transferred/in target class.', 1),
    failedIds: { type: 'array', items: { type: 'string', format: 'uuid' } },
    errors: {
      type: 'object',
      additionalProperties: { type: 'string' },
      description: 'Per-id error messages for failedIds.',
    },
  },
};

export const SyncClubSchedulesResultSchema: JsonSchema = {
  type: 'object',
  required: [
    'clubId',
    'startDate',
    'weeks',
    'created',
    'skippedConflicts',
    'classesSynced',
    'classesSkipped',
  ],
  properties: {
    clubId: str('Club UUID.', '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    startDate: dateStr('Start date YYYY-MM-DD.', '2026-12-21'),
    weeks: int('Number of weeks synced.', 4),
    created: int('Number of training_schedules rows created.', 12),
    skippedConflicts: int('Number of conflicting slots skipped.', 1),
    classesSynced: int('Number of classes processed.', 2),
    classesSkipped: {
      type: 'array',
      items: {
        type: 'object',
        required: ['classId', 'className', 'reason'],
        properties: {
          classId: str('Class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
          className: str('Class name.', 'Cơ bản A1'),
          reason: str('Skip reason.', 'No schedule slots configured on class or club'),
        },
      },
    },
  },
};

/** Parent-student link row returned by club/admin student parent listing. */
export const StudentParentLinkSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'studentId', 'parentUserId', 'relationship', 'verified', 'createdAt', 'parent'],
  properties: {
    id: str('ParentStudentLink id (UUID).', 'a1b2c3d4-0000-4bad-9bdd-2b0d7b3dcb6d'),
    studentId: str('StudentProfile id (UUID).', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    parentUserId: str('Linked parent User id (UUID).', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
    relationship: enumOf('Link relationship.', ['PARENT', 'GUARDIAN'], 'PARENT'),
    verified: bool('Whether the link was verified via invite code.', true),
    verifiedByUserId: nullableStr('Verifier user UUID, if any.', null),
    createdAt: dateTimeStr('When the link was created.', '2026-12-24T00:00:00.000Z'),
    parent: {
      type: 'object',
      required: ['id', 'email', 'fullName', 'phone', 'isActive'],
      properties: {
        id: str('Parent User id (UUID).', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
        email: str('Parent account email.', 'parent@example.com'),
        fullName: nullableStr('Parent full name from linked Person record.', 'Võ Văn Bảo'),
        phone: nullableStr('Parent phone number from linked Person record.', '0909876543'),
        isActive: bool('True when the parent account is active and not deleted.', true),
      },
    },
  },
};

/** Response component schemas registered verbatim into components.schemas. */
export const RESPONSE_COMPONENTS: Record<string, JsonSchema> = {
  StudentProfileResponse: StudentSchema,
  StudentParentLinkResponse: StudentParentLinkSchema,
  ClassScheduleResponse: ScheduleSchema,
  ClassResponse: ClassSchema,
  EnrollmentResponse: EnrollmentSchema,
  TrainingScheduleResponse: TrainingScheduleSchema,
  BatchTransferResultResponse: BatchTransferResultSchema,
  SyncClubSchedulesResultResponse: SyncClubSchedulesResultSchema,
  AttendanceEntryResponse: AttendanceEntrySchema,
  AttendanceChangeResponse: AttendanceChangeSchema,
  AttendanceUnlockRequestResponse: AttendanceUnlockRequestSchema,
  AttendanceWorkflowSessionResponse: AttendanceWorkflowSessionSchema,
  AttendanceWorkflowRosterResponse: AttendanceWorkflowRosterSchema,
  BeltRankResponse: BeltRankSchema,
  BeltExamResponse: BeltExamSchema,
  ExamCandidateResponse: ExamCandidateSchema,
  ExamResultResponse: ExamResultSchema,
  BeltHistoryResponse: BeltHistorySchema,
  InvoiceItemResponse: InvoiceItemSchema,
  InvoiceResponse: InvoiceSchema,
  TuitionRateResponse: TuitionRateSchema,
  TuitionReliefResponse: TuitionReliefSchema,
  InvoiceBatchResultResponse: InvoiceBatchResultSchema,
  OtherFeesResultResponse: OtherFeesResultSchema,
  NotificationResponse: NotificationSchema,
  ConsentResponse: ConsentSchema,
  AnnouncementResponse: AnnouncementSchema,
  AnnouncementPublishResponse: AnnouncementPublishSchema,
  SystemSettingResponse: SystemSettingSchema,
  ScopedAuditEntryResponse: ScopedAuditEntrySchema,
  DashboardResponse: DashboardSchema,
  DomainReportResponse: DomainReportSchema,
  ReportChartResponse: ReportChartSchema,
  OverviewReportResponse: OverviewReportSchema,
  LeaveRequestResponse: LeaveRequestSchema,
  PromotionProposalResponse: PromotionProposalSchema,
  EvaluationResponse: EvaluationSchema,
  UserAccountResponse: UserAccountSchema,
  AuditEntryResponse: AuditEntrySchema,
  SessionResponse: SessionSchema,
  PublicUserResponse: PublicUserSchema,
  AuthMeResponse: AuthMeSchema,
  CaptchaChallengeResponse: CaptchaChallengeSchema,
  ProfileUpdateResponse: ProfileUpdateSchema,
  AccountChoiceResponse: AccountChoiceSchema,
  RoleResponse: RoleSchema,
  RoleDetailResponse: RoleDetailSchema,
  AppModuleResponse: AppModuleSchema,
  PermissionsMatrixResponse: PermissionsMatrixSchema,
  SessionTokensResponse: SessionTokensSchema,
  ProvinceResponse: ProvinceSchema,
  WardResponse: WardSchema,
  ClubResponse: ClubSchema,
  ClubInstructorAssignmentResponse: ClubInstructorAssignmentSchema,
  VenueResponse: VenueSchema,
  OrganizationNavigationResponse: OrganizationNavigationSchema,
  LookupsResponse: LookupsSchema,
  MasterResponse: MasterSchema,
  InstructorResponse: InstructorSchema,
};
