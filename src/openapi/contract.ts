import type { JsonSchema } from './schema-kit';

/**
 * The per-operation API contract: summary, business description, auth class,
 * response envelope data schema, error catalog, query parameters and request
 * examples for every route.
 *
 * `enrichOpenApiDocument()` applies this table onto the generated OpenAPI
 * document and FAILS when an operation is missing from the table or the table
 * references a route that no longer exists — a route can never ship without a
 * contract entry (both runtime Swagger and scripts/generate-openapi.ts route
 * through it).
 */

export type AuthKind = 'public' | 'bearer' | 'webhook' | 'metrics';

export interface QueryParam {
  name: string;
  description: string;
  required?: boolean;
  schema: JsonSchema;
}

export interface ErrorSpec {
  status: number;
  description: string;
}

export interface OpContract {
  summary: string;
  description: string;
  auth: AuthKind;
  roles?: readonly string[];
  status?: number;
  rawContentType?: string;
  data?: JsonSchema;
  dataDescription?: string;
  errors?: readonly ErrorSpec[];
  query?: readonly QueryParam[];
  requestExample?: Record<string, unknown>;
}

const ref = (name: string): JsonSchema => ({ $ref: `#/components/schemas/${name}` });

const page = (items: JsonSchema): JsonSchema => ({
  type: 'object',
  required: ['items', 'total', 'page', 'limit'],
  properties: {
    items: { type: 'array', items },
    total: { type: 'integer', description: 'Total rows across all pages.', example: 42 },
    page: { type: 'integer', description: 'Current 1-based page.', example: 1 },
    limit: { type: 'integer', description: 'Page size applied (capped at 100).', example: 20 },
  },
});

const s = (description: string, example: unknown): JsonSchema => ({
  type: 'string',
  description,
  example,
});
const i = (description: string, example: number): JsonSchema => ({
  type: 'integer',
  description,
  example,
});
const b = (description: string, example: boolean): JsonSchema => ({
  type: 'boolean',
  description,
  example,
});
const ns = (description: string, example: unknown): JsonSchema => ({
  type: 'string',
  nullable: true,
  description,
  example,
});
const en = (description: string, values: readonly string[], example: string): JsonSchema => ({
  type: 'string',
  enum: [...values],
  description,
  example,
});
const dt = (description: string, example: string): JsonSchema => ({
  type: 'string',
  format: 'date-time',
  description,
  example,
});
const d = (description: string, example: string): JsonSchema => ({
  type: 'string',
  format: 'date',
  description,
  example,
});
const pageParam = (name: 'page' | 'limit'): QueryParam =>
  name === 'page'
    ? {
        name: 'page',
        description: '1-based page number (default 1).',
        schema: { type: 'integer', minimum: 1, default: 1 },
      }
    : {
        name: 'limit',
        description: 'Page size (default 20, hard cap 100).',
        schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      };

const uuid = (description: string): JsonSchema => ({ type: 'string', format: 'uuid', description });

// ── Error catalog ─────────────────────────────────────────────────────────────

const E400: ErrorSpec = {
  status: 400,
  description:
    'Validation failure: malformed body/query or unknown fields (the global whitelist rejects them).',
};
const E401: ErrorSpec = {
  status: 401,
  description: 'Missing, invalid, expired or revoked bearer token.',
};
const E403: ErrorSpec = {
  status: 403,
  description: 'Authenticated, but the role does not admit this operation.',
};
const E404: ErrorSpec = {
  status: 404,
  description:
    'Unknown resource or one owned by someone else — foreign ids answer the same uniform 404 so ids cannot be probed.',
};
const E409: ErrorSpec = {
  status: 409,
  description: 'Business conflict (duplicate, wrong state, capacity, ...).',
};
const E423: ErrorSpec = {
  status: 423,
  description:
    'Identifier temporarily locked for 10 minutes after 5 failed attempts (data carries locked + retryAfterSeconds).',
};
const E429: ErrorSpec = {
  status: 429,
  description: 'Per-IP rate limit exceeded (global throttle or the stricter auth window).',
};
const E503: ErrorSpec = {
  status: 503,
  description: 'Required backing dependency (Redis or PostgreSQL) is unavailable.',
};

// ── Shared data schemas ───────────────────────────────────────────────────────

const PublicUser = ref('PublicUserResponse');
const Tokens = ref('SessionTokensResponse');
const auditPage = page(ref('AuditEntryResponse'));

const loginData: JsonSchema = {
  type: 'object',
  title: 'Login result (session issued or multi-account selection)',
  properties: {
    tokens: Tokens,
    user: PublicUser,
    requiresAccountSelection: b(
      'True when multiple active accounts share the phone number and password matched.',
      true,
    ),
    accounts: {
      type: 'array',
      description: 'Selectable accounts returned alongside requiresAccountSelection=true.',
      items: ref('AccountChoiceResponse'),
    },
  },
};

const Student = ref('StudentProfileResponse');
const Class = ref('ClassResponse');
const Enrollment = ref('EnrollmentResponse');
const AttendanceEntry = ref('AttendanceEntryResponse');
const AttendanceChange = ref('AttendanceChangeResponse');
const AttendanceUnlockRequest = ref('AttendanceUnlockRequestResponse');
const AttendanceWorkflowSession = ref('AttendanceWorkflowSessionResponse');
const AttendanceWorkflowRoster = ref('AttendanceWorkflowRosterResponse');
const BeltRank = ref('BeltRankResponse');
const BeltExam = ref('BeltExamResponse');
const ExamCandidate = ref('ExamCandidateResponse');
const ExamResult = ref('ExamResultResponse');
const BeltHistory = ref('BeltHistoryResponse');
const Invoice = ref('InvoiceResponse');
const TuitionRate = ref('TuitionRateResponse');
const TuitionRelief = ref('TuitionReliefResponse');
const InvoiceBatchResult = ref('InvoiceBatchResultResponse');
const OtherFeesResult = ref('OtherFeesResultResponse');
const Notification = ref('NotificationResponse');
const Consent = ref('ConsentResponse');
const Announcement = ref('AnnouncementResponse');
const LeaveRequest = ref('LeaveRequestResponse');
const Proposal = ref('PromotionProposalResponse');
const Evaluation = ref('EvaluationResponse');
const UserAccount = ref('UserAccountResponse');

const attendanceSummaryData: JsonSchema = {
  type: 'object',
  required: ['studentId', 'month', 'PRESENT', 'LATE', 'ABSENT', 'EXCUSED', 'total'],
  properties: {
    studentId: s('StudentProfile id.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
    month: s('Month bucket YYYY-MM.', '2026-09'),
    PRESENT: i('Present count.', 7),
    LATE: i('Late count (counts as attended).', 1),
    ABSENT: i('Unexcused absence count.', 1),
    EXCUSED: i('Excused absence count.', 2),
    total: i('All records in the month.', 11),
  },
};

const attendanceHistoryItem: JsonSchema = {
  type: 'object',
  required: ['sessionId', 'sessionDate', 'classId', 'className', 'status'],
  properties: {
    sessionId: s('Attendance session id.', 'b2c3d4e5-3333-4bad-9bdd-2b0d7b3dcb6d'),
    sessionDate: d('Session date.', '2026-09-22'),
    classId: s('Class id.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
    className: s('Class name.', 'Cơ bản A1 — Thứ 3/5'),
    status: en('Attendance status.', ['PRESENT', 'LATE', 'ABSENT', 'EXCUSED'], 'PRESENT'),
    note: ns('Optional note.', null),
  },
};

/** Tag descriptions surfaced in Swagger UI. */
export const TAG_DESCRIPTIONS: Record<string, string> = {
  Auth: 'Registration, login, CAPTCHA, profile, sessions and account lifecycle.',
  AdminUsers: 'Scoped user account directory/management.',
  Roles: 'Dynamic role catalog (system and custom roles with server-generated codes).',
  Permissions: 'Runtime module x role permission matrix (VCEDAP).',
  Wards: 'Province-scoped administrative wards with server-generated codes.',
  Clubs: 'Ward-scoped clubs and multi-club instructor assignments.',
  Venues: 'Province-scoped training venues referenced by classes and schedules.',
  Provinces: 'Read-only province directory scoped to the caller.',
  Organization: 'Hierarchical Province -> Wards -> Clubs navigation tree.',
  Lookups: 'Scope-filtered UI reference lookups without cross-unit exposure.',
  Masters: 'Ward-level master (Võ sư) profiles and master_wards assignments.',
  Instructors: 'Instructor (Huấn luyện viên) profiles and session revocation on pause.',
  Students: 'Student profiles: directory, self-service, invite codes and soft deletion.',
  Parents: 'Parent linking via single-use invite codes and child visibility.',
  Classes: 'Classes, capacity invariants, and club/venue/instructor links.',
  Enrollments:
    'Class enrollment management (interval capacity, GiST overlap, cutoff, cancel, and batch transfer).',
  Schedules: 'Concrete training sessions (training_schedules) and club schedule sync.',
  Attendance: 'Attendance entry list, detail, history, and student summaries.',
  'Attendance Workflow':
    'Schedule-keyed attendance roll call, undo, close, correction, and R6 unlock workflow.',
  Belts: 'Belt rank catalog.',
  Exams:
    'Belt exams: approval workflow, candidate roster, fee invoicing, completion, and result locking.',
  'Exam Results':
    'Four-score exam result sheets, CSV import/template, and ADMIN pass/fail/reject approval.',
  'Belt History': 'Append-only belt promotion history.',
  'Tuition Rates':
    'Per-class monthly tuition rates (tuition_rates) with one ACTIVE rate per class and month.',
  'Tuition Relief':
    'Tuition relief proposals (REDUCTION/EXEMPTION) with hierarchical approval and optimistic locking.',
  Billing: 'Invoices, batch tuition issuance, and other-fee invoicing (non-payment scope).',
  Notifications: 'In-app notification feed, read-one/read-all actions, and outbox diagnostics.',
  Consent: 'Purpose-specific consent records with parent proxy for minors.',
  Announcements: 'Club/class announcements with DRAFT -> PUBLISHED lifecycle and fan-out.',
  Leaves: 'Schedule-linked absence (leave) requests with optimistic-lock review.',
  Promotions: 'Promotion proposals: advisory only, never moves the belt itself.',
  Evaluations: 'Periodic class-scoped student evaluations (0..10 numeric rating).',
  Dashboard: 'Role- and scope-filtered KPI dashboard.',
  Reports: 'Unified overview, domain reports, and chart datasets within caller scope.',
  Exports: 'Permission- and scope-gated multi-sheet Excel (.xlsx) system export.',
  Settings: 'Province-scoped system configuration parameters (ADMIN only, no secrets).',
  Audit: 'Unit-scoped audit log reads with structured before/after snapshots.',
  Health: 'Liveness/readiness probes and Prometheus metrics.',
};

/** The full contract: "METHOD path" → operation metadata. */
export const CONTRACT: Record<string, OpContract> = {
  'GET /version': {
    summary: 'Deployed source identity',
    description:
      'Returns the configured build commit (BUILD_SHA or Render RENDER_GIT_COMMIT). A null commit means identity is unavailable. No environment values or credentials are exposed.',
    auth: 'public',
    errors: [E429],
    data: {
      type: 'object',
      required: ['commit'],
      properties: {
        commit: {
          type: 'string',
          nullable: true,
          pattern: '^[a-fA-F0-9]{40}$',
          description: 'Full Git commit identifier, or null when unavailable.',
          example: 'a'.repeat(40),
        },
      },
    },
  },
  // ── Health ────────────────────────────────────────────────────────────────
  'GET /healthz': {
    summary: 'Liveness probe',
    description:
      'Answers 200 while the process is up. Never touches the database, so it stays green even during a database outage.',
    auth: 'public',
    data: {
      type: 'object',
      required: ['status'],
      properties: { status: s('Constant ok.', 'ok') },
    },
  },
  'GET /readyz': {
    summary: 'Readiness probe',
    description:
      'Answers 200 only when both PostgreSQL (SELECT 1) and Redis (PING) answer; 503 (uniform envelope) otherwise. Deploy orchestrations should gate traffic on it.',
    auth: 'public',
    data: {
      type: 'object',
      required: ['status', 'database', 'redis'],
      properties: {
        status: s('Constant ok.', 'ok'),
        database: s('Database reachability.', 'up'),
        redis: s('Redis reachability.', 'up'),
      },
    },
    errors: [{ status: 503, description: 'PostgreSQL or Redis does not answer.' }],
  },
  'GET /metrics': {
    summary: 'Prometheus metrics',
    description:
      'Prometheus text exposition of process/HTTP metrics. Requires the METRICS_TOKEN bearer token; returns 404 when no token is configured. Raw text/plain — NOT wrapped in the JSON envelope.',
    auth: 'metrics',
    dataDescription: 'Prometheus text exposition (text/plain; version=0.0.4).',
    errors: [
      { status: 401, description: 'Missing or wrong metrics bearer token.' },
      { status: 404, description: 'No metrics token is configured on the server.' },
    ],
  },

  // ── Auth ──────────────────────────────────────────────────────────────────
  'POST /api/v1/auth/register': {
    summary: 'Register a STUDENT or PARENT account',
    description:
      'Creates an unverified account and emails a verification token (valid 24h). STUDENT accounts also need a club-created student profile (via invite-code linking or admin creation) before profile data appears. The response is identical for new and already-registered emails (anti-enumeration) — an existing address receives a "you already registered" mail instead. Password policy: 8+ chars, letters and digits, must not contain the email.',
    auth: 'public',
    status: 201,
    data: {
      type: 'object',
      required: ['email', 'requiresVerification'],
      properties: {
        email: s('Email the verification mail was sent to.', 'thao.vovan@example.com'),
        requiresVerification: b('Always true: the account is unusable until verified.', true),
      },
    },
    errors: [E400, E429],
    requestExample: {
      email: 'thao.vovan@example.com',
      password: 'VoSinh2026!x',
      role: 'STUDENT',
      fullName: 'Võ Văn Thảo',
      dateOfBirth: '2008-05-14',
      phone: '+84901234567',
    },
  },
  'POST /api/v1/auth/login': {
    summary: 'Log in (email or phone)',
    description:
      'Verifies email or normalized Vietnamese phone (+84/84 -> 0) and password. Enforces a Redis failure counter (CAPTCHA required from the 3rd failure, 10-minute 423 lockout on the 5th failure) with anti-enumeration parity. When multiple active accounts share a phone and match the password, returns requiresAccountSelection=true and the follow-up call must re-submit identifier + password + accountId.',
    auth: 'public',
    data: loginData,
    errors: [E400, E401, E423, E429, E503],
    requestExample: { identifier: '0901234567', password: 'VoSinh2026!x' },
  },
  'GET /api/v1/auth/captcha': {
    summary: 'Issue one-shot SVG CAPTCHA',
    description:
      'Generates a 5-character SVG challenge stored in Redis under auth:captcha:<token> with a 5-minute TTL. Required from the 3rd failed login attempt and consumed atomically on use. Tightly rate-limited per IP.',
    auth: 'public',
    data: ref('CaptchaChallengeResponse'),
    errors: [E429, E503],
  },
  'POST /api/v1/auth/refresh-token': {
    summary: 'Rotate the refresh token',
    description:
      'Exchanges a valid refresh token for a new session pair; the presented token is consumed (rotation). Reusing an already-consumed token is treated as theft: every session of the user is revoked and security mail is sent.',
    auth: 'public',
    data: Tokens,
    errors: [E400, E401, E429],
    requestExample: { refreshToken: 'EXAMPLE_REFRESH_TOKEN_NOT_A_SECRET' },
  },
  'POST /api/v1/auth/verify-email': {
    summary: 'Verify the email address',
    description:
      'Consumes the single-use token from the verification mail (24h TTL) and marks the address verified. Verified accounts can log in.',
    auth: 'public',
    data: {
      type: 'object',
      required: ['emailVerified'],
      properties: { emailVerified: b('Constant true after a successful verification.', true) },
    },
    errors: [E400, E401, E429],
    requestExample: { token: '8f1c...a9' },
  },
  'POST /api/v1/auth/resend-verification': {
    summary: 'Resend the verification email',
    description:
      'Sends the verification mail again. Always answers the same body whether or not the address exists (anti-enumeration); per-account mail budget limits abuse.',
    auth: 'public',
    data: {
      type: 'object',
      required: ['sent'],
      properties: { sent: b('Constant true.', true) },
    },
    errors: [E400, E429],
    requestExample: { email: 'thao.vovan@example.com' },
  },
  'POST /api/v1/auth/forgot-password': {
    summary: 'Request a password reset',
    description:
      'Emails a reset token (15 min TTL). Always answers the same body regardless of account existence (anti-enumeration); per-account mail budget limits abuse.',
    auth: 'public',
    data: {
      type: 'object',
      required: ['sent'],
      properties: { sent: b('Constant true.', true) },
    },
    errors: [E400, E429],
    requestExample: { email: 'thao.vovan@example.com' },
  },
  'POST /api/v1/auth/reset-password': {
    summary: 'Reset the password with the emailed token',
    description:
      'Consumes the single-use reset token and replaces the password. All existing sessions and refresh tokens are revoked.',
    auth: 'public',
    data: {
      type: 'object',
      required: ['reset'],
      properties: { reset: b('Constant true.', true) },
    },
    errors: [E400, E401, E429],
    requestExample: { token: '3b7e...c1', password: 'VoSinh2026!y' },
  },
  'POST /api/v1/auth/logout': {
    summary: 'Log out the current device',
    description:
      'Revokes the presented session: refresh tokens die immediately, the access token is denylisted until it expires.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['loggedOut'],
      properties: { loggedOut: b('Constant true.', true) },
    },
    errors: [E401, E429],
  },
  'POST /api/v1/auth/logout-all': {
    summary: 'Log out every device',
    description:
      'Revokes all sessions and refresh tokens of the account and bumps the token version so every outstanding access token dies.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['loggedOut'],
      properties: { loggedOut: b('Constant true.', true) },
    },
    errors: [E401, E429],
  },
  'GET /api/v1/auth/sessions': {
    summary: 'List active sessions',
    description:
      'The account’s currently active (non-revoked, unexpired) sessions, newest activity first — the "logged in devices" screen.',
    auth: 'bearer',
    data: { type: 'array', items: ref('SessionResponse') },
    errors: [E401],
  },
  'DELETE /api/v1/auth/sessions/{id}': {
    summary: 'Revoke one session',
    description:
      'Revokes one of the caller’s own sessions (e.g. a lost device). Foreign or unknown session ids answer 401.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['revoked'],
      properties: { revoked: b('Constant true.', true) },
    },
    errors: [E400, E401, E429],
  },
  'GET /api/v1/auth/me': {
    summary: 'Current account profile and permissions',
    description:
      'Returns the authenticated account identity (fullName, phone), effective role code, hierarchical scope anchors (scopeLevel, provinceId, wardIds, clubId), managesGlobalRoles, and effective permission matrix summary.',
    auth: 'bearer',
    data: ref('AuthMeResponse'),
    errors: [E401],
  },
  'PATCH /api/v1/auth/profile': {
    summary: 'Update own profile contact info',
    description:
      'Updates trimmed fullName (min 2 chars) and/or normalized phone (+84/84 -> 0, subject to the R8 active-account cap) on the caller linked Person record.',
    auth: 'bearer',
    data: ref('ProfileUpdateResponse'),
    errors: [E400, E401, E429],
    requestExample: { fullName: 'Vo Van Thao', phone: '+84901234567' },
  },
  'GET /api/v1/auth/me/audit-log': {
    summary: 'Own security audit log',
    description:
      'Paginated security events of the calling account (logins, password changes, token reuse, ...), newest first — the "recent activity" screen.',
    auth: 'bearer',
    data: auditPage,
    query: [pageParam('page'), pageParam('limit')],
    errors: [E401],
  },
  'POST /api/v1/auth/change-password': {
    summary: 'Change own password',
    description:
      'Re-authenticates with the current password, applies the password policy, revokes all sessions and bumps the token version.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['changed'],
      properties: { changed: b('Constant true.', true) },
    },
    errors: [E400, E401, E429],
    requestExample: {
      currentPassword: 'VoSinh2026!x',
      newPassword: 'VoSinh2026!z',
    },
  },
  'POST /api/v1/auth/change-email/request': {
    summary: 'Request an email change',
    description:
      'Re-authenticates with the current password and emails a confirmation token (24h TTL) to the NEW address. The address is not changed until POST /auth/change-email/confirm consumes it.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['sent'],
      properties: { sent: b('Constant true.', true) },
    },
    errors: [E400, E401, E409, E429],
    requestExample: { currentPassword: 'VoSinh2026!z', newEmail: 'thao.vovan+new@example.com' },
  },
  'POST /api/v1/auth/change-email/confirm': {
    summary: 'Confirm the email change',
    description:
      'Consumes the emailed token and switches the account email. Single-use; conflicting tokens fail with the uniform invalid-token error.',
    auth: 'public',
    data: {
      type: 'object',
      required: ['changed'],
      properties: { changed: b('Constant true.', true) },
    },
    errors: [E400, E401, E409, E429],
    requestExample: { token: '55ac...77' },
  },
  'POST /api/v1/auth/deactivate': {
    summary: 'Deactivate own account',
    description:
      'Re-authenticates with the current password, soft-deletes the account, revokes all sessions and blocks future logins. Financial history is retained (soft deletion).',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['deactivated'],
      properties: { deactivated: b('Constant true.', true) },
    },
    errors: [E400, E401, E429],
    requestExample: { password: 'VoSinh2026!z' },
  },
  'DELETE /api/v1/auth/me': {
    summary: 'Delete own account (alias of deactivate)',
    description:
      'REST-delete alias of POST /auth/deactivate with identical semantics and body, so clients can use the idiomatic verb.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['deactivated'],
      properties: { deactivated: b('Constant true.', true) },
    },
    errors: [E400, E401, E429],
    requestExample: { password: 'VoSinh2026!z' },
  },

  // ── Admin users ───────────────────────────────────────────────────────────
  'GET /api/v1/users': {
    summary: 'List user accounts',
    description:
      'Scope-isolated paginated account directory, newest first, filterable by role code, status, scopeLevel, provinceId, wardId, clubId, and search (email/name/phone). Protected by DB permission users:V.',
    auth: 'bearer',
    data: page(UserAccount),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'role',
        description: 'Filter by role code (system or custom).',
        schema: s('Role code.', 'INSTRUCTOR'),
      },
      {
        name: 'status',
        description: 'Filter by account status.',
        schema: en('Activity status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
      },
      {
        name: 'scopeLevel',
        description: 'Filter by hierarchical scope level.',
        schema: en('Scope level.', ['PROVINCE', 'WARD', 'CLUB', 'ASSIGNED', 'SELF'], 'WARD'),
      },
      { name: 'provinceId', description: 'Filter by province UUID.', schema: uuid('Province id.') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      {
        name: 'search',
        description: 'Case-insensitive substring match on email, full name, or phone.',
        schema: s('Search substring.', '@example.com'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'GET /api/v1/users/{id}': {
    summary: 'Get a user account by id',
    description:
      'Returns one user account within the caller hierarchical scope (foreign or unknown ids answer the uniform 404). Protected by DB permission users:V.',
    auth: 'bearer',
    data: UserAccount,
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/users': {
    summary: 'Create a user account',
    description:
      'Creates a verified account with roleId/roleCode/legacy role, validated role-to-scope invariants, optional verified profile linking (Student/Master/Instructor), ward/club unit assignments, and R8 phone cap checks. Protected by DB permission users:C.',
    auth: 'bearer',
    status: 201,
    data: UserAccount,
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      email: 'hlv.hong@example.com',
      password: 'VoSinh2026!a',
      roleCode: 'INSTRUCTOR',
      fullName: 'Nguyen Thi Hong',
      scopeLevel: 'ASSIGNED',
    },
  },
  'PATCH /api/v1/users/{id}': {
    summary: 'Update a user account',
    description:
      'Updates role, scope, profile link, activation status, contact fields, or password within caller scope. Any trust-affecting change increments pwdVersion and revokes all active sessions immediately. Admins cannot change their own role, scope, or deactivate themselves. Protected by DB permission users:E.',
    auth: 'bearer',
    data: UserAccount,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { roleCode: 'INSTRUCTOR', status: 'ACTIVE' },
  },
  'DELETE /api/v1/users/{id}': {
    summary: 'Deactivate a user account',
    description:
      'Soft-deletes the account (deletedAt + isActive=false), bumps pwdVersion, and revokes all sessions within caller scope. Self-deactivation is refused (400). Protected by DB permission users:D.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['id', 'deactivated'],
      properties: {
        id: s('Deactivated user id.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
        deactivated: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404],
  },

  // ── Roles & Permissions ───────────────────────────────────────────────────
  'GET /api/v1/roles': {
    summary: 'List roles',
    description:
      'Paginated list of system and custom dynamic roles with active (non-deleted) assigned user counts, filterable by search and isSystem. Protected by DB permission roles:V.',
    auth: 'bearer',
    data: page(ref('RoleResponse')),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'search',
        description: 'Case-insensitive substring match on role code, name, or description.',
        schema: s('Search substring.', 'master'),
      },
      {
        name: 'isSystem',
        description: 'Filter by built-in system roles (true) or custom roles (false).',
        schema: en('System flag.', ['true', 'false'], 'true'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'POST /api/v1/roles': {
    summary: 'Create a custom role',
    description:
      'Creates a custom dynamic role with a server-generated read-only code. Restricted to ADMIN with managesGlobalRoles and DB permission roles:C.',
    auth: 'bearer',
    status: 201,
    data: ref('RoleResponse'),
    errors: [E400, E401, E403, E409],
    requestExample: { name: 'Club Lead', description: 'Manages club operations' },
  },
  'GET /api/v1/roles/{id}': {
    summary: 'Get a role by id',
    description:
      'Returns role metadata, userCount, and granted permissions per module. Protected by DB permission roles:V.',
    auth: 'bearer',
    data: ref('RoleDetailResponse'),
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/roles/{id}': {
    summary: 'Update a role',
    description:
      'Updates display name or description (code is read-only; system roles cannot be renamed). Restricted to ADMIN with managesGlobalRoles and DB permission roles:E.',
    auth: 'bearer',
    data: ref('RoleResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { name: 'Head Instructor', description: 'Leads technical curriculum' },
  },
  'DELETE /api/v1/roles/{id}': {
    summary: 'Delete a custom role',
    description:
      'Deletes a custom role with zero active (non-deleted) users, atomically detaching roleId from any soft-deleted historical user rows. System roles and roles assigned to active users are refused with 409. Restricted to ADMIN with managesGlobalRoles and DB permission roles:D.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted role id.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a02'),
        deleted: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },
  'GET /api/v1/permissions': {
    summary: 'Get caller permissions and matrix',
    description:
      'Returns the caller effective permissions and application modules; callers holding roles:V also receive all roles and the full module x role matrix.',
    auth: 'bearer',
    data: ref('PermissionsMatrixResponse'),
    errors: [E401],
  },
  'PATCH /api/v1/permissions': {
    summary: 'Update role permission matrix',
    description:
      'Atomically updates module x role permissions (VCEDAP) and bumps pwdVersion plus revokes active sessions for every user holding an affected role. Restricted to ADMIN with managesGlobalRoles and DB permission roles:E.',
    auth: 'bearer',
    data: ref('PermissionsMatrixResponse'),
    errors: [E400, E401, E403],
    requestExample: { matrix: { evaluations: { INSTRUCTOR: 'VCE' } } },
  },

  // ── Wards ─────────────────────────────────────────────────────────────────
  'GET /api/v1/wards': {
    summary: 'List wards',
    description:
      'Paginated list of wards scoped to ADMIN province or MASTER assigned wards, filterable by search, status, provinceId, or classId.',
    auth: 'bearer',
    data: page(ref('WardResponse')),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'search',
        description: 'Substring match on code, name, or address.',
        schema: s('Search text.', 'Bến Nghé'),
      },
      {
        name: 'status',
        description: 'Filter by status.',
        schema: en('Status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
      },
      {
        name: 'classId',
        description: 'Filter wards hosting a class UUID.',
        schema: uuid('Class UUID.'),
      },
      {
        name: 'provinceId',
        description: 'Filter by province UUID.',
        schema: uuid('Province UUID.'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'POST /api/v1/wards': {
    summary: 'Create a ward (ADMIN)',
    description:
      'Creates a ward in the province with a server-generated read-only code (W-xxxxxxxx). Restricted to ADMIN with DB permission wards:C.',
    auth: 'bearer',
    roles: ['ADMIN'],
    status: 201,
    data: ref('WardResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { name: 'Phường Bến Nghé', address: '45 Lê Lợi, Q.1', status: 'ACTIVE' },
  },
  'GET /api/v1/wards/{id}': {
    summary: 'Get ward detail',
    description:
      'Returns ward details and assigned master summary. Foreign or unassigned wards answer the uniform 404.',
    auth: 'bearer',
    data: ref('WardResponse'),
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/wards/{id}': {
    summary: 'Update a ward (ADMIN)',
    description:
      'Updates ward name, address, or status (code is read-only and immutable). Restricted to ADMIN with DB permission wards:E.',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: ref('WardResponse'),
    errors: [E400, E401, E403, E404],
    requestExample: { name: 'Phường Đa Kao', status: 'ACTIVE' },
  },
  'DELETE /api/v1/wards/{id}': {
    summary: 'Delete a ward (ADMIN)',
    description:
      'Deletes an unused ward. Returns 409 when clubs, exams, users, or master assignments depend on it.',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted ward UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a05'),
        deleted: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },

  // ── Clubs ─────────────────────────────────────────────────────────────────
  'GET /api/v1/clubs': {
    summary: 'List clubs',
    description:
      'Paginated list of clubs scoped to ADMIN province or MASTER assigned wards, filterable by search, status, wardId, or classId.',
    auth: 'bearer',
    data: page(ref('ClubResponse')),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'search',
        description: 'Substring match on code, name, or address.',
        schema: s('Search text.', 'Tao Đàn'),
      },
      {
        name: 'status',
        description: 'Filter by status.',
        schema: en('Status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
      },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward UUID.') },
      {
        name: 'classId',
        description: 'Filter clubs containing a class UUID.',
        schema: uuid('Class UUID.'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'POST /api/v1/clubs': {
    summary: 'Create a club',
    description:
      'Creates a club inside an accessible ward with a server-generated read-only code (C-xxxxxxxx), required address, and optional monthlyTuition/scheduleSlots.',
    auth: 'bearer',
    status: 201,
    data: ref('ClubResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      wardId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a05',
      name: 'CLB Vovinam Tao Đàn',
      address: '12 Đường Võ Đạo, Q.1',
      monthlyTuition: 300000,
    },
  },
  'GET /api/v1/clubs/{id}': {
    summary: 'Get club detail',
    description:
      'Returns club details, class count, and assigned instructors. Foreign or unassigned clubs answer the uniform 404.',
    auth: 'bearer',
    data: ref('ClubResponse'),
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/clubs/{id}': {
    summary: 'Update a club',
    description:
      'Updates club name, address, wardId (same province), monthlyTuition, scheduleSlots, or status. Code remains read-only.',
    auth: 'bearer',
    data: ref('ClubResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { name: 'CLB Vovinam Tao Đàn 2', monthlyTuition: 350000 },
  },
  'PUT /api/v1/clubs/{id}': {
    summary: 'Replace club attributes and weekly schedule slots',
    description:
      'Full replacement update of mutable club metadata (name required; wardId, address, monthlyTuition, scheduleSlots, status reset when omitted). Code remains read-only.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: ref('ClubResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      name: 'CLB Vovinam Tao Đàn 2',
      wardId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a08',
      address: '12 Đường Võ Đạo, Q.1',
      monthlyTuition: 350000,
      status: 'ACTIVE',
      scheduleSlots: [{ weekday: 2, startTime: '18:00', endTime: '19:30' }],
    },
  },
  'DELETE /api/v1/clubs/{id}': {
    summary: 'Delete a club',
    description:
      'Deletes an unused club within caller scope. Returns 409 when classes, users, instructors, or exam records reference it.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted club UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a07'),
        deleted: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },
  'POST /api/v1/clubs/{id}/instructors': {
    summary: 'Assign an instructor to a club',
    description:
      'Assigns an active instructor to an additional club in club_instructors after verifying no cross-club weekly schedule overlap.',
    auth: 'bearer',
    status: 201,
    data: ref('ClubInstructorAssignmentResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { instructorId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a06' },
  },
  'DELETE /api/v1/clubs/{id}/instructors/{instructorId}': {
    summary: 'Unassign an instructor from a club',
    description:
      'Removes a club_instructors assignment when the instructor does not own active classes or upcoming scheduled sessions in that club.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['clubId', 'instructorId', 'unassigned'],
      properties: {
        clubId: s('Club UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a07'),
        instructorId: s('Instructor UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a06'),
        unassigned: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },
  'POST /api/v1/clubs/{id}/sync-schedules': {
    summary: 'Generate concrete training schedules for a club',
    description:
      'R3 club schedule sync: generates non-overlapping training_schedules across N weeks (1..16) from per-class scheduleSlots (falling back to ClassSchedule rows or club scheduleSlots).',
    auth: 'bearer',
    data: ref('SyncClubSchedulesResultResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { weeks: 4, startDate: '2026-12-21' },
  },

  // ── Venues ────────────────────────────────────────────────────────────────
  'GET /api/v1/venues': {
    summary: 'List training venues',
    description:
      'Paginated list of province-scoped training venues (R2 gap resolution), filterable by search, status, and provinceId.',
    auth: 'bearer',
    data: page(ref('VenueResponse')),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'search',
        description: 'Substring match on name, locationKey, or address.',
        schema: s('Search text.', 'Nhà thi đấu'),
      },
      {
        name: 'status',
        description: 'Filter by status.',
        schema: en('Status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
      },
      {
        name: 'provinceId',
        description: 'Filter by province UUID.',
        schema: uuid('Province UUID.'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'POST /api/v1/venues': {
    summary: 'Create a training venue',
    description:
      'Creates a province-scoped training venue with an automatically normalized locationKey when omitted.',
    auth: 'bearer',
    status: 201,
    data: ref('VenueResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { name: 'Nhà thi đấu Quận 1', address: '123 Nguyễn Du, Q.1' },
  },
  'GET /api/v1/venues/{id}': {
    summary: 'Get venue detail',
    description:
      'Returns venue metadata and reference counts within the caller province. Foreign venues answer 404.',
    auth: 'bearer',
    data: ref('VenueResponse'),
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/venues/{id}': {
    summary: 'Update a training venue',
    description: 'Updates venue name, locationKey, address, or status within the caller province.',
    auth: 'bearer',
    data: ref('VenueResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { address: '125 Nguyễn Du, Q.1' },
  },
  'DELETE /api/v1/venues/{id}': {
    summary: 'Delete a training venue',
    description:
      'Deletes an unused venue within the caller province. Returns 409 when classes or training schedules reference it.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted venue UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a08'),
        deleted: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },

  // ── Provinces, Organization & Lookups ─────────────────────────────────────
  'GET /api/v1/provinces': {
    summary: 'List provinces (read-only)',
    description:
      'Read-only paginated list of provinces scoped to the caller (R2 reference lookup; scoped callers see only their own province).',
    auth: 'bearer',
    data: page(ref('ProvinceResponse')),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'search',
        description: 'Substring match on code or name.',
        schema: s('Search text.', 'HCM'),
      },
      {
        name: 'status',
        description: 'Filter by status.',
        schema: en('Status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
      },
    ],
    errors: [E400, E401],
  },
  'GET /api/v1/organization/navigation': {
    summary: 'Get organization navigation tree',
    description:
      'Returns the hierarchical Province -> Wards -> Clubs tree filtered strictly to the caller allowed scope.',
    auth: 'bearer',
    data: ref('OrganizationNavigationResponse'),
    errors: [E401, E403],
  },
  'GET /api/v1/lookups': {
    summary: 'Get scoped UI lookups',
    description:
      'Returns scope-filtered reference lists (beltRanks, provinces, venues, wards, clubs, classes, instructors, roles) for UI dropdowns without leaking out-of-scope records or PII.',
    auth: 'bearer',
    data: ref('LookupsResponse'),
    errors: [E401],
  },

  // ── Masters ───────────────────────────────────────────────────────────────
  'GET /api/v1/masters': {
    summary: 'List master profiles',
    description:
      'Paginated list of master (Võ sư) profiles scoped to ADMIN province or MASTER assigned wards (0 assigned wards yields an empty dataset).',
    auth: 'bearer',
    data: page(ref('MasterResponse')),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'search',
        description: 'Substring match on name, email, phone, or qualification.',
        schema: s('Search text.', 'An'),
      },
      {
        name: 'status',
        description: 'Filter by status.',
        schema: en('Status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
      },
      { name: 'wardId', description: 'Filter by assigned ward UUID.', schema: uuid('Ward UUID.') },
      {
        name: 'classId',
        description: 'Filter masters overseeing a class UUID.',
        schema: uuid('Class UUID.'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'POST /api/v1/masters': {
    summary: 'Create a master profile',
    description:
      'Creates a master profile with optional email/phone, optional qualification, and zero or more assigned wards in master_wards.',
    auth: 'bearer',
    status: 201,
    data: ref('MasterResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      fullName: 'Nguyễn Minh An',
      email: 'master.an@example.com',
      phone: '0901234567',
      qualification: 'Chuẩn Hồng đai',
      wardIds: [],
    },
  },
  'GET /api/v1/masters/{id}': {
    summary: 'Get master detail',
    description:
      'Returns master profile and assigned wards. Out-of-scope masters answer the uniform 404.',
    auth: 'bearer',
    data: ref('MasterResponse'),
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/masters/{id}': {
    summary: 'Update a master profile',
    description:
      'Updates master details, status, or assigned wards. Setting status to PAUSED suspends the linked user account and revokes all active sessions.',
    auth: 'bearer',
    data: ref('MasterResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { phone: '0901234568', status: 'ACTIVE' },
  },
  'PUT /api/v1/masters/{id}/wards': {
    summary: 'Assign wards to a master',
    description:
      'Atomically replaces a master assigned wards in master_wards (pass an empty array for 0-ward isolation) and synchronizes any linked user account.',
    auth: 'bearer',
    data: ref('MasterResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { wardIds: ['c0a80101-7154-4b6d-8f3d-2f1e0d9c9a05'] },
  },
  'DELETE /api/v1/masters/{id}': {
    summary: 'Delete a master profile',
    description:
      'Deletes a master profile, suspends any linked login account, and revokes all active sessions.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted master UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a09'),
        deleted: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },

  // ── Instructors ───────────────────────────────────────────────────────────
  'GET /api/v1/instructors': {
    summary: 'List instructor profiles',
    description:
      'Paginated list of instructor profiles scoped to ADMIN province or MASTER assigned wards, filterable by search, status, clubId, wardId, or classId.',
    auth: 'bearer',
    data: page(ref('InstructorResponse')),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'search',
        description: 'Substring match on name, email, phone, or qualification.',
        schema: s('Search text.', 'Bảo'),
      },
      {
        name: 'status',
        description: 'Filter by status.',
        schema: en('Status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
      },
      {
        name: 'clubId',
        description: 'Filter by primary or assigned club UUID.',
        schema: uuid('Club UUID.'),
      },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward UUID.') },
      {
        name: 'classId',
        description: 'Filter instructors teaching a class UUID.',
        schema: uuid('Class UUID.'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'POST /api/v1/instructors': {
    summary: 'Create an instructor profile',
    description:
      'Creates an instructor profile attached to an accessible origin club. Email is optional when a login account is not yet provisioned.',
    auth: 'bearer',
    status: 201,
    data: ref('InstructorResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      clubId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a07',
      fullName: 'Trần Quốc Bảo',
      phone: '0901234567',
      qualification: 'HLV cấp II',
    },
  },
  'GET /api/v1/instructors/{id}': {
    summary: 'Get instructor detail',
    description:
      'Returns instructor profile and assigned clubs. Out-of-scope instructors answer the uniform 404.',
    auth: 'bearer',
    data: ref('InstructorResponse'),
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/instructors/{id}': {
    summary: 'Update an instructor profile',
    description:
      'Updates instructor contact details, qualification, or status (personId and origin clubId are immutable). Setting PAUSED suspends the linked user account and revokes active sessions.',
    auth: 'bearer',
    data: ref('InstructorResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { qualification: 'HLV cấp III', status: 'ACTIVE' },
  },
  'DELETE /api/v1/instructors/{id}': {
    summary: 'Delete an instructor profile',
    description:
      'Deletes an instructor profile when no active classes or upcoming schedules depend on them, suspending any linked login account and revoking active sessions.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted instructor UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a06'),
        deleted: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },

  // ── Students ──────────────────────────────────────────────────────────────
  'GET /api/v1/students/me': {
    summary: 'Own student profile (STUDENT)',
    description:
      'The profile linked to the calling STUDENT account (contact fields included). 404 until the club has created/approved the profile.',
    auth: 'bearer',
    roles: ['STUDENT'],
    data: Student,
    errors: [E401, E403, E404],
  },
  'PATCH /api/v1/students/me': {
    summary: 'Edit own contact details (STUDENT)',
    description:
      'Self-service edit of contact fields only (phone, address, emergency contact, medical notes). Identity fields (name, dob, gender), belt and status stay admin-managed.',
    auth: 'bearer',
    roles: ['STUDENT'],
    data: Student,
    errors: [E400, E401, E403, E404],
    requestExample: { phone: '+84901234567', address: '12 Nguyễn Trãi, Q.1, TP.HCM' },
  },
  'GET /api/v1/students': {
    summary: 'List student profiles',
    description:
      'Scope-filtered student directory: ADMIN sees province, MASTER sees assigned wards, INSTRUCTOR sees own-class students (contacts hidden), STUDENT/PARENT see self/linked profiles. Protected by DB permission students:V.',
    auth: 'bearer',
    data: page(Student),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'status',
        description: 'Filter by lifecycle status.',
        schema: en('Lifecycle status.', ['PENDING', 'ACTIVE', 'PAUSED', 'LEFT'], 'ACTIVE'),
      },
      {
        name: 'search',
        description: 'Case-insensitive substring match on student full name or code.',
        schema: s('Search substring.', 'Thảo'),
      },
      {
        name: 'classId',
        description: 'Limit to students currently enrolled in this class.',
        schema: uuid('Class id.'),
      },
      {
        name: 'clubId',
        description: 'Filter by club UUID.',
        schema: uuid('Club id.'),
      },
      {
        name: 'wardId',
        description: 'Filter by ward UUID.',
        schema: uuid('Ward id.'),
      },
      {
        name: 'rankId',
        description: 'Filter by current belt rank id.',
        schema: i('Belt rank id.', 1),
      },
    ],
    errors: [E400, E401, E403],
  },
  'POST /api/v1/students': {
    summary: 'Create a student profile',
    description:
      'Generates a unique read-only studentCode (VS-...), enforces dob and minor (<18) parentName/parentPhone validation, allows optional empty email, and optionally creates the initial class enrollment atomically with row lock. Protected by DB permission students:C.',
    auth: 'bearer',
    status: 201,
    data: Student,
    dataDescription:
      'The created profile plus the one-time inviteCode field (and enrollment summary when classId is provided).',
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      fullName: 'Võ Văn Thảo',
      dob: '2012-05-14',
      gender: 'MALE',
      phone: '0901234567',
      parentName: 'Võ Văn Bảo',
      parentPhone: '0909876543',
      medicalNotes: 'Mild asthma; inhaler in gym bag',
    },
  },
  'GET /api/v1/students/{id}': {
    summary: 'Student profile detail',
    description:
      'Role-scoped through ScopeService / ownership guard: STUDENT sees own profile, PARENT verified-linked children, INSTRUCTOR own-class students (contacts hidden), MASTER ward students, ADMIN province students. Foreign/unknown ids answer uniform 404.',
    auth: 'bearer',
    data: Student,
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/students/{id}': {
    summary: 'Update a student profile',
    description:
      'Updates student fields within caller scope while preserving immutable studentCode, personId, and currentBeltRankId (rank changes happen strictly via exam PASS). Re-validates minor (<18) parent fields.',
    auth: 'bearer',
    data: Student,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { status: 'ACTIVE', phone: '0901234567' },
  },
  'DELETE /api/v1/students/{id}': {
    summary: 'Soft-delete a student profile',
    description:
      'Marks the profile deleted and suspends the linked login account (revoking sessions). Financial and attendance history are retained. Repeating answers 404.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['deleted'],
      properties: { deleted: b('Constant true.', true) },
    },
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/students/{id}/invite-code': {
    summary: 'Regenerate the parent invite code',
    description:
      'Replaces the single-use invite code within caller scope. The old code stops working immediately.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: {
      type: 'object',
      required: ['inviteCode'],
      properties: { inviteCode: s('Fresh single-use 8-character code.', 'K7M2PQ4X') },
    },
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/students/{id}/parents': {
    summary: 'List linked parents for a student',
    description:
      'Lists parent and guardian links attached to a student within caller management scope (PROVINCE/WARD/CLUB). INSTRUCTOR, STUDENT, and PARENT callers receive 403; out-of-scope or missing students answer uniform 404.',
    auth: 'bearer',
    data: { type: 'array', items: ref('StudentParentLinkResponse') },
    errors: [E400, E401, E403, E404],
  },
  'DELETE /api/v1/students/{id}/parents/{parentUserId}': {
    summary: 'Unlink a parent from a student',
    description:
      'Removes a parent-student link (including verified links) within caller management scope (PROVINCE/WARD/CLUB) and records a sanitized parent_link_removed audit event. INSTRUCTOR, STUDENT, and PARENT callers receive 403; out-of-scope students or missing links answer uniform 404.',
    auth: 'bearer',
    query: [
      {
        name: 'reason',
        description: 'Optional audit reason for removing the parent-student link.',
        schema: s('Unlink reason.', 'Custody arrangement updated by guardian'),
      },
    ],
    data: {
      type: 'object',
      required: ['unlinked', 'studentId', 'parentUserId'],
      properties: {
        unlinked: b('Constant true.', true),
        studentId: uuid('Student profile UUID.'),
        parentUserId: uuid('Parent user UUID.'),
      },
    },
    errors: [E400, E401, E403, E404],
  },

  // ── Parents ───────────────────────────────────────────────────────────────
  'POST /api/v1/parents/link': {
    summary: 'Link a child by invite code (PARENT)',
    description:
      'Claims the single-use invite code and creates a VERIFIED parent-student link. The code is rotated away in the same transaction, so of two parents racing the same code exactly one wins (the loser sees the uniform 404). Linking the same child twice answers 409.',
    auth: 'bearer',
    roles: ['PARENT'],
    status: 201,
    data: Student,
    errors: [E400, E401, E403, E404, E409, E429],
    requestExample: { inviteCode: 'K7M2PQ4X' },
  },
  'GET /api/v1/parents/me/children': {
    summary: 'List linked children (PARENT)',
    description:
      'The verified-linked, non-deleted student profiles of the calling parent — the family screen.',
    auth: 'bearer',
    roles: ['PARENT'],
    data: { type: 'array', items: Student },
    errors: [E401, E403],
  },
  'DELETE /api/v1/parents/links/{studentId}': {
    summary: 'Unlink a child (PARENT)',
    description:
      'Removes an unverified link. Verified links (created via invite code) can only be removed by the club via DELETE /api/v1/students/{id}/parents/{parentUserId} — a self-unlink attempt answers 409 by design. Access to the child’s data ends immediately after an unlink.',
    auth: 'bearer',
    roles: ['PARENT'],
    data: {
      type: 'object',
      required: ['unlinked'],
      properties: { unlinked: b('Constant true.', true) },
    },
    errors: [E400, E401, E403, E404, E409],
  },

  // ── Classes ───────────────────────────────────────────────────────────────
  'GET /api/v1/classes': {
    summary: 'List classes',
    description:
      'Scope-filtered paginated class catalog with club, venue, instructor, and schedule slot metadata. Protected by DB permission classes:V.',
    auth: 'bearer',
    data: page(Class),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'status',
        description: 'Filter by lifecycle status.',
        schema: en('Lifecycle status.', ['ACTIVE', 'PAUSED', 'ARCHIVED'], 'ACTIVE'),
      },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      {
        name: 'instructorId',
        description: 'Filter by instructor User UUID or Instructor profile UUID.',
        schema: uuid('Instructor id.'),
      },
      {
        name: 'search',
        description: 'Case-insensitive substring match on class name, location, or club name.',
        schema: s('Search substring.', 'Cơ bản'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'GET /api/v1/classes/{id}': {
    summary: 'Class detail',
    description:
      'One class within caller scope with club, venue, schedules, and current active enrollment count.',
    auth: 'bearer',
    data: Class,
    dataDescription: 'Class with `activeEnrollmentCount` present.',
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/classes': {
    summary: 'Create a class',
    description:
      'Creates a class requiring active clubId, active same-province defaultVenueId/venueId, active instructor assigned to the same club, capacity >= 1, and defaultTuition >= 0.',
    auth: 'bearer',
    status: 201,
    data: Class,
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      clubId: '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
      name: 'Cơ bản A1 — Thứ 3/5',
      instructorId: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
      defaultVenueId: '4a0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
      capacity: 30,
      defaultTuition: 400000,
    },
  },
  'PATCH /api/v1/classes/{id}': {
    summary: 'Update a class',
    description:
      'Updates class metadata within caller scope. Enforces club-assigned active instructor, same-province active venue, and capacity-shrink checks against current and future scheduled enrollments (409).',
    auth: 'bearer',
    data: Class,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { capacity: 35 },
  },
  'DELETE /api/v1/classes/{id}': {
    summary: 'Delete an unused class',
    description:
      'Deletes a class only when it has no enrollments, schedules, or dependent records (returns 409 otherwise; use PAUSED/ARCHIVED status to retire active classes).',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
        deleted: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },

  // ── Enrollments ───────────────────────────────────────────────────────────
  'POST /api/v1/enrollments': {
    summary: 'Enroll a student',
    description:
      'Enrolls an ACTIVE student into an ACTIVE class starting on joinedOn (YYYY-MM-DD, Vietnam timezone). Enforces FOR UPDATE class lock, interval capacity over [joinedOn, leftOn), GiST non-overlap (409), and rejects backdating into closed attendance sessions (409).',
    auth: 'bearer',
    status: 201,
    data: Enrollment,
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      studentId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      joinedOn: '2026-12-17',
    },
  },
  'GET /api/v1/enrollments': {
    summary: 'List enrollments',
    description:
      'Scope-filtered paginated enrollment ledger (newest first), filterable by class, student, club, ward, and derived status (UPCOMING|ACTIVE|LEFT|CANCELLED).',
    auth: 'bearer',
    data: page(Enrollment),
    query: [
      pageParam('page'),
      pageParam('limit'),
      { name: 'classId', description: 'Filter by class.', schema: uuid('Class id.') },
      { name: 'studentId', description: 'Filter by student.', schema: uuid('StudentProfile id.') },
      { name: 'clubId', description: 'Filter by club.', schema: uuid('Club id.') },
      { name: 'wardId', description: 'Filter by ward.', schema: uuid('Ward id.') },
      {
        name: 'status',
        description: 'Filter by derived lifecycle status.',
        schema: en('Derived status.', ['UPCOMING', 'ACTIVE', 'LEFT', 'CANCELLED'], 'ACTIVE'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'POST /api/v1/enrollments/batch-transfer': {
    summary: 'Batch-transfer enrollments to another class',
    description:
      'Sorts deduplicated enrollment IDs and atomically closes each old enrollment on effectiveDate while opening a new enrollment in targetClassId. Returns { updated, skipped, failedIds, errors }; failures preserve old enrollments.',
    auth: 'bearer',
    data: ref('BatchTransferResultResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      targetClassId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      ids: ['a1b2c3d4-2222-4bad-9bdd-2b0d7b3dcb6d'],
      effectiveDate: '2026-12-20',
    },
  },
  'GET /api/v1/enrollments/{id}': {
    summary: 'Get an enrollment by id',
    description:
      'Returns one enrollment record within caller scope (foreign or unknown ids answer uniform 404).',
    auth: 'bearer',
    data: Enrollment,
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/enrollments/{id}': {
    summary: 'Set enrollment leftOn date',
    description:
      'Closes an enrollment on leftOn (YYYY-MM-DD, strictly after joinedOn), rejecting dates on or before existing attendance entries (409).',
    auth: 'bearer',
    data: Enrollment,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { leftOn: '2027-01-15' },
  },
  'DELETE /api/v1/enrollments/{id}': {
    summary: 'Cancel an unused future enrollment',
    description:
      'Cancels ONLY an unstarted future enrollment (joinedOn > today in Vietnam time and 0 attendance entries), recording cancelledAt, cancelledBy, and cancellationReason.',
    auth: 'bearer',
    query: [
      {
        name: 'reason',
        description: 'Required cancellation reason (2..500 chars).',
        required: true,
        schema: s('Cancellation reason.', 'Student switched schedule before start date'),
      },
    ],
    data: Enrollment,
    errors: [E400, E401, E403, E404, E409],
  },

  // ── Training Schedules ────────────────────────────────────────────────────
  'GET /api/v1/schedules': {
    summary: 'List concrete training schedules',
    description:
      'Role-scoped paginated training_schedules list, filterable by classId, clubId, venueId, status, month, date range, and search.',
    auth: 'bearer',
    data: page(ref('TrainingScheduleResponse')),
    query: [
      pageParam('page'),
      pageParam('limit'),
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'venueId', description: 'Filter by venue UUID.', schema: uuid('Venue id.') },
      {
        name: 'status',
        description: 'Filter by schedule status.',
        schema: en('Schedule status.', ['SCHEDULED', 'COMPLETED', 'CANCELLED'], 'SCHEDULED'),
      },
      {
        name: 'month',
        description: 'Filter by Vietnam calendar month YYYY-MM.',
        schema: s('Month.', '2026-12'),
      },
      {
        name: 'fromDate',
        description: 'Inclusive start date YYYY-MM-DD.',
        schema: d('From date.', '2026-12-01'),
      },
      {
        name: 'toDate',
        description: 'Inclusive end date YYYY-MM-DD.',
        schema: d('To date.', '2026-12-31'),
      },
      {
        name: 'search',
        description: 'Substring search on class, venue, or instructor name.',
        schema: s('Search substring.', 'Cơ bản'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'POST /api/v1/schedules': {
    summary: 'Create single or recurring training schedules',
    description:
      'Creates 1..16 weekly training_schedules occurrences from Vietnam local sessionDate + HH:mm times, deriving the class instructor and rejecting class/instructor/venue overlaps (409).',
    auth: 'bearer',
    status: 201,
    data: ref('TrainingScheduleResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      sessionDate: '2026-12-21',
      startTime: '18:00',
      endTime: '19:30',
      repeatWeeks: 1,
    },
  },
  'GET /api/v1/schedules/{id}': {
    summary: 'Get a training schedule by id',
    description:
      'Returns one training schedule within caller scope (foreign or unknown ids answer uniform 404).',
    auth: 'bearer',
    data: ref('TrainingScheduleResponse'),
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/schedules/{id}': {
    summary: 'Update a training schedule',
    description:
      'Updates date, time, venue, or status of a schedule within caller scope. Rejects edits (409) when attendance entries, closed sessions, or leave requests exist, and rejects overlaps (409).',
    auth: 'bearer',
    data: ref('TrainingScheduleResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { startTime: '18:30', endTime: '20:00' },
  },
  'DELETE /api/v1/schedules/{id}': {
    summary: 'Delete an unused training schedule',
    description:
      'Deletes a training schedule within caller scope. Rejects deletes (409) when attendance entries, closed sessions, or leave requests exist.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted schedule UUID.', 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
        deleted: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },

  // ── Attendance ────────────────────────────────────────────────────────────
  'GET /api/v1/attendance': {
    summary: 'List attendance entries',
    description:
      'Paginated attendance entries filtered by classId, studentId, scheduleId, status, month, or search. Scoped via ScopeService (PROVINCE/WARD/CLUB/ASSIGNED/SELF) and ownership guard; probing a foreign studentId answers 404.',
    auth: 'bearer',
    data: page(AttendanceEntry),
    query: [
      pageParam('page'),
      pageParam('limit'),
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class UUID.') },
      {
        name: 'studentId',
        description: 'Filter by student UUID (ownership-checked).',
        schema: uuid('StudentProfile UUID.'),
      },
      {
        name: 'scheduleId',
        description: 'Filter by training schedule UUID.',
        schema: uuid('TrainingSchedule UUID.'),
      },
      {
        name: 'status',
        description: 'Filter by attendance entry status.',
        schema: en(
          'Attendance status.',
          ['UNMARKED', 'PRESENT', 'LATE', 'ABSENT', 'EXCUSED'],
          'PRESENT',
        ),
      },
      {
        name: 'month',
        description: 'Filter by month YYYY-MM.',
        schema: s('Month bucket.', '2026-09'),
      },
      {
        name: 'search',
        description: 'Search student name/code or class name.',
        schema: s('Search term.', 'Thảo'),
      },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/attendance/{id}': {
    summary: 'Get attendance entry detail',
    description:
      'Returns one attendance entry with its append-only attendance_changes audit trail. Foreign or unknown ids answer uniform 404.',
    auth: 'bearer',
    data: {
      type: 'object',
      allOf: [AttendanceEntry],
      properties: {
        changes: { type: 'array', items: AttendanceChange },
      },
    },
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/attendance-workflow/dates': {
    summary: 'List training dates for attendance workflow',
    description:
      'Returns distinct calendar dates that have non-cancelled training schedules within caller scope along with open/closed session counts.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: {
      type: 'object',
      required: ['dates', 'items'],
      properties: {
        dates: { type: 'array', items: d('Date YYYY-MM-DD.', '2026-09-22') },
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['date', 'totalSessions', 'openSessions', 'closedSessions'],
            properties: {
              date: d('Date YYYY-MM-DD.', '2026-09-22'),
              totalSessions: i('Total scheduled sessions on date.', 3),
              openSessions: i('Open sessions.', 2),
              closedSessions: i('Closed sessions.', 1),
            },
          },
        },
      },
    },
    query: [
      { name: 'month', description: 'Optional month YYYY-MM.', schema: s('Month.', '2026-09') },
      { name: 'classId', description: 'Optional class UUID.', schema: uuid('Class UUID.') },
      { name: 'clubId', description: 'Optional club UUID.', schema: uuid('Club UUID.') },
    ],
    errors: [E400, E401, E403],
  },
  'GET /api/v1/attendance-workflow/sessions': {
    summary: 'List scheduled sessions on a date',
    description:
      'Lists non-cancelled training schedules on the requested YYYY-MM-DD date within caller scope, including attendance session lock state and pending unlock requests.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: {
      type: 'object',
      required: ['date', 'items', 'total'],
      properties: {
        date: d('Requested date YYYY-MM-DD.', '2026-09-22'),
        items: { type: 'array', items: AttendanceWorkflowSession },
        total: i('Matching schedules count.', 2),
      },
    },
    query: [
      {
        name: 'date',
        description: 'Target calendar date YYYY-MM-DD.',
        required: true,
        schema: d('Date YYYY-MM-DD.', '2026-09-22'),
      },
      { name: 'classId', description: 'Optional class UUID.', schema: uuid('Class UUID.') },
      { name: 'clubId', description: 'Optional club UUID.', schema: uuid('Club UUID.') },
    ],
    errors: [E400, E401, E403],
  },
  'GET /api/v1/attendance-workflow/sessions/{id}': {
    summary: 'Get attendance workflow roster for a schedule',
    description:
      'Returns the scheduled session metadata, eligible enrolled roster on sessionDate (with current entry status and approved leave indicator), summary counts, and attendance_changes trail.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: AttendanceWorkflowRoster,
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/attendance-workflow/sessions/{id}/present': {
    summary: 'Mark students present or late in an open session',
    description:
      'Marks selected enrolled students as PRESENT or LATE while the session is OPEN and startsAt <= now. R6 hardening: if the session was previously unlocked, every mark modification also writes a CORRECTION row to attendance_changes referencing the unlock request.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: {
      type: 'object',
      required: ['scheduleId', 'status', 'postUnlockTracked', 'items'],
      properties: {
        scheduleId: s('TrainingSchedule UUID.', 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
        status: en('Session state.', ['OPEN', 'CLOSED'], 'OPEN'),
        postUnlockTracked: b(
          'True when session was previously unlocked and edits are logged.',
          false,
        ),
        items: { type: 'array', items: { type: 'object' } },
      },
    },
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      studentIds: ['c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'],
      status: 'PRESENT',
      note: 'On time',
    },
  },
  'POST /api/v1/attendance-workflow/sessions/{id}/undo': {
    summary: 'Undo a PRESENT or LATE mark in an open session',
    description:
      'Reverts a PRESENT or LATE entry back to UNMARKED while the session is OPEN, requiring a reason and appending an UNDO entry to append-only attendance_changes.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: {
      type: 'object',
      required: ['entry', 'change'],
      properties: {
        entry: {
          type: 'object',
          required: ['id', 'scheduleId', 'studentId', 'status'],
          properties: {
            id: s('Entry UUID.', 'c3d4e5f6-4444-4bad-9bdd-2b0d7b3dcb6d'),
            scheduleId: s('Schedule UUID.', 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
            studentId: s('Student UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'),
            status: en('Updated status.', ['UNMARKED'], 'UNMARKED'),
          },
        },
        change: AttendanceChange,
      },
    },
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      studentId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
      reason: 'Marked wrong student by mistake',
    },
  },
  'POST /api/v1/attendance-workflow/sessions/{id}/close': {
    summary: 'Close attendance session and auto-fill unmarked students',
    description:
      'After endsAt <= now, fills all UNMARKED eligible students as EXCUSED (if an APPROVED leave request exists for scheduleId) or ABSENT, locks the session to CLOSED, and marks the training schedule COMPLETED.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: {
      type: 'object',
      required: [
        'scheduleId',
        'status',
        'scheduleStatus',
        'excusedCount',
        'absentCount',
        'alreadyMarkedCount',
        'totalStudents',
      ],
      properties: {
        scheduleId: s('Schedule UUID.', 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
        status: en('Session state.', ['CLOSED'], 'CLOSED'),
        scheduleStatus: en('Schedule state.', ['COMPLETED'], 'COMPLETED'),
        closedAt: dt('Close timestamp.', '2026-09-22T12:35:00.000Z'),
        closedBy: s('User UUID who closed the session.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
        excusedCount: i('Auto-marked EXCUSED.', 1),
        absentCount: i('Auto-marked ABSENT.', 2),
        alreadyMarkedCount: i('Previously marked entries.', 12),
        totalStudents: i('Total eligible enrolled students.', 15),
      },
    },
    errors: [E400, E401, E403, E404, E409],
    requestExample: { confirm: true },
  },
  'POST /api/v1/attendance-workflow/sessions/{id}/correct': {
    summary: 'Correct an entry in a CLOSED attendance session',
    description:
      'ADMIN or scoped MASTER corrects an entry in a CLOSED session (never back to UNMARKED) with a mandatory reason and writes an immutable CORRECTION row to attendance_changes.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: {
      type: 'object',
      required: ['entry', 'change'],
      properties: {
        entry: { type: 'object' },
        change: AttendanceChange,
      },
    },
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      studentId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
      status: 'EXCUSED',
      reason: 'Approved medical excuse submitted late',
    },
  },
  'POST /api/v1/attendance-workflow/sessions/{id}/unlock-request': {
    summary: 'Request reopening a CLOSED attendance session',
    description:
      'Creates a PENDING attendance_unlock_requests row for a CLOSED session. Rejects duplicate pending requests on the same schedule with 409.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    status: 201,
    data: AttendanceUnlockRequest,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { reason: 'Power outage delayed roll call entry' },
  },
  'POST /api/v1/attendance-workflow/sessions/{id}/unlock-approve': {
    summary: 'Approve or reject a session unlock request',
    description:
      'ADMIN or scoped MASTER approves or rejects a pending unlock request. On APPROVED, atomically reopens the session to OPEN, stamps unlockedAt/unlockedBy/unlockRequestId, restores schedule status to SCHEDULED, and writes an UNLOCK audit trail entry.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: {
      type: 'object',
      required: ['unlockRequest', 'scheduleId', 'sessionStatus'],
      properties: {
        unlockRequest: AttendanceUnlockRequest,
        scheduleId: s('Schedule UUID.', 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
        sessionStatus: en('Resulting session status.', ['OPEN', 'CLOSED'], 'OPEN'),
        unlockedAt: dt('Unlock timestamp (nullable when rejected).', '2026-09-22T14:00:00.000Z'),
        unlockedBy: ns('Unlocker user UUID.', '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f'),
      },
    },
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      decision: 'APPROVED',
      reason: 'Approved same-day attendance correction',
    },
  },
  'GET /api/v1/students/{id}/attendance': {
    summary: 'Attendance history of a student',
    description:
      'Paginated attendance records (newest session first) with class names. Scoped by the ownership guard: own (STUDENT), linked children (PARENT), currently taught students (INSTRUCTOR), all (ADMIN); optional date window.',
    auth: 'bearer',
    data: page(attendanceHistoryItem),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'from',
        description: 'Only sessions on/after this date (ISO).',
        schema: d('From date.', '2026-09-01'),
      },
      {
        name: 'to',
        description: 'Only sessions on/before this date (ISO).',
        schema: d('To date.', '2026-09-30'),
      },
    ],
    errors: [E400, E401, E404],
  },
  'GET /api/v1/attendance/summary': {
    summary: 'Monthly attendance summary of a student',
    description:
      'PRESENT/LATE/ABSENT/EXCUSED counts for one student and month bucket, ownership-guard scoped.',
    auth: 'bearer',
    data: attendanceSummaryData,
    query: [
      {
        name: 'studentId',
        description: 'StudentProfile to summarize.',
        required: true,
        schema: uuid('StudentProfile id.'),
      },
      {
        name: 'month',
        description: 'Month bucket YYYY-MM.',
        required: true,
        schema: s('Month bucket.', '2026-09'),
      },
    ],
    errors: [E400, E401, E404],
  },

  // ── Belts ─────────────────────────────────────────────────────────────────
  'GET /api/v1/belt-ranks': {
    summary: 'List belt ranks',
    description:
      'The rank catalog ordered by orderIndex (the promotion ladder), with optional search, status, and rankGroup filters. Readable by any role with ranks:V.',
    auth: 'bearer',
    data: { type: 'array', items: BeltRank },
    query: [
      {
        name: 'search',
        description: 'Search by code, name, or description.',
        schema: s('Search term.', 'Vang'),
      },
      {
        name: 'status',
        description: 'Filter by activity state.',
        schema: en('Activity state.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
      },
      {
        name: 'rankGroup',
        description: 'Filter by rank group.',
        schema: en('Rank group.', ['LAM', 'VANG', 'DO', 'HUYEN'], 'VANG'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'GET /api/v1/belt-ranks/{id}': {
    summary: 'Belt rank detail',
    description: 'Returns a single belt rank by integer id.',
    auth: 'bearer',
    data: BeltRank,
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/belt-ranks': {
    summary: 'Create a belt rank',
    description:
      'Adds a rung to the ladder (ranks:C). code and orderIndex/level are unique (distinct 409 messages tell which one collided).',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    status: 201,
    data: BeltRank,
    errors: [E400, E401, E403, E409],
    requestExample: {
      code: 'VANG_3',
      name: 'Vai đai vàng đệ tam',
      rankGroup: 'VANG',
      orderIndex: 6,
      color: '#FFD700',
    },
  },
  'PATCH /api/v1/belt-ranks/{id}': {
    summary: 'Update a belt rank',
    description:
      'Renames, updates color/description, reorders, or pauses/activates a rank (ranks:E). Changing orderIndex/level while referenced by students, exams, proposals, or history returns 409.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: BeltRank,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { description: 'Vai đai vàng đệ tam (hiệu chỉnh)' },
  },
  'DELETE /api/v1/belt-ranks/{id}': {
    summary: 'Delete an unused belt rank (ADMIN)',
    description:
      'Deletes a belt rank (ranks:D) only when unreferenced by students, exams, proposals, candidates, or belt history (409 otherwise).',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: i('Deleted BeltRank id.', 9),
        deleted: b('Deletion confirmation.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },

  // ── Exams ─────────────────────────────────────────────────────────────────
  'GET /api/v1/belt-exams': {
    summary: 'List belt exams',
    description:
      'Paginated scope-filtered exam catalog (soonest first) with target rank, organizing unit, approval state, completion, and lock metadata.',
    auth: 'bearer',
    data: page(BeltExam),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'status',
        description: 'Filter by lifecycle or approval status.',
        schema: en(
          'Exam status.',
          ['DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED', 'PENDING', 'APPROVED', 'REJECTED'],
          'OPEN',
        ),
      },
      {
        name: 'approvalStatus',
        description: 'Filter by v20 approval status.',
        schema: en('Approval status.', ['PENDING', 'APPROVED', 'REJECTED'], 'APPROVED'),
      },
      {
        name: 'provinceId',
        description: 'Filter by Province UUID.',
        schema: uuid('Province UUID.'),
      },
      { name: 'wardId', description: 'Filter by Ward UUID.', schema: uuid('Ward UUID.') },
      {
        name: 'hostClubId',
        description: 'Filter by host Club UUID.',
        schema: uuid('Host Club UUID.'),
      },
      {
        name: 'examScope',
        description: 'Filter by exam scope.',
        schema: en('Exam scope.', ['PROVINCE', 'WARD', 'CLUB'], 'WARD'),
      },
      {
        name: 'search',
        description: 'Search by code, title, or location.',
        schema: s('Search term.', 'vang'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'GET /api/v1/belt-exams/{id}': {
    summary: 'Belt exam detail',
    description:
      'One scope-checked exam with its target rank, organizing unit, approval trail, lock metadata, registeredCount, and candidateCount.',
    auth: 'bearer',
    data: BeltExam,
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/belt-exams': {
    summary: 'Create a belt exam',
    description:
      'Creates a belt exam in DRAFT / PENDING approval state (exams:C). Target rank must be active and organizing province/ward/hostClub must match caller scope.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    status: 201,
    data: BeltExam,
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      title: 'Kỳ thi thăng đai vàng — tháng 3',
      examDate: '2026-03-28',
      startTime: '08:00',
      targetRankId: 4,
      feeAmount: 150000,
      registrationDeadline: '2026-03-20',
      capacity: 40,
    },
  },
  'PATCH /api/v1/belt-exams/{id}': {
    summary: 'Update a belt exam',
    description:
      'Edits exam metadata or lifecycle while not rejected, completed, or locked (exams:E). Increments version.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: BeltExam,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { location: 'Nhà thi đấu Q.1' },
  },
  'DELETE /api/v1/belt-exams/{id}': {
    summary: 'Delete an unused belt exam',
    description:
      'Deletes a belt exam (exams:D) only when it has no registrations, candidates, or results and is not completed/locked (409 otherwise).',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted BeltExam UUID.', 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d'),
        deleted: b('Deletion confirmation.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },
  'POST /api/v1/belt-exams/{id}/actions/approve': {
    summary: 'Approve a belt exam',
    description:
      'Approves a PENDING belt exam with optimistic locking (`expectedVersion`), moving DRAFT to OPEN so candidates can be added.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: BeltExam,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { expectedVersion: 1, reason: 'Đủ điều kiện tổ chức' },
  },
  'POST /api/v1/belt-exams/{id}/actions/reject': {
    summary: 'Reject a belt exam',
    description:
      'Rejects a PENDING belt exam with mandatory reason and optimistic locking (`expectedVersion`), moving it to CANCELLED.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: BeltExam,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { expectedVersion: 1, reason: 'Chưa đủ hội đồng giám khảo' },
  },
  'GET /api/v1/belt-exams/{id}/candidates': {
    summary: 'List belt exam candidates',
    description:
      'Paginated, role-scoped list of exam candidates with club, source ward, guest flag, fee, invoice link, and approval status.',
    auth: 'bearer',
    data: page(ExamCandidate),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'approvalStatus',
        description: 'Filter by candidate approval state.',
        schema: en('Candidate approval state.', ['PENDING', 'APPROVED', 'REJECTED'], 'APPROVED'),
      },
      { name: 'clubId', description: 'Filter by Club UUID.', schema: uuid('Club UUID.') },
      {
        name: 'sourceWardId',
        description: 'Filter by source Ward UUID.',
        schema: uuid('Source Ward UUID.'),
      },
      {
        name: 'search',
        description: 'Search by student name or studentCode.',
        schema: s('Search term.', 'Thao'),
      },
    ],
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/belt-exams/{id}/candidates': {
    summary: 'Add belt exam candidates',
    description:
      'Adds students to exam_candidates for an APPROVED, uncompleted exam. Same-ward/internal candidates auto-approve (APPROVED); guest candidates from other wards enter PENDING awaiting organizer review.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    status: 201,
    data: {
      type: 'object',
      required: ['examId', 'addedCount', 'items'],
      properties: {
        examId: s('BeltExam UUID.', 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d'),
        addedCount: i('Number of candidates added.', 1),
        items: { type: 'array', items: ExamCandidate },
      },
    },
    errors: [E400, E401, E403, E404, E409],
    requestExample: { studentIds: ['c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'] },
  },
  'POST /api/v1/belt-exams/{id}/candidates/review': {
    summary: 'Review guest belt exam candidates',
    description:
      'Organizing unit approves or rejects PENDING guest candidates (reason required on REJECTED). Enforces exam capacity on approval.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: {
      type: 'object',
      required: ['examId', 'decision', 'updatedCount', 'items'],
      properties: {
        examId: s('BeltExam UUID.', 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d'),
        decision: en('Review decision.', ['APPROVED', 'REJECTED'], 'APPROVED'),
        updatedCount: i('Number of candidates updated.', 1),
        items: { type: 'array', items: ExamCandidate },
      },
    },
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      candidateIds: ['e1b2c3d4-5555-4bad-9bdd-2b0d7b3dcb6d'],
      decision: 'APPROVED',
      reason: 'Đủ điều kiện tham dự',
    },
  },
  'POST /api/v1/belt-exams/{id}/send-fees': {
    summary: 'Send exam fee invoices',
    description:
      'Idempotently generates EXAM_FEE invoices for all APPROVED candidates with fee > 0 and no invoice yet, stamping invoiceId and feeSentAt atomically.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: {
      type: 'object',
      required: ['examId', 'createdCount', 'skippedAlreadySent', 'skippedZeroFee', 'invoiceIds'],
      properties: {
        examId: s('BeltExam UUID.', 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d'),
        createdCount: i('Invoices created in this run.', 5),
        skippedAlreadySent: i('Candidates skipped because invoiceId is already set.', 0),
        skippedZeroFee: i('Candidates skipped because exam fee is 0.', 0),
        invoiceIds: { type: 'array', items: { type: 'string', format: 'uuid' } },
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },
  'POST /api/v1/belt-exams/{id}/complete': {
    summary: 'Complete a belt exam',
    description:
      'Marks an APPROVED exam completed (completedAt/completedBy, status=COMPLETED), unlocking score entry and import.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: BeltExam,
    errors: [E400, E401, E403, E404, E409],
  },
  'POST /api/v1/belt-exams/{id}/lock-results': {
    summary: 'Lock exam results',
    description:
      'Locks exam results (resultsLocked=true) once the exam is completed, blocking further score entry, edits, imports, or approvals.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: BeltExam,
    errors: [E400, E401, E403, E404, E409],
  },
  'POST /api/v1/belt-exams/{id}/unlock-results': {
    summary: 'Unlock exam results (ADMIN)',
    description:
      'ADMIN-only action to reopen locked exam results with a mandatory reason, recording resultsUnlockedAt/resultsUnlockedBy.',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: BeltExam,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { reason: 'Phúc khảo và cập nhật lại điểm đối kháng' },
  },

  // ── Exam Results ──────────────────────────────────────────────────────────
  'GET /api/v1/exam-results/template': {
    summary: 'Download exam result CSV template',
    description:
      'Downloads the UTF-8 BOM CSV template (mau_ket_qua_thi_vovinam.csv) with studentCode, 4 score columns, and note.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    rawContentType: 'text/csv; charset=utf-8',
    dataDescription: 'UTF-8 BOM CSV template file.',
    errors: [E401, E403],
  },
  'POST /api/v1/exam-results/import': {
    summary: 'Bulk import exam results',
    description:
      'Validates unlocked completed exam, candidate eligibility, enrollment on examDate, and finite non-negative scores; creates PENDING ExamResult rows and reports per-row validation errors.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: {
      type: 'object',
      required: ['examId', 'totalRows', 'createdCount', 'failedCount', 'createdIds', 'errors'],
      properties: {
        examId: s('BeltExam UUID.', 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d'),
        totalRows: i('Total rows processed.', 2),
        createdCount: i('Rows imported successfully.', 1),
        failedCount: i('Rows rejected with per-row errors.', 1),
        createdIds: { type: 'array', items: { type: 'string', format: 'uuid' } },
        errors: {
          type: 'array',
          items: {
            type: 'object',
            required: ['rowNumber', 'studentCode', 'message'],
            properties: {
              rowNumber: i('1-based row index.', 2),
              studentCode: s('Student code on the row.', 'VS-MISSING'),
              message: s('Validation error message.', 'Student not found'),
            },
          },
        },
      },
    },
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      examId: 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d',
      rows: [
        {
          studentCode: 'VS-A7K2M9Q4',
          quyenScore: 8.5,
          theoryFitnessScore: 8.0,
          basicScore: 8.5,
          sparringScore: 8.0,
          note: 'Đạt yêu cầu',
        },
      ],
    },
  },
  'GET /api/v1/exam-results': {
    summary: 'List exam results',
    description:
      'Paginated, role-scoped exam results with optional examId, studentId, classId, status, and search filters.',
    auth: 'bearer',
    data: page(ExamResult),
    query: [
      pageParam('page'),
      pageParam('limit'),
      { name: 'examId', description: 'Filter by BeltExam UUID.', schema: uuid('BeltExam UUID.') },
      {
        name: 'studentId',
        description: 'Filter by StudentProfile UUID.',
        schema: uuid('StudentProfile UUID.'),
      },
      { name: 'classId', description: 'Filter by Class UUID.', schema: uuid('Class UUID.') },
      {
        name: 'status',
        description: 'Filter by decision status.',
        schema: en('Result status.', ['PENDING', 'PASS', 'FAIL', 'REJECTED'], 'PENDING'),
      },
      {
        name: 'search',
        description: 'Search by student, class, exam, or note.',
        schema: s('Search term.', 'Thao'),
      },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/exam-results/{id}': {
    summary: 'Exam result detail',
    description: 'Returns a single scope-checked ExamResult by UUID.',
    auth: 'bearer',
    data: ExamResult,
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/exam-results': {
    summary: 'Create an exam result',
    description:
      'Enters 4 finite non-negative scores for an APPROVED, completed, unlocked exam. Verifies active enrollment on examDate and optional APPROVED proposal matching (student, class, rank).',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    status: 201,
    data: ExamResult,
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      examId: 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d',
      studentId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      quyenScore: 8.5,
      theoryFitnessScore: 8.0,
      basicScore: 8.5,
      sparringScore: 7.5,
      note: 'Good technique',
    },
  },
  'PATCH /api/v1/exam-results/{id}': {
    summary: 'Update a pending exam result',
    description:
      'Updates scores, class, proposal, or note while the result is PENDING and the exam results are unlocked.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: ExamResult,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { sparringScore: 8.0, note: 'Adjusted sparring score' },
  },
  'DELETE /api/v1/exam-results/{id}': {
    summary: 'Delete a pending exam result',
    description:
      'Deletes a PENDING exam result while exam results are unlocked. Decided (PASS/FAIL/REJECTED) results cannot be deleted.',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted ExamResult UUID.', 'f1b2c3d4-6666-4bad-9bdd-2b0d7b3dcb6d'),
        deleted: b('Deletion confirmation.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },
  'POST /api/v1/exam-results/{id}/actions/approve': {
    summary: 'Approve exam result as PASS or FAIL (ADMIN)',
    description:
      'ADMIN-only official decision with optimistic locking (`expectedVersion`). FAIL requires reason and awards no rank. PASS appends 1 BeltHistory row and promotes students.currentBeltRankId only if the awarded rank is higher and no newer BeltHistory exists after examDate.',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: ExamResult,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { outcome: 'PASS', expectedVersion: 1 },
  },
  'POST /api/v1/exam-results/{id}/actions/reject': {
    summary: 'Reject an exam result (ADMIN)',
    description:
      'ADMIN-only final rejection with mandatory reason and optimistic locking (`expectedVersion`). REJECTED is permanent and prevents re-entry for the same (examId, studentId).',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: ExamResult,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { expectedVersion: 1, reason: 'Sai đối tượng dự thi' },
  },

  // ── Belt History ──────────────────────────────────────────────────────────
  'GET /api/v1/belt-history': {
    summary: 'List belt promotion history',
    description:
      'Paginated, role-scoped read of append-only belt promotions ordered newest awardedOn first.',
    auth: 'bearer',
    data: page(BeltHistory),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'studentId',
        description: 'Filter by StudentProfile UUID.',
        schema: uuid('StudentProfile UUID.'),
      },
      { name: 'classId', description: 'Filter by Class UUID.', schema: uuid('Class UUID.') },
      {
        name: 'rankId',
        description: 'Filter by BeltRank integer id.',
        schema: { type: 'integer', minimum: 1 },
      },
      {
        name: 'search',
        description: 'Search by student, rank, or note.',
        schema: s('Search term.', 'Vang'),
      },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/belt-history/{id}': {
    summary: 'Belt history entry detail',
    description: 'Returns a single scope-checked BeltHistory entry by UUID.',
    auth: 'bearer',
    data: BeltHistory,
    errors: [E400, E401, E403, E404],
  },

  // ── Tuition Rates & Tuition Relief (V20-07) ──────────────────────────────
  'GET /api/v1/tuition': {
    summary: 'List tuition rates',
    description:
      'Role- and scope-filtered list of per-class monthly tuition rates. Supports filters by classId, status, period/month, and search.',
    auth: 'bearer',
    data: page(TuitionRate),
    query: [
      pageParam('page'),
      pageParam('limit'),
      { name: 'classId', description: 'Filter by Class UUID.', schema: uuid('Class UUID.') },
      {
        name: 'status',
        description: 'Filter by rate lifecycle status.',
        schema: en('Rate status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
      },
      {
        name: 'period',
        description: 'Filter by period (`YYYY-MM` or `YYYY-MM-DD`, normalized to month-start).',
        schema: s('Billing period.', '2026-10'),
      },
      {
        name: 'month',
        description: 'Alias of period (`YYYY-MM` or `YYYY-MM-DD`).',
        schema: s('Billing period.', '2026-10'),
      },
      {
        name: 'search',
        description: 'Case-insensitive search by rate name or class name.',
        schema: s('Search term.', 'Cơ bản'),
      },
    ],
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/tuition': {
    summary: 'Create a class tuition rate (ADMIN)',
    description:
      'Creates a monthly tuition rate for a class. Normalizes period to YYYY-MM-01, requires integer amount >= 0, and enforces at most one ACTIVE rate per (classId, period) (409 on conflict).',
    auth: 'bearer',
    roles: ['ADMIN'],
    status: 201,
    data: TuitionRate,
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      name: 'Học phí tháng 10/2026',
      period: '2026-10-01',
      amount: 400000,
      status: 'ACTIVE',
    },
  },
  'GET /api/v1/tuition/{id}': {
    summary: 'Get tuition rate detail',
    description: 'Returns a scope-checked tuition rate by UUID (uniform 404 outside scope).',
    auth: 'bearer',
    data: TuitionRate,
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/tuition/{id}': {
    summary: 'Update a tuition rate (ADMIN)',
    description:
      'Updates name, amount, status, or unreferenced classId/period on a tuition rate. Enforces max one ACTIVE rate per (classId, period) and blocks classId/period changes when referenced by invoices.',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: TuitionRate,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { amount: 450000 },
  },
  'DELETE /api/v1/tuition/{id}': {
    summary: 'Delete a tuition rate (ADMIN)',
    description: 'Deletes a tuition rate when not referenced by any invoice (409 otherwise).',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted TuitionRate UUID.', 'a1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'),
        deleted: b('Always true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },
  'GET /api/v1/tuition-relief': {
    summary: 'List tuition relief proposals',
    description:
      'Scope-filtered list of tuition relief proposals (REDUCTION/EXEMPTION). Supports filters by classId, studentId, status, period/month, and search.',
    auth: 'bearer',
    data: page(TuitionRelief),
    query: [
      pageParam('page'),
      pageParam('limit'),
      { name: 'classId', description: 'Filter by Class UUID.', schema: uuid('Class UUID.') },
      {
        name: 'studentId',
        description: 'Filter by StudentProfile UUID.',
        schema: uuid('StudentProfile UUID.'),
      },
      {
        name: 'status',
        description: 'Filter by review status.',
        schema: en('Review status.', ['PENDING', 'APPROVED', 'REJECTED'], 'PENDING'),
      },
      {
        name: 'period',
        description: 'Filter by period (`YYYY-MM` or `YYYY-MM-DD`).',
        schema: s('Billing period.', '2026-10'),
      },
      {
        name: 'month',
        description: 'Alias of period (`YYYY-MM` or `YYYY-MM-DD`).',
        schema: s('Billing period.', '2026-10'),
      },
      {
        name: 'search',
        description: 'Case-insensitive search by reason, student, or class.',
        schema: s('Search term.', 'chính sách'),
      },
    ],
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/tuition-relief': {
    summary: 'Create a tuition relief proposal',
    description:
      'Proposes a REDUCTION (0 < percent < 100) or EXEMPTION (percent = 100) for a student enrolled for at least 1 day in classId during period (normalized to YYYY-MM-01). Enforces at most one PENDING or APPROVED relief per (studentId, classId, period).',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    status: 201,
    data: TuitionRelief,
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      studentId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      period: '2026-10-01',
      reliefType: 'REDUCTION',
      percent: 25,
      reason: 'Học sinh thuộc diện gia đình chính sách',
    },
  },
  'GET /api/v1/tuition-relief/{id}': {
    summary: 'Get tuition relief detail',
    description: 'Returns a single scope-checked tuition relief proposal by UUID.',
    auth: 'bearer',
    data: TuitionRelief,
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/tuition-relief/{id}/actions/approve': {
    summary: 'Approve a tuition relief proposal',
    description:
      'Approves a PENDING tuition relief proposal with expectedVersion optimistic locking (409 on stale version). Blocks self-approval (403) and enforces hierarchical scope authority over the submitter.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: TuitionRelief,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { expectedVersion: 1 },
  },
  'POST /api/v1/tuition-relief/{id}/actions/reject': {
    summary: 'Reject a tuition relief proposal',
    description:
      'Rejects a PENDING tuition relief proposal with mandatory reason and expectedVersion optimistic locking (409 on stale version). Blocks self-rejection (403) and enforces hierarchical scope authority.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: TuitionRelief,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { expectedVersion: 1, reason: 'Hồ sơ chưa đủ điều kiện' },
  },

  // ── Billing ───────────────────────────────────────────────────────────────
  'GET /api/v1/invoices': {
    summary: 'List invoices',
    description:
      'Role- and scope-filtered invoice list: ADMIN sees province, MASTER sees assigned wards, STUDENT sees own, PARENT sees linked children. INSTRUCTOR has no financial surface. Supports status, type, studentId, classId, period/month, and search filters.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'STUDENT', 'PARENT'],
    data: page(Invoice),
    dataDescription: 'Invoices without line items (use GET /invoices/{id} for the full detail).',
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'status',
        description: 'Filter by payment status.',
        schema: en(
          'Invoice status.',
          ['UNPAID', 'PAID', 'OVERDUE', 'CANCELLED', 'REFUNDED', 'WAIVED'],
          'UNPAID',
        ),
      },
      {
        name: 'type',
        description: 'Filter by invoice type.',
        schema: en(
          'Invoice type.',
          ['TUITION', 'EXAM_FEE', 'UNIFORM', 'INSURANCE', 'CLUB_FUND', 'OTHER'],
          'TUITION',
        ),
      },
      {
        name: 'studentId',
        description: 'Filter by StudentProfile UUID (always restricted to caller access).',
        schema: uuid('StudentProfile id.'),
      },
      { name: 'classId', description: 'Filter by Class UUID.', schema: uuid('Class UUID.') },
      {
        name: 'period',
        description: 'Filter by period (`YYYY-MM` or `YYYY-MM-DD`).',
        schema: s('Billing period.', '2026-10'),
      },
      {
        name: 'month',
        description: 'Alias of period (`YYYY-MM` or `YYYY-MM-DD`).',
        schema: s('Billing period.', '2026-10'),
      },
      {
        name: 'search',
        description: 'Search by invoice code, title, note, student, or class.',
        schema: s('Search term.', 'INV-2026'),
      },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/invoices/{id}': {
    summary: 'Invoice detail',
    description:
      'Full invoice with line items, scope- and ownership-guard enforced. Instructors never see invoices (uniform 404).',
    auth: 'bearer',
    data: Invoice,
    dataDescription: 'Invoice with `items` present.',
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/invoices': {
    summary: 'Issue a tuition or manual invoice',
    description:
      'Dual-mode creation: (1) V20 class TUITION mode (`classId` + `period` for ADMIN/MASTER): verifies active enrollment in period, derives base amount from active tuition_rates or class/club fallback, applies approved tuition_reliefs, supports ADMIN-only paired adjustedBaseAmount + priceOverrideReason, rounds once to integer VND, auto-settles 0 VND as WAIVED, and forbids client amount/discountId; (2) Legacy manual line-item mode (ADMIN only).',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    status: 201,
    data: Invoice,
    dataDescription: 'The created invoice with `items` present.',
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      studentId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      period: '2026-10-01',
      dueDate: '2026-10-10',
    },
  },
  'POST /api/v1/invoices/batch': {
    summary: 'Batch-issue class tuition invoices (ADMIN/MASTER)',
    description:
      'Batch-creates TUITION invoices for enrolled students in (classId, period), skipping already-invoiced students and applying the configurable per-province belt-exemption threshold (`system_settings.tuition_exempt_min_level`). Derives pricing server-side, supports ADMIN-only paired price override, and auto-settles 0-VND invoices as WAIVED.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: InvoiceBatchResult,
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      period: '2026-10-01',
      dueDate: '2026-10-10',
      studentIds: ['c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'],
    },
  },
  'POST /api/v1/invoices/other-fees': {
    summary: 'Batch-issue non-tuition other fees (ADMIN/MASTER)',
    description:
      'Creates UNPAID non-tuition fee invoices (UNIFORM, INSURANCE, CLUB_FUND, EXAM_FEE, OTHER) with title and note for a class or explicit studentIds within caller scope. Multiple other fees per month are allowed and belt-rank tuition exemptions do not apply.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    status: 201,
    data: OtherFeesResult,
    errors: [E400, E401, E403, E404],
    requestExample: {
      title: 'Đồng phục Vovinam 2026',
      feeType: 'UNIFORM',
      amount: 350000,
      period: '2026-12',
      dueDate: '2026-12-25',
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      note: 'Size M',
    },
  },
  'PATCH /api/v1/invoices/{id}': {
    summary: 'Update or reprice an unpaid invoice (ADMIN/MASTER)',
    description:
      'Updates dueDate/note or reprices an UNPAID invoice (including ADMIN-only paired adjustedBaseAmount + priceOverrideReason). Blocked with 409 whenever the invoice is not UNPAID or has any PENDING/SUCCESS payment transaction.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: Invoice,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { dueDate: '2026-10-20', reprice: true },
  },
  'DELETE /api/v1/invoices/{id}': {
    summary: 'Delete an unpaid unreferenced invoice (ADMIN)',
    description:
      'Deletes an UNPAID invoice ONLY when no payment transaction and no exam candidate/registration reference exist (409 otherwise).',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted Invoice UUID.', 'f47ac10b-58cc-4372-a567-0e02b2c3d479'),
        deleted: b('Always true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },

  // ── Notifications ─────────────────────────────────────────────────────────
  'GET /api/v1/notifications': {
    summary: 'Own notification feed',
    description:
      'Returns direct and fanned-out in-app notifications for the caller with workflowModule/workflowRecordId links and unreadCount.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['items', 'total', 'page', 'limit', 'unreadCount'],
      properties: {
        items: { type: 'array', items: Notification },
        total: i('Total rows matching the query.', 12),
        page: i('Current 1-based page.', 1),
        limit: i('Page size applied.', 20),
        unreadCount: i('Unread notification count for the caller.', 3),
      },
    },
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'unreadOnly',
        description: 'When true, returns only unread notifications.',
        schema: { type: 'boolean' },
      },
    ],
    errors: [E401],
  },
  'POST /api/v1/notifications/read-one': {
    summary: 'Mark a notification read',
    description:
      'Marks one direct or fanned-out INAPP notification read for the caller. Foreign/unknown ids answer uniform 404.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['id', 'readAt'],
      properties: {
        id: s('Notification id.', 'c9d0e1f2-9999-4bad-9bdd-2b0d7b3dcb6d'),
        readAt: dt('Read timestamp.', '2026-09-25T02:00:00.000Z'),
      },
    },
    errors: [E400, E401, E404],
    requestExample: { id: 'c9d0e1f2-9999-4bad-9bdd-2b0d7b3dcb6d' },
  },
  'POST /api/v1/notifications/read-all': {
    summary: 'Mark all notifications read',
    description:
      'Marks all unread direct and fanned-out INAPP notifications read for the caller in one transaction.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['updated', 'readAt'],
      properties: {
        updated: i('Number of notifications marked read.', 5),
        readAt: dt('Read timestamp.', '2026-09-25T02:00:00.000Z'),
      },
    },
    errors: [E401],
  },
  'POST /api/v1/admin/notifications/flush': {
    summary: 'Flush the outbox (ADMIN)',
    description:
      'Runs one in-process worker pass synchronously (ops/diagnostics helper). Normally the background worker drains the outbox automatically.',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: {
      type: 'object',
      required: ['flushed'],
      properties: { flushed: b('Constant true.', true) },
    },
    errors: [E401, E403],
  },

  // ── Consent ───────────────────────────────────────────────────────────────
  'POST /api/v1/consent': {
    summary: 'Grant a consent purpose',
    description:
      'Grants one purpose for the caller, or — with studentId — for a verified-linked MINOR (the acting parent is recorded). Idempotent: an already-active purpose returns the existing row with alreadyActive=true. Append-only: revoking and re-granting adds a new history row. Parents cannot consent for adults; students without an account cannot be proxied (400).',
    auth: 'bearer',
    status: 201,
    data: Consent,
    errors: [E400, E401, E404],
    requestExample: { purpose: 'MEDIA_USAGE', studentId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01' },
  },
  'POST /api/v1/consent/revoke': {
    summary: 'Revoke a consent purpose',
    description:
      'Stamps the active row of one purpose as revoked (history stays). 404 when the purpose was never granted or is already revoked.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['purpose', 'revokedAt'],
      properties: {
        purpose: en(
          'Revoked purpose.',
          ['DATA_PROCESSING', 'MEDIA_USAGE', 'MARKETING_NOTICE'],
          'MEDIA_USAGE',
        ),
        revokedAt: dt('Revocation timestamp.', '2026-09-25T03:00:00.000Z'),
      },
    },
    errors: [E400, E401, E404],
    requestExample: { purpose: 'MEDIA_USAGE' },
  },
  'GET /api/v1/consent/me': {
    summary: 'Own consent history',
    description:
      'The caller’s consent rows (grants and revocations), newest first — the consent audit screen.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['items'],
      properties: { items: { type: 'array', items: Consent } },
    },
    errors: [E401],
  },

  // ── Announcements ─────────────────────────────────────────────────────────
  'GET /api/v1/announcements': {
    summary: 'Announcement feed',
    description:
      'Scope- and audience-filtered feed, newest first. PUBLISHED ALL reaches province users; PUBLISHED CLASS reaches related unit/class users; DRAFT is visible only to its author or province ADMIN.',
    auth: 'bearer',
    data: page(Announcement),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'status',
        description: 'Filter by lifecycle state.',
        schema: en('Lifecycle state.', ['DRAFT', 'PUBLISHED'], 'PUBLISHED'),
      },
      {
        name: 'audience',
        description: 'Filter by audience.',
        schema: en('Audience.', ['ALL', 'CLASS'], 'CLASS'),
      },
      { name: 'classId', description: 'Filter by target class.', schema: uuid('Class id.') },
      {
        name: 'search',
        description: 'Title/body substring search.',
        schema: s('Search term.', 'Nghỉ lễ'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'POST /api/v1/announcements': {
    summary: 'Create a draft announcement',
    description:
      'Creates a DRAFT announcement within caller scope (ALL requires PROVINCE scope; CLASS requires a class within scope). Must be published via POST /announcements/{id}/actions/process.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    status: 201,
    data: Announcement,
    errors: [E400, E401, E403, E404],
    requestExample: {
      title: 'Nghỉ lễ 2/9',
      body: 'CLB nghỉ các ngày 1-2/9.',
      audience: 'CLASS',
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
    },
  },
  'GET /api/v1/announcements/{id}': {
    summary: 'Get an announcement by id',
    description:
      'Returns one announcement within caller visibility (DRAFT restricted to author or province ADMIN; foreign/hidden ids answer uniform 404).',
    auth: 'bearer',
    data: Announcement,
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/announcements/{id}': {
    summary: 'Update a draft announcement',
    description:
      'Updates a DRAFT announcement (author or province ADMIN only). Rejects PUBLISHED announcements with 409 Conflict.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: Announcement,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { body: 'Học bù vào thứ 7 này.' },
  },
  'DELETE /api/v1/announcements/{id}': {
    summary: 'Delete a draft announcement',
    description:
      'Deletes a DRAFT announcement (author or province ADMIN only). Rejects PUBLISHED announcements with 409 Conflict.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: {
      type: 'object',
      required: ['deleted'],
      properties: { deleted: b('Constant true.', true) },
    },
    errors: [E400, E401, E403, E404, E409],
  },
  'POST /api/v1/announcements/{id}/actions/process': {
    summary: 'Publish a draft announcement with notification fan-out',
    description:
      'Verifies expectedVersion (409 on mismatch), transitions DRAFT -> PUBLISHED, creates one INAPP notification with workflowModule=announcements, and fans out notification_recipients in the same transaction.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: ref('AnnouncementPublishResponse'),
    errors: [E400, E401, E403, E404, E409],
    requestExample: { expectedVersion: 1 },
  },

  // ── Leaves ────────────────────────────────────────────────────────────────
  'GET /api/v1/leaves': {
    summary: 'List leave requests',
    description:
      'Scope-filtered paginated list of leave requests (PROVINCE/WARD/CLUB/ASSIGNED own classes/SELF own students). Supports status, classId, studentId, scheduleId, month, and search filters.',
    auth: 'bearer',
    data: page(LeaveRequest),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'status',
        description: 'Filter by workflow status.',
        schema: en('Workflow status.', ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'], 'PENDING'),
      },
      { name: 'classId', description: 'Filter by class.', schema: uuid('Class id.') },
      { name: 'studentId', description: 'Filter by student.', schema: uuid('StudentProfile id.') },
      {
        name: 'scheduleId',
        description: 'Filter by training schedule.',
        schema: uuid('TrainingSchedule id.'),
      },
      { name: 'month', description: 'Filter by month YYYY-MM.', schema: s('Month.', '2026-09') },
      { name: 'search', description: 'Search text.', schema: s('Search.', 'Thảo') },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/leaves/{id}': {
    summary: 'Get leave request detail',
    description:
      'Returns one leave request within caller scope; foreign or unknown ids answer uniform 404.',
    auth: 'bearer',
    data: LeaveRequest,
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/leaves': {
    summary: 'Create a schedule-linked leave request',
    description:
      'Creates a leave request linked to an exact TrainingSchedule (scheduleId). Validates schedule belongs to classId, student is enrolled on sessionDate, attendance session is not CLOSED, and at most 1 PENDING or APPROVED request exists per (studentId, scheduleId).',
    auth: 'bearer',
    status: 201,
    data: LeaveRequest,
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      studentId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      scheduleId: 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d',
      reason: 'School event in the evening',
    },
  },
  'PATCH /api/v1/leaves/{id}': {
    summary: 'Update a pending leave request',
    description:
      'Updates scheduleId or reason of a PENDING leave request within caller scope, re-validating class/enrollment/not-closed invariants and incrementing version.',
    auth: 'bearer',
    data: LeaveRequest,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { reason: 'Updated absence reason' },
  },
  'DELETE /api/v1/leaves/{id}': {
    summary: 'Delete a leave request',
    description:
      'Deletes a leave request within caller scope. Rejects deletion (409) when the linked attendance session is already CLOSED.',
    auth: 'bearer',
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted request id.', 'f2a3b4c5-cccc-4bad-9bdd-2b0d7b3dcb6d'),
        deleted: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },
  'POST /api/v1/leaves/{id}/actions/approve': {
    summary: 'Approve a leave request (optimistic lock)',
    description:
      'Approves a PENDING leave request within caller scope, enforcing expectedVersion optimistic locking (409 on stale version), active enrollment, and non-closed session.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: LeaveRequest,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { expectedVersion: 1, note: 'Approved — rest well' },
  },
  'POST /api/v1/leaves/{id}/actions/reject': {
    summary: 'Reject a leave request (optimistic lock)',
    description:
      'Rejects a PENDING leave request within caller scope, requiring both expectedVersion (409 on stale version) and a non-empty rejection reason (400 if blank).',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: LeaveRequest,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { expectedVersion: 1, reason: 'Missing supporting notice' },
  },
  'POST /api/v1/leaves/{id}/cancel': {
    summary: 'Cancel a pending leave request',
    description:
      'Cancels a PENDING leave request owned by the caller (or within staff scope), incrementing version.',
    auth: 'bearer',
    data: LeaveRequest,
    errors: [E400, E401, E403, E404, E409],
  },

  // ── Promotions ────────────────────────────────────────────────────────────
  'GET /api/v1/promotions': {
    summary: 'List promotion proposals',
    description:
      'Role-scoped and class-scoped promotion proposals with optional status, studentId, classId, and search filters.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR', 'STUDENT', 'PARENT'],
    data: page(Proposal),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'status',
        description: 'Filter by workflow status.',
        schema: en('Workflow status.', ['PENDING', 'APPROVED', 'REJECTED'], 'PENDING'),
      },
      { name: 'studentId', description: 'Filter by student.', schema: uuid('StudentProfile id.') },
      { name: 'classId', description: 'Filter by class.', schema: uuid('Class id.') },
      {
        name: 'search',
        description: 'Search by student, class, rank, or note.',
        schema: s('Search term.', 'Thao'),
      },
    ],
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/promotions': {
    summary: 'Propose a promotion',
    description:
      'INSTRUCTOR, MASTER, or ADMIN proposes an actively enrolled student for a higher active belt rank within the specified classId. At most 1 PENDING proposal per student (409). Advisory only: approval never changes students.currentBeltRankId.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    status: 201,
    data: Proposal,
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      studentId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      proposedRankId: 5,
      note: 'Consistent training, ready for the exam',
    },
  },
  'POST /api/v1/promotions/bulk-review': {
    summary: 'Bulk review promotion proposals in a class',
    description:
      'Atomically approves or rejects a batch of PENDING proposals within the same classId in one transaction, checking optimistic-lock expectedVersion for every id (409 rolls back the entire batch).',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: {
      type: 'object',
      required: ['classId', 'action', 'updatedCount', 'items'],
      properties: {
        classId: s('Class UUID.', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'),
        action: en('Applied decision.', ['APPROVED', 'REJECTED'], 'APPROVED'),
        updatedCount: i('Number of proposals updated.', 2),
        items: { type: 'array', items: Proposal },
      },
    },
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      ids: ['a3b4c5d6-dddd-4bad-9bdd-2b0d7b3dcb6d'],
      action: 'approve',
      versions: { 'a3b4c5d6-dddd-4bad-9bdd-2b0d7b3dcb6d': 1 },
    },
  },
  'GET /api/v1/promotions/{id}': {
    summary: 'Promotion proposal detail',
    description: 'Returns a single scope-checked promotion proposal by UUID.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR', 'STUDENT', 'PARENT'],
    data: Proposal,
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/promotions/{id}': {
    summary: 'Update a pending promotion proposal',
    description:
      'Updates classId, proposedRankId, or note while the proposal is PENDING (409 otherwise). Re-validates active enrollment and rank order, incrementing version.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: Proposal,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { note: 'Also passed the pre-exam test' },
  },
  'DELETE /api/v1/promotions/{id}': {
    summary: 'Delete a pending promotion proposal (ADMIN)',
    description: 'Deletes a PENDING proposal not referenced by exam results (409 otherwise).',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted Proposal UUID.', 'a3b4c5d6-dddd-4bad-9bdd-2b0d7b3dcb6d'),
        deleted: b('Deletion confirmation.', true),
      },
    },
    errors: [E400, E401, E403, E404, E409],
  },
  'POST /api/v1/promotions/{id}/actions/approve': {
    summary: 'Approve a promotion proposal',
    description:
      'Approves a PENDING proposal with optimistic locking (`expectedVersion`), re-verifying active enrollment and higher active target rank. Advisory only: never changes students.currentBeltRankId.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: Proposal,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { expectedVersion: 1, note: 'Approved — schedule the exam' },
  },
  'POST /api/v1/promotions/{id}/actions/reject': {
    summary: 'Reject a promotion proposal',
    description:
      'Rejects a PENDING proposal with mandatory reason and optimistic locking (`expectedVersion`).',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER'],
    data: Proposal,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { expectedVersion: 1, reason: 'Hồ sơ chưa đủ điều kiện' },
  },

  // ── Evaluations ───────────────────────────────────────────────────────────
  'GET /api/v1/evaluations': {
    summary: 'List student evaluations',
    description:
      'Paginated student evaluations scoped via ScopeService (PROVINCE/WARD/CLUB/ASSIGNED own classes/SELF own students). Supports optional studentId, classId, period, and search filters.',
    auth: 'bearer',
    data: page(Evaluation),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'studentId',
        description: 'Optional StudentProfile UUID filter.',
        schema: uuid('StudentProfile id.'),
      },
      {
        name: 'classId',
        description: 'Optional Class UUID filter.',
        schema: uuid('Class id.'),
      },
      {
        name: 'period',
        description: 'Optional evaluation month (YYYY-MM or YYYY-MM-DD).',
        schema: s('Evaluation period.', '2026-09'),
      },
      {
        name: 'search',
        description: 'Search student name/code, class name, or comment.',
        schema: s('Search term.', 'Thảo'),
      },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/evaluations/{id}': {
    summary: 'Get a student evaluation by id',
    description:
      'Returns one student evaluation within caller scope; foreign or unknown ids answer uniform 404.',
    auth: 'bearer',
    data: Evaluation,
    errors: [E400, E401, E403, E404],
  },
  'POST /api/v1/evaluations': {
    summary: 'Record a student evaluation',
    description:
      'ADMIN, MASTER, or own-class INSTRUCTOR records a numeric(4,2) rating in 0..10 for (studentId, classId, period). Normalizes period to YYYY-MM-01 and verifies at least 1 day of non-cancelled enrollment in that month (409 otherwise).',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    status: 201,
    data: Evaluation,
    errors: [E400, E401, E403, E404, E409],
    requestExample: {
      studentId: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
      classId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      period: '2026-09-01',
      rating: 8.5,
      comment: 'Strong progress on đòn thế',
    },
  },
  'PATCH /api/v1/evaluations/{id}': {
    summary: 'Update a student evaluation',
    description:
      'Updates classId, period, rating (0..10), or comment within caller scope, normalizing period to YYYY-MM-01 and re-verifying at least 1 day of enrollment in the target month.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: Evaluation,
    errors: [E400, E401, E403, E404, E409],
    requestExample: { rating: 9.25, comment: 'Guard improved after drills' },
  },
  'DELETE /api/v1/evaluations/{id}': {
    summary: 'Delete a student evaluation',
    description:
      'Deletes a student evaluation within caller scope (permissions-gated to ADMIN or roles granted evaluations:D); foreign ids answer uniform 404.',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: {
      type: 'object',
      required: ['id', 'deleted'],
      properties: {
        id: s('Deleted evaluation id.', 'b4c5d6e7-eeee-4bad-9bdd-2b0d7b3dcb6d'),
        deleted: b('Constant true.', true),
      },
    },
    errors: [E400, E401, E403, E404],
  },

  // ── Dashboard, Reports, Exports, Settings & Audit (V20-08) ───────────────
  'GET /api/v1/dashboard': {
    summary: 'Role- and scope-filtered KPI dashboard',
    description:
      'Returns current Vietnam month KPIs (students, attendance rate, outstanding/cashflow tuition excluding WAIVED, unread notifications) and next 5 upcoming training schedules within caller scope.',
    auth: 'bearer',
    data: ref('DashboardResponse'),
    errors: [E401],
  },
  'GET /api/v1/reports/overview': {
    summary: 'Unified cross-module overview report',
    description:
      'Aggregates student, attendance, tuition, and promotion KPIs and charts for the selected month and unit filters strictly within caller scope.',
    auth: 'bearer',
    data: ref('OverviewReportResponse'),
    query: [
      { name: 'month', description: 'Target month YYYY-MM.', schema: s('Month.', '2026-12') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class id.') },
    ],
    errors: [E400, E401, E404],
  },
  'GET /api/v1/overview': {
    summary: 'Unified overview report (alias)',
    description:
      'Documented alias of GET /api/v1/reports/overview (`API-188`, R7). Returns the exact same scoped overview payload.',
    auth: 'bearer',
    data: ref('OverviewReportResponse'),
    query: [
      { name: 'month', description: 'Target month YYYY-MM.', schema: s('Month.', '2026-12') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class id.') },
    ],
    errors: [E400, E401, E404],
  },
  'GET /api/v1/student-report': {
    summary: 'Scoped student report',
    description:
      'Counts distinct enrolled active students (excluding cancelled enrollments) and profile distributions within caller scope.',
    auth: 'bearer',
    data: ref('DomainReportResponse'),
    query: [
      { name: 'month', description: 'Target month YYYY-MM.', schema: s('Month.', '2026-12') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class id.') },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/attendance-report': {
    summary: 'Scoped attendance report',
    description:
      'Aggregates attendance entry statuses, closed session counts, and attendance rates within caller scope.',
    auth: 'bearer',
    data: ref('DomainReportResponse'),
    query: [
      { name: 'month', description: 'Target month YYYY-MM.', schema: s('Month.', '2026-12') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class id.') },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/tuition-report': {
    summary: 'Scoped tuition report',
    description:
      'Aggregates period outstanding invoices, waived counts/amounts, and cashflow by payment date excluding WAIVED invoices within caller scope.',
    auth: 'bearer',
    data: ref('DomainReportResponse'),
    query: [
      { name: 'month', description: 'Target month YYYY-MM.', schema: s('Month.', '2026-12') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class id.') },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/promotion-report': {
    summary: 'Scoped promotion & exam report',
    description:
      'Aggregates promotion proposals, exam results (pass rate), and belt history awards within caller scope.',
    auth: 'bearer',
    data: ref('DomainReportResponse'),
    query: [
      { name: 'month', description: 'Target month YYYY-MM.', schema: s('Month.', '2026-12') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class id.') },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/report-charts/student-report': {
    summary: 'Student report charts',
    description: 'Returns student report summary and chart datasets within caller scope.',
    auth: 'bearer',
    data: ref('ReportChartResponse'),
    query: [
      { name: 'month', description: 'Target month YYYY-MM.', schema: s('Month.', '2026-12') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class id.') },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/report-charts/attendance-report': {
    summary: 'Attendance report charts',
    description: 'Returns attendance report summary and chart datasets within caller scope.',
    auth: 'bearer',
    data: ref('ReportChartResponse'),
    query: [
      { name: 'month', description: 'Target month YYYY-MM.', schema: s('Month.', '2026-12') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class id.') },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/report-charts/tuition-report': {
    summary: 'Tuition report charts',
    description: 'Returns tuition report summary and chart datasets within caller scope.',
    auth: 'bearer',
    data: ref('ReportChartResponse'),
    query: [
      { name: 'month', description: 'Target month YYYY-MM.', schema: s('Month.', '2026-12') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class id.') },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/report-charts/promotion-report': {
    summary: 'Promotion report charts',
    description: 'Returns promotion report summary and chart datasets within caller scope.',
    auth: 'bearer',
    data: ref('ReportChartResponse'),
    query: [
      { name: 'month', description: 'Target month YYYY-MM.', schema: s('Month.', '2026-12') },
      { name: 'wardId', description: 'Filter by ward UUID.', schema: uuid('Ward id.') },
      { name: 'clubId', description: 'Filter by club UUID.', schema: uuid('Club id.') },
      { name: 'classId', description: 'Filter by class UUID.', schema: uuid('Class id.') },
    ],
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/exports/system': {
    summary: 'Export scoped system data as .xlsx',
    description:
      'Generates a multi-sheet OOXML Excel (.xlsx) workbook scoped strictly to the caller permissions and unit boundaries, stripping all credentials, secrets, and tokens.',
    auth: 'bearer',
    rawContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    dataDescription: 'Binary OOXML .xlsx spreadsheet download.',
    query: [
      { name: 'month', description: 'Target month YYYY-MM.', schema: s('Month.', '2026-12') },
    ],
    errors: [E400, E401],
  },
  'GET /api/v1/settings': {
    summary: 'List province system settings (ADMIN)',
    description:
      'Paginated list of non-secret system_settings parameters scoped to the caller province.',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: page(ref('SystemSettingResponse')),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'search',
        description: 'Search by name or description.',
        schema: s('Search.', 'tuition'),
      },
      {
        name: 'status',
        description: 'Filter by lifecycle state.',
        schema: en('Status.', ['ACTIVE', 'PAUSED'], 'ACTIVE'),
      },
    ],
    errors: [E400, E401, E403],
  },
  'POST /api/v1/settings': {
    summary: 'Create a province system setting (ADMIN)',
    description:
      'Creates a province-scoped system_settings entry. Secret keys/values are rejected with 400; duplicate names per province answer 409.',
    auth: 'bearer',
    roles: ['ADMIN'],
    status: 201,
    data: ref('SystemSettingResponse'),
    errors: [E400, E401, E403, E409],
    requestExample: {
      name: 'tuition_exempt_min_level',
      value: 10,
      description: 'Minimum belt orderIndex exempt from batch tuition invoicing.',
    },
  },
  'GET /api/v1/settings/{id}': {
    summary: 'Get a system setting by id (ADMIN)',
    description:
      'Returns one system setting in the caller province; foreign-province or unknown ids answer uniform 404.',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: ref('SystemSettingResponse'),
    errors: [E400, E401, E403, E404],
  },
  'PATCH /api/v1/settings/{id}': {
    summary: 'Update a system setting (ADMIN)',
    description:
      'Updates value, description, or status on a province system setting (secret values blocked with 400).',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: ref('SystemSettingResponse'),
    errors: [E400, E401, E403, E404],
    requestExample: { value: 12, description: 'Updated threshold' },
  },
  'DELETE /api/v1/settings/{id}': {
    summary: 'Delete a system setting (ADMIN)',
    description: 'Deletes a system setting within the caller province (foreign/unknown -> 404).',
    auth: 'bearer',
    roles: ['ADMIN'],
    data: {
      type: 'object',
      required: ['deleted', 'id'],
      properties: {
        deleted: b('Constant true.', true),
        id: s('Deleted setting UUID.', 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9b01'),
      },
    },
    errors: [E400, E401, E403, E404],
  },
  'GET /api/v1/audit': {
    summary: 'List unit-scoped audit entries',
    description:
      'Paginated audit trail scoped to caller unit (ADMIN province, MASTER assigned wards, INSTRUCTOR assigned classes). Security/auth events never leak to MASTER or INSTRUCTOR.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: page(ref('ScopedAuditEntryResponse')),
    query: [
      pageParam('page'),
      pageParam('limit'),
      {
        name: 'event',
        description: 'Filter by event name.',
        schema: s('Event.', 'announcement_published'),
      },
      {
        name: 'action',
        description: 'Alias of event filter.',
        schema: s('Action.', 'announcement_published'),
      },
      {
        name: 'entityType',
        description: 'Filter by entityType.',
        schema: s('Entity type.', 'announcements'),
      },
      { name: 'entityId', description: 'Filter by entity UUID.', schema: uuid('Entity id.') },
      { name: 'actorId', description: 'Filter by actor user UUID.', schema: uuid('Actor id.') },
      { name: 'success', description: 'Filter by outcome.', schema: { type: 'boolean' } },
      { name: 'search', description: 'Substring search.', schema: s('Search.', 'published') },
      {
        name: 'from',
        description: 'Start date YYYY-MM-DD (VN).',
        schema: d('From.', '2026-12-01'),
      },
      { name: 'to', description: 'End date YYYY-MM-DD (VN).', schema: d('To.', '2026-12-31') },
    ],
    errors: [E400, E401, E403],
  },
  'GET /api/v1/audit/{id}': {
    summary: 'Get a scoped audit entry by eventId',
    description:
      'Returns one structured audit entry within caller scope; cross-unit or hidden security entries answer uniform 404.',
    auth: 'bearer',
    roles: ['ADMIN', 'MASTER', 'INSTRUCTOR'],
    data: ref('ScopedAuditEntryResponse'),
    errors: [E400, E401, E403, E404],
  },
};
