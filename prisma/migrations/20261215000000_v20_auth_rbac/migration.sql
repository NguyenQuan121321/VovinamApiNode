-- V20-02 auth & dynamic RBAC baseline (task 02-auth-profile-users-rbac.md).
-- Self-sufficient on a database that only ran `prisma migrate deploy` (CI never
-- seeds): the permission matrix and the default province land here, because the
-- PermissionsGuard and the login flows read them at runtime.
-- Everything is idempotent: every INSERT resolves conflicts by doing nothing, so
-- re-running this section on accounts created between V20-01 and V20-02 is safe
-- (DECISIONS_LOG precondition for V20-02).
--
-- 1. UserRole gains the DYNAMIC sentinel (accounts on dynamic roles).
-- 2. Identity backfill re-run (verbatim section of 20261209000000) so accounts
--    created after the baseline get people/role rows, then case-twin accounts
--    that could not take the lowercased email get an identity row without one.
-- 3. Default province + per-role scope backfill (users.province_id/scope_level).
-- 4. app_modules + role_permissions matrix, copied verbatim from
--    prisma/seed.ts DEFAULT_MATRIX (29 modules, 245 cells). seed.ts stays
--    authoritative for fresh seeds; on migrated databases the seed's
--    "matrix already populated" branch skips. Drift risk is recorded in
--    DECISIONS_LOG (V20-02 decisions).

-- AlterEnum
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'DYNAMIC';

-- ── 2. Identity backfill re-run (V20-02 precondition; idempotent) ────────────

-- RolesBackfill: same codes/names as prisma/seed.ts. Harmless when the baseline
-- already inserted them.
INSERT INTO "roles" (id, code, name, "is_system", created_at) VALUES
    (gen_random_uuid(), 'ADMIN', 'Quản trị viên', true, now()),
    (gen_random_uuid(), 'MASTER', 'Võ sư', true, now()),
    (gen_random_uuid(), 'INSTRUCTOR', 'Huấn luyện viên', true, now()),
    (gen_random_uuid(), 'STUDENT', 'Võ sinh', true, now()),
    (gen_random_uuid(), 'PARENT', 'Phụ huynh', true, now())
ON CONFLICT (code) DO NOTHING;

UPDATE "users" u SET "role_id" = r.id
FROM "roles" r
WHERE r.code = u."role"::text AND u."role_id" IS NULL;

-- Existing active ADMIN accounts keep global role management so an upgraded
-- deployment is never locked out of /roles and /permissions. Newly created
-- ADMIN accounts default to false and must be granted explicitly.
UPDATE "users"
SET "manages_global_roles" = true
WHERE "role" = 'ADMIN' AND "deleted_at" IS NULL AND "is_active" = true;

-- PeopleBackfill: one identity row per account (insert-then-link CTE, verbatim
-- from the baseline migration's BackfillIdentity section).
WITH created AS (
    INSERT INTO "people" (id, full_name, email, created_at)
    SELECT gen_random_uuid(), split_part(u."email", '@', 1), lower(u."email"), u."created_at"
    FROM "users" u
    WHERE u."person_id" IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM "users" u2
        WHERE lower(u2."email") = lower(u."email") AND u2."id" < u."id"
      )
    RETURNING id, email
)
UPDATE "users" u
SET "person_id" = created.id
FROM created
WHERE lower(u."email") = created.email
  AND u."person_id" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "users" u2
    WHERE lower(u2."email") = lower(u."email") AND u2."id" < u."id"
  );

-- A student who has an account shares that account's identity row.
UPDATE "student_profiles" sp
SET "person_id" = u."person_id"
FROM "users" u
WHERE sp."user_id" = u."id" AND u."person_id" IS NOT NULL AND sp."person_id" IS NULL;

-- Case-twin resolution: accounts that lost the lowercased email (another account
-- holds people.email) still get an identity row, without one. They keep their
-- users.email for login; people.email stays NULL so nothing else is claimed.
WITH pending AS MATERIALIZED (
    SELECT u."id" AS user_id, gen_random_uuid() AS person_id,
           split_part(u."email", '@', 1) AS local_part, u."created_at"
    FROM "users" u
    WHERE u."person_id" IS NULL
),
created AS (
    INSERT INTO "people" (id, full_name, email, created_at)
    SELECT person_id, local_part, NULL, created_at FROM pending
    RETURNING id
)
UPDATE "users" u
SET "person_id" = created.id
FROM pending, created
WHERE u."id" = pending.user_id AND created.id = pending.person_id;

-- ── 3. Default province + per-role scope backfill ────────────────────────────

-- Same province as prisma/seed.ts DEFAULT_PROVINCE. An assumption recorded in
-- DECISIONS_LOG open items (trivially changed).
INSERT INTO "provinces" (id, code, name, status, created_at)
VALUES (gen_random_uuid(), 'HCM', N'Thành phố Hồ Chí Minh', 'ACTIVE', now())
ON CONFLICT (code) DO NOTHING;

-- Every account gets its scope anchor (DECISIONS_LOG precondition: province and
-- scope are NOT left unassigned before scope enforcement). ADMIN anchors the
-- province, MASTER the ward (assignment itself lives in master_wards, R5),
-- INSTRUCTOR is assigned through classes/club_instructors, STUDENT/PARENT are
-- self-scoped. Dynamic rows are keyed by role_id code, NOT by the role enum —
-- the DYNAMIC sentinel was added in this same transaction and must not appear
-- as a literal here (PostgreSQL "unsafe use of new value").
UPDATE "users" u
SET "province_id" = (SELECT p.id FROM "provinces" p WHERE p.code = 'HCM'),
    "scope_level" = CASE
        WHEN u."role" = 'ADMIN' THEN 'PROVINCE'::"AccountScope"
        WHEN u."role" = 'INSTRUCTOR' THEN 'ASSIGNED'::"AccountScope"
        WHEN u."role" IN ('STUDENT', 'PARENT') THEN 'SELF'::"AccountScope"
        WHEN (SELECT r.code FROM "roles" r WHERE r.id = u."role_id") = 'MASTER'
            THEN 'WARD'::"AccountScope"
        ELSE NULL
    END
WHERE u."province_id" IS NULL;

-- ── 4. Permission matrix (verbatim from prisma/seed.ts DEFAULT_MATRIX) ───────

INSERT INTO "app_modules" (code, name) VALUES
    ('wards', N'Quản lý phường'),
    ('clubs', N'Quản lý câu lạc bộ'),
    ('venues', N'Địa điểm tập'),
    ('users', N'Tài khoản người dùng'),
    ('roles', N'Vai trò & phân quyền'),
    ('students', N'Hồ sơ võ sinh'),
    ('masters', N'Đội ngũ võ sư'),
    ('instructors', N'Huấn luyện viên'),
    ('classes', N'Quản lý lớp học'),
    ('enrollments', N'Phân lớp võ sinh'),
    ('schedules', N'Lịch tập'),
    ('attendance', N'Điểm danh'),
    ('leaves', N'Đơn xin nghỉ'),
    ('evaluations', N'Đánh giá võ sinh'),
    ('ranks', N'Danh mục cấp đai'),
    ('promotions', N'Đề xuất thi lên đai'),
    ('exams', N'Kỳ thi thăng đai'),
    ('exam-results', N'Kết quả thi'),
    ('belt-history', N'Lịch sử cấp đai'),
    ('tuition', N'Quản lý học phí'),
    ('discounts', N'Miễn giảm học phí'),
    ('invoices', N'Thu phí khóa học'),
    ('announcements', N'Thông báo'),
    ('student-report', N'Báo cáo võ sinh'),
    ('attendance-report', N'Báo cáo điểm danh'),
    ('tuition-report', N'Báo cáo học phí'),
    ('promotion-report', N'Báo cáo thăng đai'),
    ('settings', N'Cài đặt hệ thống'),
    ('audit', N'Nhật ký hệ thống')
ON CONFLICT (code) DO NOTHING;

-- string_to_array(actions, NULL) splits the action string into single
-- characters, so each matrix row below is one (role, module, actions) cell
-- group exactly as written in seed.ts DEFAULT_MATRIX.
INSERT INTO "role_permissions" ("role_id", "module_code", "action")
SELECT r.id, v.module_code, a.act::"PermissionAction"
FROM (
    VALUES
        ('wards', 'ADMIN', 'VCED'), ('wards', 'MASTER', 'VCED'),
        ('clubs', 'ADMIN', 'VCED'), ('clubs', 'MASTER', 'VCED'),
        ('venues', 'ADMIN', 'VCED'), ('venues', 'MASTER', 'VCE'),
        ('users', 'ADMIN', 'VCED'),
        ('roles', 'ADMIN', 'VCED'),
        ('students', 'ADMIN', 'VCED'), ('students', 'MASTER', 'VCE'),
        ('students', 'INSTRUCTOR', 'V'), ('students', 'STUDENT', 'VE'), ('students', 'PARENT', 'VE'),
        ('masters', 'ADMIN', 'VCED'), ('masters', 'MASTER', 'V'),
        ('instructors', 'ADMIN', 'VCED'), ('instructors', 'MASTER', 'VCE'),
        ('classes', 'ADMIN', 'VCED'), ('classes', 'MASTER', 'VCE'), ('classes', 'INSTRUCTOR', 'V'),
        ('enrollments', 'ADMIN', 'VCED'), ('enrollments', 'MASTER', 'VCE'), ('enrollments', 'INSTRUCTOR', 'V'),
        ('schedules', 'ADMIN', 'VCED'), ('schedules', 'MASTER', 'VCE'), ('schedules', 'INSTRUCTOR', 'VCE'),
        ('schedules', 'STUDENT', 'V'), ('schedules', 'PARENT', 'V'),
        ('attendance', 'ADMIN', 'VCED'), ('attendance', 'MASTER', 'VCE'), ('attendance', 'INSTRUCTOR', 'VCE'),
        ('attendance', 'STUDENT', 'V'), ('attendance', 'PARENT', 'V'),
        ('leaves', 'ADMIN', 'VCEDA'), ('leaves', 'MASTER', 'VEDA'), ('leaves', 'INSTRUCTOR', 'VA'),
        ('leaves', 'STUDENT', 'VC'), ('leaves', 'PARENT', 'VC'),
        ('evaluations', 'ADMIN', 'VCED'), ('evaluations', 'MASTER', 'VCE'), ('evaluations', 'INSTRUCTOR', 'VCE'),
        ('evaluations', 'STUDENT', 'V'), ('evaluations', 'PARENT', 'V'),
        ('ranks', 'ADMIN', 'VCED'), ('ranks', 'MASTER', 'VCE'), ('ranks', 'INSTRUCTOR', 'V'),
        ('ranks', 'STUDENT', 'V'), ('ranks', 'PARENT', 'V'),
        ('promotions', 'ADMIN', 'VCEDA'), ('promotions', 'MASTER', 'VCEA'), ('promotions', 'INSTRUCTOR', 'VC'),
        ('promotions', 'STUDENT', 'V'), ('promotions', 'PARENT', 'V'),
        ('exams', 'ADMIN', 'VCEDA'), ('exams', 'MASTER', 'VCEA'), ('exams', 'INSTRUCTOR', 'V'),
        ('exams', 'STUDENT', 'V'), ('exams', 'PARENT', 'V'),
        ('exam-results', 'ADMIN', 'VCEDA'), ('exam-results', 'MASTER', 'VCE'), ('exam-results', 'INSTRUCTOR', 'V'),
        ('exam-results', 'STUDENT', 'V'), ('exam-results', 'PARENT', 'V'),
        ('belt-history', 'ADMIN', 'V'), ('belt-history', 'MASTER', 'V'), ('belt-history', 'INSTRUCTOR', 'V'),
        ('belt-history', 'STUDENT', 'V'), ('belt-history', 'PARENT', 'V'),
        ('tuition', 'ADMIN', 'VCED'), ('tuition', 'MASTER', 'V'), ('tuition', 'INSTRUCTOR', 'V'),
        ('tuition', 'STUDENT', 'V'), ('tuition', 'PARENT', 'V'),
        ('discounts', 'ADMIN', 'VCA'), ('discounts', 'MASTER', 'VCA'), ('discounts', 'INSTRUCTOR', 'VC'),
        ('discounts', 'STUDENT', 'V'), ('discounts', 'PARENT', 'V'),
        ('invoices', 'ADMIN', 'VCEDP'), ('invoices', 'MASTER', 'VCEP'), ('invoices', 'INSTRUCTOR', 'VEP'),
        ('invoices', 'STUDENT', 'V'), ('invoices', 'PARENT', 'V'),
        ('announcements', 'ADMIN', 'VCEDP'), ('announcements', 'MASTER', 'VCP'), ('announcements', 'INSTRUCTOR', 'VCP'),
        ('announcements', 'STUDENT', 'V'), ('announcements', 'PARENT', 'V'),
        ('student-report', 'ADMIN', 'V'), ('student-report', 'MASTER', 'V'), ('student-report', 'INSTRUCTOR', 'V'),
        ('student-report', 'STUDENT', 'V'), ('student-report', 'PARENT', 'V'),
        ('attendance-report', 'ADMIN', 'V'), ('attendance-report', 'MASTER', 'V'), ('attendance-report', 'INSTRUCTOR', 'V'),
        ('attendance-report', 'STUDENT', 'V'), ('attendance-report', 'PARENT', 'V'),
        ('tuition-report', 'ADMIN', 'V'), ('tuition-report', 'MASTER', 'V'), ('tuition-report', 'INSTRUCTOR', 'V'),
        ('tuition-report', 'STUDENT', 'V'), ('tuition-report', 'PARENT', 'V'),
        ('promotion-report', 'ADMIN', 'V'), ('promotion-report', 'MASTER', 'V'), ('promotion-report', 'INSTRUCTOR', 'V'),
        ('promotion-report', 'STUDENT', 'V'), ('promotion-report', 'PARENT', 'V'),
        ('settings', 'ADMIN', 'VCED'),
        ('audit', 'ADMIN', 'V'), ('audit', 'MASTER', 'V'), ('audit', 'INSTRUCTOR', 'V')
) AS v(module_code, role_code, actions)
JOIN "roles" r ON r.code = v.role_code
CROSS JOIN LATERAL unnest(string_to_array(v.actions, NULL)) AS a(act)
ON CONFLICT ("role_id", "module_code", "action") DO NOTHING;
