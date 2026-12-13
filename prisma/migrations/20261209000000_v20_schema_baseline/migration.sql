-- V20-01 schema baseline (decisions D1-D4 in .agents/v20-alignment/DECISIONS_LOG.md):
-- D1: drop TOTP MFA tables; Redis-backed CAPTCHA/lockout lands in V20-02.
-- D2=A: invoices become a superset (v3 money columns kept; v20 columns additive);
--       payment_transactions is intentionally untouched (payment-teammate boundary).
-- D3: parent links + consent stay; students gain parentName/parentPhone in V20-04.
-- D4: tuition exemption is a per-province system_settings threshold, not a level.
-- The v20 schedule-keyed attendance workflow takes the canonical table names;
-- the v3 tables are renamed legacy_* (data preserved) until the V20-05 cutover.
-- btree_gist backs the enrollment/schedule overlap EXCLUDE constraints.

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- RenameTable + RenameConstraint/Index: the v3 attendance tables keep their data
-- under legacy_* names (object kinds verified against pg_constraint/pg_indexes:
-- pkeys and FKs are table constraints, the two @@unique indexes and the plain
-- index are standalone indexes).
ALTER TABLE "attendance_sessions" RENAME TO "legacy_attendance_sessions";
ALTER TABLE "attendance_records" RENAME TO "legacy_attendance_records";
ALTER TABLE "legacy_attendance_sessions" RENAME CONSTRAINT "attendance_sessions_pkey" TO "legacy_attendance_sessions_pkey";
ALTER INDEX "attendance_sessions_class_id_session_date_key" RENAME TO "legacy_attendance_sessions_class_id_session_date_key";
ALTER TABLE "legacy_attendance_sessions" RENAME CONSTRAINT "attendance_sessions_class_id_fkey" TO "legacy_attendance_sessions_class_id_fkey";
ALTER TABLE "legacy_attendance_sessions" RENAME CONSTRAINT "attendance_sessions_instructor_id_fkey" TO "legacy_attendance_sessions_instructor_id_fkey";
ALTER INDEX "attendance_sessions_instructor_id_idx" RENAME TO "legacy_attendance_sessions_instructor_id_idx";
ALTER TABLE "legacy_attendance_records" RENAME CONSTRAINT "attendance_records_pkey" TO "legacy_attendance_records_pkey";
ALTER INDEX "attendance_records_attendance_session_id_student_id_key" RENAME TO "legacy_attendance_records_attendance_session_id_student_id_key";
ALTER TABLE "legacy_attendance_records" RENAME CONSTRAINT "attendance_records_attendance_session_id_fkey" TO "legacy_attendance_records_attendance_session_id_fkey";
ALTER TABLE "legacy_attendance_records" RENAME CONSTRAINT "attendance_records_student_id_fkey" TO "legacy_attendance_records_student_id_fkey";
ALTER TABLE "legacy_attendance_records" RENAME CONSTRAINT "attendance_records_recorded_by_fkey" TO "legacy_attendance_records_recorded_by_fkey";

-- The remaining DDL is Prisma's own diff
-- (migrate diff --from-url <renamed pre-state> --to-schema-datamodel), verbatim.
-- CreateEnum
CREATE TYPE "ActivityState" AS ENUM ('ACTIVE', 'PAUSED');

-- CreateEnum
CREATE TYPE "AccountScope" AS ENUM ('PROVINCE', 'WARD', 'CLUB', 'ASSIGNED', 'SELF');

-- CreateEnum
CREATE TYPE "PermissionAction" AS ENUM ('V', 'C', 'E', 'D', 'A', 'P');

-- CreateEnum
CREATE TYPE "ReviewState" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ScheduleState" AS ENUM ('SCHEDULED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SessionState" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "AttendanceEntryStatus" AS ENUM ('UNMARKED', 'PRESENT', 'LATE', 'ABSENT', 'EXCUSED');

-- CreateEnum
CREATE TYPE "AttendanceChangeKind" AS ENUM ('UNDO', 'CORRECTION');

-- CreateEnum
CREATE TYPE "ReliefKind" AS ENUM ('REDUCTION', 'EXEMPTION');

-- CreateEnum
CREATE TYPE "ExamResultState" AS ENUM ('PENDING', 'PASS', 'FAIL', 'REJECTED');

-- CreateEnum
CREATE TYPE "AnnouncementState" AS ENUM ('DRAFT', 'PUBLISHED');

-- AlterEnum
ALTER TYPE "InvoiceStatus" ADD VALUE 'WAIVED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "InvoiceType" ADD VALUE 'INSURANCE';
ALTER TYPE "InvoiceType" ADD VALUE 'CLUB_FUND';

-- DropForeignKey
ALTER TABLE "recovery_codes" DROP CONSTRAINT "recovery_codes_user_id_fkey";

-- DropForeignKey
ALTER TABLE "totp_credentials" DROP CONSTRAINT "totp_credentials_user_id_fkey";

-- AlterTable
ALTER TABLE "announcements" ADD COLUMN     "province_id" UUID,
ADD COLUMN     "published_by" UUID,
ADD COLUMN     "status" "AnnouncementState" NOT NULL DEFAULT 'PUBLISHED',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "actor_name" VARCHAR(150),
ADD COLUMN     "actor_role" VARCHAR(50),
ADD COLUMN     "after_data" JSONB,
ADD COLUMN     "before_data" JSONB,
ADD COLUMN     "entity_id" UUID,
ADD COLUMN     "entity_type" VARCHAR(50),
ADD COLUMN     "province_id" UUID,
ADD COLUMN     "reason" VARCHAR(500),
ADD COLUMN     "request_id" VARCHAR(64),
ADD COLUMN     "scope_snapshot" JSONB;

-- AlterTable
ALTER TABLE "belt_exams" ADD COLUMN     "completed_at" TIMESTAMP(3),
ADD COLUMN     "completed_by" UUID,
ADD COLUMN     "exam_scope" VARCHAR(30),
ADD COLUMN     "examiner_ids" TEXT,
ADD COLUMN     "host_club_id" UUID,
ADD COLUMN     "province_id" UUID,
ADD COLUMN     "rank_range" VARCHAR(100),
ADD COLUMN     "results_locked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "results_locked_at" TIMESTAMP(3),
ADD COLUMN     "results_locked_by" UUID,
ADD COLUMN     "results_unlock_reason" VARCHAR(500),
ADD COLUMN     "start_time" VARCHAR(10),
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "ward_id" UUID;

-- AlterTable
ALTER TABLE "belt_ranks" ADD COLUMN     "color" VARCHAR(30),
ADD COLUMN     "description" VARCHAR(255);

-- AlterTable
ALTER TABLE "classes" ADD COLUMN     "club_id" UUID,
ADD COLUMN     "default_tuition" INTEGER,
ADD COLUMN     "default_venue_id" UUID,
ADD COLUMN     "schedule_slots" JSONB;

-- AlterTable
ALTER TABLE "enrollments" ADD COLUMN     "cancellation_reason" VARCHAR(500),
ADD COLUMN     "cancelled_at" TIMESTAMP(3),
ADD COLUMN     "cancelled_by" UUID;

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN     "adjusted_base_amount" INTEGER,
ADD COLUMN     "base_amount" INTEGER,
ADD COLUMN     "class_id" UUID,
ADD COLUMN     "period" DATE,
ADD COLUMN     "price_override_reason" VARCHAR(500),
ADD COLUMN     "relief_id" UUID,
ADD COLUMN     "relief_percent" DECIMAL(5,2),
ADD COLUMN     "title" VARCHAR(150),
ADD COLUMN     "tuition_rate_id" UUID;

-- AlterTable
ALTER TABLE "leave_requests" ADD COLUMN     "schedule_id" UUID,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "workflow_module" VARCHAR(50),
ADD COLUMN     "workflow_record_id" UUID;

-- AlterTable
ALTER TABLE "student_profiles" ADD COLUMN     "person_id" UUID;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "club_id" UUID,
ADD COLUMN     "manages_global_roles" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "person_id" UUID,
ADD COLUMN     "province_id" UUID,
ADD COLUMN     "role_id" UUID,
ADD COLUMN     "scope_level" "AccountScope",
ADD COLUMN     "ward_id" UUID;

-- DropTable
DROP TABLE "recovery_codes";

-- DropTable
DROP TABLE "totp_credentials";

-- CreateTable
CREATE TABLE "provinces" (
    "id" UUID NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "status" "ActivityState" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provinces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wards" (
    "id" UUID NOT NULL,
    "province_id" UUID NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "address" VARCHAR(255),
    "status" "ActivityState" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clubs" (
    "id" UUID NOT NULL,
    "ward_id" UUID NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "address" VARCHAR(255) NOT NULL,
    "monthly_tuition" INTEGER,
    "schedule_slots" JSONB,
    "status" "ActivityState" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clubs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "venues" (
    "id" UUID NOT NULL,
    "province_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "location_key" VARCHAR(150) NOT NULL,
    "address" VARCHAR(255),
    "status" "ActivityState" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "venues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "people" (
    "id" UUID NOT NULL,
    "full_name" VARCHAR(150) NOT NULL,
    "email" VARCHAR(255),
    "phone" VARCHAR(20),
    "cccd_encrypted" BYTEA,
    "address" VARCHAR(255),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "people_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(255),
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_modules" (
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(100) NOT NULL,

    CONSTRAINT "app_modules_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "role_id" UUID NOT NULL,
    "module_code" VARCHAR(50) NOT NULL,
    "action" "PermissionAction" NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id","module_code","action")
);

-- CreateTable
CREATE TABLE "masters" (
    "id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "province_id" UUID NOT NULL,
    "qualification" VARCHAR(150),
    "status" "ActivityState" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "masters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "master_wards" (
    "id" UUID NOT NULL,
    "master_id" UUID NOT NULL,
    "ward_id" UUID NOT NULL,
    "assigned_by" UUID,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "master_wards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instructors" (
    "id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "club_id" UUID NOT NULL,
    "qualification" VARCHAR(150),
    "status" "ActivityState" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "instructors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "club_instructors" (
    "id" UUID NOT NULL,
    "club_id" UUID NOT NULL,
    "instructor_id" UUID NOT NULL,
    "assigned_by" UUID,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "club_instructors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_settings" (
    "id" UUID NOT NULL,
    "province_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "value" JSONB NOT NULL,
    "description" VARCHAR(255),
    "status" "ActivityState" NOT NULL DEFAULT 'ACTIVE',
    "updated_by" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "training_schedules" (
    "id" UUID NOT NULL,
    "class_id" UUID NOT NULL,
    "instructor_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "status" "ScheduleState" NOT NULL DEFAULT 'SCHEDULED',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "training_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_sessions" (
    "schedule_id" UUID NOT NULL,
    "class_id" UUID NOT NULL,
    "status" "SessionState" NOT NULL DEFAULT 'OPEN',
    "closed_at" TIMESTAMP(3),
    "closed_by" UUID,
    "unlocked_at" TIMESTAMP(3),
    "unlocked_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_sessions_pkey" PRIMARY KEY ("schedule_id")
);

-- CreateTable
CREATE TABLE "attendance_entries" (
    "schedule_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "status" "AttendanceEntryStatus" NOT NULL DEFAULT 'UNMARKED',
    "confirmed_at" TIMESTAMP(3),
    "confirmed_by" UUID,
    "note" VARCHAR(200),

    CONSTRAINT "attendance_entries_pkey" PRIMARY KEY ("schedule_id","student_id")
);

-- CreateTable
CREATE TABLE "attendance_changes" (
    "id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "action" "AttendanceChangeKind" NOT NULL,
    "before_status" "AttendanceEntryStatus" NOT NULL,
    "after_status" "AttendanceEntryStatus" NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "actor_id" UUID NOT NULL,
    "actor_name" VARCHAR(150) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_unlock_requests" (
    "id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "requested_by" UUID NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "status" "ReviewState" NOT NULL DEFAULT 'PENDING',
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMP(3),
    "review_reason" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_unlock_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_candidates" (
    "id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "club_id" UUID,
    "source_ward_id" UUID,
    "target_rank_id" INTEGER,
    "fee" INTEGER,
    "invoice_id" UUID,
    "fee_sent_at" TIMESTAMP(3),
    "approval_status" "ReviewState" NOT NULL DEFAULT 'PENDING',
    "approved_by" UUID,
    "approved_at" TIMESTAMP(3),
    "reject_reason" VARCHAR(500),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exam_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_results" (
    "id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "class_id" UUID NOT NULL,
    "proposal_id" UUID,
    "quyen_score" DECIMAL(10,2) NOT NULL,
    "theory_fitness_score" DECIMAL(10,2) NOT NULL,
    "basic_score" DECIMAL(10,2) NOT NULL,
    "sparring_score" DECIMAL(10,2) NOT NULL,
    "total_score" DECIMAL(11,2),
    "note" VARCHAR(500),
    "entered_by" UUID NOT NULL,
    "status" "ExamResultState" NOT NULL DEFAULT 'PENDING',
    "reviewed_by" UUID,
    "reviewed_name" VARCHAR(150),
    "reviewed_role" VARCHAR(50),
    "reviewed_at" TIMESTAMP(3),
    "review_reason" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exam_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "belt_history" (
    "id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "rank_id" INTEGER NOT NULL,
    "exam_result_id" UUID,
    "awarded_on" DATE NOT NULL,
    "awarded_by" UUID NOT NULL,
    "note" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "belt_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tuition_rates" (
    "id" UUID NOT NULL,
    "class_id" UUID NOT NULL,
    "name" VARCHAR(100),
    "period" DATE NOT NULL,
    "amount" INTEGER NOT NULL,
    "status" "ActivityState" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tuition_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tuition_reliefs" (
    "id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "class_id" UUID NOT NULL,
    "period" DATE NOT NULL,
    "relief_type" "ReliefKind" NOT NULL,
    "percent" DECIMAL(5,2) NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "submitted_by" UUID NOT NULL,
    "status" "ReviewState" NOT NULL DEFAULT 'PENDING',
    "reviewed_by" UUID,
    "reviewed_name" VARCHAR(150),
    "reviewed_role" VARCHAR(50),
    "reviewed_at" TIMESTAMP(3),
    "review_reason" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tuition_reliefs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_recipients" (
    "notification_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "read_at" TIMESTAMP(3),

    CONSTRAINT "notification_recipients_pkey" PRIMARY KEY ("notification_id","user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "provinces_code_key" ON "provinces"("code");

-- CreateIndex
CREATE INDEX "wards_province_id_idx" ON "wards"("province_id");

-- CreateIndex
CREATE UNIQUE INDEX "wards_province_id_code_key" ON "wards"("province_id", "code");

-- CreateIndex
CREATE INDEX "clubs_ward_id_idx" ON "clubs"("ward_id");

-- CreateIndex
CREATE UNIQUE INDEX "clubs_ward_id_code_key" ON "clubs"("ward_id", "code");

-- CreateIndex
CREATE INDEX "venues_province_id_idx" ON "venues"("province_id");

-- CreateIndex
CREATE UNIQUE INDEX "venues_province_id_location_key_key" ON "venues"("province_id", "location_key");

-- CreateIndex
CREATE UNIQUE INDEX "people_email_key" ON "people"("email");

-- CreateIndex
CREATE INDEX "people_phone_idx" ON "people"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "roles_code_key" ON "roles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "masters_person_id_key" ON "masters"("person_id");

-- CreateIndex
CREATE INDEX "masters_province_id_idx" ON "masters"("province_id");

-- CreateIndex
CREATE UNIQUE INDEX "master_wards_ward_id_key" ON "master_wards"("ward_id");

-- CreateIndex
CREATE INDEX "master_wards_master_id_idx" ON "master_wards"("master_id");

-- CreateIndex
CREATE UNIQUE INDEX "instructors_person_id_key" ON "instructors"("person_id");

-- CreateIndex
CREATE INDEX "instructors_club_id_idx" ON "instructors"("club_id");

-- CreateIndex
CREATE INDEX "club_instructors_club_id_idx" ON "club_instructors"("club_id");

-- CreateIndex
CREATE INDEX "club_instructors_instructor_id_idx" ON "club_instructors"("instructor_id");

-- CreateIndex
CREATE UNIQUE INDEX "club_instructors_club_id_instructor_id_key" ON "club_instructors"("club_id", "instructor_id");

-- CreateIndex
CREATE INDEX "system_settings_province_id_idx" ON "system_settings"("province_id");

-- CreateIndex
CREATE UNIQUE INDEX "system_settings_province_id_name_key" ON "system_settings"("province_id", "name");

-- CreateIndex
CREATE INDEX "training_schedules_class_id_starts_at_idx" ON "training_schedules"("class_id", "starts_at");

-- CreateIndex
CREATE INDEX "training_schedules_instructor_id_starts_at_idx" ON "training_schedules"("instructor_id", "starts_at");

-- CreateIndex
CREATE INDEX "training_schedules_venue_id_starts_at_idx" ON "training_schedules"("venue_id", "starts_at");

-- CreateIndex
CREATE INDEX "training_schedules_status_idx" ON "training_schedules"("status");

-- CreateIndex
CREATE INDEX "attendance_sessions_class_id_idx" ON "attendance_sessions"("class_id");

-- CreateIndex
CREATE INDEX "attendance_entries_student_id_idx" ON "attendance_entries"("student_id");

-- CreateIndex
CREATE INDEX "attendance_changes_schedule_id_created_at_idx" ON "attendance_changes"("schedule_id", "created_at");

-- CreateIndex
CREATE INDEX "attendance_changes_student_id_idx" ON "attendance_changes"("student_id");

-- CreateIndex
CREATE INDEX "attendance_unlock_requests_schedule_id_idx" ON "attendance_unlock_requests"("schedule_id");

-- CreateIndex
CREATE INDEX "attendance_unlock_requests_status_idx" ON "attendance_unlock_requests"("status");

-- CreateIndex
CREATE INDEX "exam_candidates_student_id_idx" ON "exam_candidates"("student_id");

-- CreateIndex
CREATE INDEX "exam_candidates_invoice_id_idx" ON "exam_candidates"("invoice_id");

-- CreateIndex
CREATE INDEX "exam_candidates_club_id_idx" ON "exam_candidates"("club_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_candidates_exam_id_student_id_key" ON "exam_candidates"("exam_id", "student_id");

-- CreateIndex
CREATE INDEX "exam_results_student_id_idx" ON "exam_results"("student_id");

-- CreateIndex
CREATE INDEX "exam_results_class_id_idx" ON "exam_results"("class_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_results_exam_id_student_id_key" ON "exam_results"("exam_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "belt_history_exam_result_id_key" ON "belt_history"("exam_result_id");

-- CreateIndex
CREATE INDEX "belt_history_student_id_idx" ON "belt_history"("student_id");

-- CreateIndex
CREATE INDEX "tuition_rates_class_id_idx" ON "tuition_rates"("class_id");

-- CreateIndex
CREATE UNIQUE INDEX "tuition_rates_class_id_period_key" ON "tuition_rates"("class_id", "period");

-- CreateIndex
CREATE INDEX "tuition_reliefs_student_id_idx" ON "tuition_reliefs"("student_id");

-- CreateIndex
CREATE INDEX "tuition_reliefs_class_id_idx" ON "tuition_reliefs"("class_id");

-- CreateIndex
CREATE INDEX "tuition_reliefs_status_idx" ON "tuition_reliefs"("status");

-- CreateIndex
CREATE UNIQUE INDEX "tuition_reliefs_student_id_class_id_period_key" ON "tuition_reliefs"("student_id", "class_id", "period");

-- CreateIndex
CREATE INDEX "notification_recipients_user_id_idx" ON "notification_recipients"("user_id");

-- CreateIndex
CREATE INDEX "classes_club_id_idx" ON "classes"("club_id");

-- CreateIndex
CREATE INDEX "invoices_class_id_idx" ON "invoices"("class_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_profiles_person_id_key" ON "student_profiles"("person_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_person_id_key" ON "users"("person_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_province_id_fkey" FOREIGN KEY ("province_id") REFERENCES "provinces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_club_id_fkey" FOREIGN KEY ("club_id") REFERENCES "clubs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_province_id_fkey" FOREIGN KEY ("province_id") REFERENCES "provinces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wards" ADD CONSTRAINT "wards_province_id_fkey" FOREIGN KEY ("province_id") REFERENCES "provinces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clubs" ADD CONSTRAINT "clubs_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "venues" ADD CONSTRAINT "venues_province_id_fkey" FOREIGN KEY ("province_id") REFERENCES "provinces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_module_code_fkey" FOREIGN KEY ("module_code") REFERENCES "app_modules"("code") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "masters" ADD CONSTRAINT "masters_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "masters" ADD CONSTRAINT "masters_province_id_fkey" FOREIGN KEY ("province_id") REFERENCES "provinces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_wards" ADD CONSTRAINT "master_wards_master_id_fkey" FOREIGN KEY ("master_id") REFERENCES "masters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_wards" ADD CONSTRAINT "master_wards_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_wards" ADD CONSTRAINT "master_wards_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instructors" ADD CONSTRAINT "instructors_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instructors" ADD CONSTRAINT "instructors_club_id_fkey" FOREIGN KEY ("club_id") REFERENCES "clubs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_instructors" ADD CONSTRAINT "club_instructors_club_id_fkey" FOREIGN KEY ("club_id") REFERENCES "clubs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_instructors" ADD CONSTRAINT "club_instructors_instructor_id_fkey" FOREIGN KEY ("instructor_id") REFERENCES "instructors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_instructors" ADD CONSTRAINT "club_instructors_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_settings" ADD CONSTRAINT "system_settings_province_id_fkey" FOREIGN KEY ("province_id") REFERENCES "provinces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_settings" ADD CONSTRAINT "system_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_profiles" ADD CONSTRAINT "student_profiles_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "classes" ADD CONSTRAINT "classes_club_id_fkey" FOREIGN KEY ("club_id") REFERENCES "clubs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "classes" ADD CONSTRAINT "classes_default_venue_id_fkey" FOREIGN KEY ("default_venue_id") REFERENCES "venues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_schedules" ADD CONSTRAINT "training_schedules_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_schedules" ADD CONSTRAINT "training_schedules_instructor_id_fkey" FOREIGN KEY ("instructor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_schedules" ADD CONSTRAINT "training_schedules_venue_id_fkey" FOREIGN KEY ("venue_id") REFERENCES "venues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "training_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_closed_by_fkey" FOREIGN KEY ("closed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_unlocked_by_fkey" FOREIGN KEY ("unlocked_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_entries" ADD CONSTRAINT "attendance_entries_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "training_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_entries" ADD CONSTRAINT "attendance_entries_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_entries" ADD CONSTRAINT "attendance_entries_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "enrollments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_entries" ADD CONSTRAINT "attendance_entries_confirmed_by_fkey" FOREIGN KEY ("confirmed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_changes" ADD CONSTRAINT "attendance_changes_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "training_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_changes" ADD CONSTRAINT "attendance_changes_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_changes" ADD CONSTRAINT "attendance_changes_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_unlock_requests" ADD CONSTRAINT "attendance_unlock_requests_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "training_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_unlock_requests" ADD CONSTRAINT "attendance_unlock_requests_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_unlock_requests" ADD CONSTRAINT "attendance_unlock_requests_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "training_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "belt_exams" ADD CONSTRAINT "belt_exams_province_id_fkey" FOREIGN KEY ("province_id") REFERENCES "provinces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "belt_exams" ADD CONSTRAINT "belt_exams_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "belt_exams" ADD CONSTRAINT "belt_exams_host_club_id_fkey" FOREIGN KEY ("host_club_id") REFERENCES "clubs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "belt_exams" ADD CONSTRAINT "belt_exams_results_locked_by_fkey" FOREIGN KEY ("results_locked_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "belt_exams" ADD CONSTRAINT "belt_exams_completed_by_fkey" FOREIGN KEY ("completed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_candidates" ADD CONSTRAINT "exam_candidates_exam_id_fkey" FOREIGN KEY ("exam_id") REFERENCES "belt_exams"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_candidates" ADD CONSTRAINT "exam_candidates_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_candidates" ADD CONSTRAINT "exam_candidates_club_id_fkey" FOREIGN KEY ("club_id") REFERENCES "clubs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_candidates" ADD CONSTRAINT "exam_candidates_source_ward_id_fkey" FOREIGN KEY ("source_ward_id") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_candidates" ADD CONSTRAINT "exam_candidates_target_rank_id_fkey" FOREIGN KEY ("target_rank_id") REFERENCES "belt_ranks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_candidates" ADD CONSTRAINT "exam_candidates_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_candidates" ADD CONSTRAINT "exam_candidates_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_candidates" ADD CONSTRAINT "exam_candidates_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_exam_id_fkey" FOREIGN KEY ("exam_id") REFERENCES "belt_exams"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "promotion_proposals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_entered_by_fkey" FOREIGN KEY ("entered_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "belt_history" ADD CONSTRAINT "belt_history_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "belt_history" ADD CONSTRAINT "belt_history_rank_id_fkey" FOREIGN KEY ("rank_id") REFERENCES "belt_ranks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "belt_history" ADD CONSTRAINT "belt_history_exam_result_id_fkey" FOREIGN KEY ("exam_result_id") REFERENCES "exam_results"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "belt_history" ADD CONSTRAINT "belt_history_awarded_by_fkey" FOREIGN KEY ("awarded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tuition_rate_id_fkey" FOREIGN KEY ("tuition_rate_id") REFERENCES "tuition_rates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_relief_id_fkey" FOREIGN KEY ("relief_id") REFERENCES "tuition_reliefs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tuition_rates" ADD CONSTRAINT "tuition_rates_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tuition_reliefs" ADD CONSTRAINT "tuition_reliefs_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tuition_reliefs" ADD CONSTRAINT "tuition_reliefs_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tuition_reliefs" ADD CONSTRAINT "tuition_reliefs_submitted_by_fkey" FOREIGN KEY ("submitted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tuition_reliefs" ADD CONSTRAINT "tuition_reliefs_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_recipients" ADD CONSTRAINT "notification_recipients_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_recipients" ADD CONSTRAINT "notification_recipients_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_province_id_fkey" FOREIGN KEY ("province_id") REFERENCES "provinces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_published_by_fkey" FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- BackfillIdentity (v20 people + dynamic roles). Idempotent: only NULL targets are
-- touched, and no data leaves the database (identity data is copied between tables).
-- System roles carry the same codes/names as prisma/seed.ts so accounts can point at them.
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

-- The DDL above already enforces the person foreign keys, so every link below is
-- made in the same statement that inserts its identity row (insert-then-link CTE).
-- One identity row per account. people.email is unique, so when two accounts differ
-- only by letter case the earlier account keeps the identity row and the later one
-- stays unlinked (person_id NULL) for V20-02 to resolve.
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

-- Every other live student (minors have no account) gets an identity row built
-- from the profile, which already holds the real name and contact data. Soft-deleted
-- profiles are left alone. pending is MATERIALIZED so the generated id is stable
-- between the INSERT and the UPDATE that links it.
WITH pending AS MATERIALIZED (
    SELECT sp."id" AS profile_id, gen_random_uuid() AS person_id, sp."full_name", sp."phone",
           sp."address", sp."created_at"
    FROM "student_profiles" sp
    WHERE sp."person_id" IS NULL AND sp."deleted_at" IS NULL
),
created AS (
    INSERT INTO "people" (id, full_name, phone, address, created_at)
    SELECT person_id, full_name, phone, address, created_at FROM pending
    RETURNING id
)
UPDATE "student_profiles" sp
SET "person_id" = pending.person_id
FROM pending
WHERE sp."id" = pending.profile_id AND sp."person_id" IS NULL;

-- The shared identity row takes the student's real name and contact details.
UPDATE "people" p
SET "full_name" = sp."full_name",
    "phone" = COALESCE(p."phone", sp."phone"),
    "address" = COALESCE(p."address", sp."address")
FROM "users" u
JOIN "student_profiles" sp ON sp."user_id" = u."id"
WHERE p."id" = u."person_id";

-- ExcludeConstraint (btree_gist): no overlapping enrollment periods for the same
-- student in the same class while the row is not cancelled — DB-level enforcement
-- of the same-day/open-enrollment guard the service already applies. Scoped to
-- (student, class) deliberately: students may hold enrollments in several classes
-- (monthly billing aggregates them into one invoice).
-- enrolled_at/left_at are naive UTC timestamps, so ::date is the UTC calendar day
-- (no session time zone involved) — the same day window the service applies.
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_period_overlap_excl"
EXCLUDE USING gist (
    "student_id" WITH =,
    "class_id" WITH =,
    daterange(("enrolled_at")::date, ("left_at")::date, '[)') WITH &&
) WHERE ("cancelled_at" IS NULL);

-- ExcludeConstraint: a training schedule must not overlap another one for the same
-- class, instructor or venue while not cancelled (BA training_schedules).
ALTER TABLE "training_schedules" ADD CONSTRAINT "training_schedules_class_overlap_excl"
EXCLUDE USING gist ("class_id" WITH =, tsrange("starts_at", "ends_at", '[)') WITH &&)
WHERE ("status" <> 'CANCELLED');
ALTER TABLE "training_schedules" ADD CONSTRAINT "training_schedules_instructor_overlap_excl"
EXCLUDE USING gist ("instructor_id" WITH =, tsrange("starts_at", "ends_at", '[)') WITH &&)
WHERE ("status" <> 'CANCELLED');
ALTER TABLE "training_schedules" ADD CONSTRAINT "training_schedules_venue_overlap_excl"
EXCLUDE USING gist ("venue_id" WITH =, tsrange("starts_at", "ends_at", '[)') WITH &&)
WHERE ("status" <> 'CANCELLED');
