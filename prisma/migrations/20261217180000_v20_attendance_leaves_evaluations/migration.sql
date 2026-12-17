-- V20-05: Attendance workflow cutover (migrate & drop legacy_attendance_*),
-- R6 unlock request linkage + append-only attendance_changes trigger,
-- leave_requests schedule uniqueness + reviewer snapshots, and
-- student_evaluations v20 shape (period date, Decimal(4,2) rating, status).

-- 1. AttendanceEntry stable UUID id for GET /api/v1/attendance/:id
ALTER TABLE "attendance_entries"
ADD COLUMN "id" UUID NOT NULL DEFAULT gen_random_uuid();

CREATE UNIQUE INDEX "attendance_entries_id_key" ON "attendance_entries"("id");

-- 2. R6 unlock request foreign keys on attendance_sessions and attendance_changes
ALTER TABLE "attendance_sessions"
ADD COLUMN "unlock_request_id" UUID;

CREATE INDEX "attendance_sessions_unlock_request_id_idx" ON "attendance_sessions"("unlock_request_id");

ALTER TABLE "attendance_sessions"
ADD CONSTRAINT "attendance_sessions_unlock_request_id_fkey"
FOREIGN KEY ("unlock_request_id") REFERENCES "attendance_unlock_requests"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "attendance_changes"
ADD COLUMN "unlock_request_id" UUID;

CREATE INDEX "attendance_changes_unlock_request_id_idx" ON "attendance_changes"("unlock_request_id");

ALTER TABLE "attendance_changes"
ADD CONSTRAINT "attendance_changes_unlock_request_id_fkey"
FOREIGN KEY ("unlock_request_id") REFERENCES "attendance_unlock_requests"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

-- 3. At most one PENDING unlock request per training schedule (DB-level guard)
ALTER TABLE "attendance_unlock_requests"
ADD CONSTRAINT "attendance_unlock_requests_one_pending_excl"
EXCLUDE USING gist ("schedule_id" WITH =)
WHERE ("status" = 'PENDING');

-- 4. Append-only immutability trigger on attendance_changes (UPDATE/DELETE forbidden)
CREATE OR REPLACE FUNCTION prevent_attendance_changes_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'attendance_changes is append-only and cannot be updated or deleted';
END;
$$;

CREATE TRIGGER attendance_changes_append_only_trg
BEFORE UPDATE OR DELETE ON "attendance_changes"
FOR EACH ROW EXECUTE FUNCTION prevent_attendance_changes_mutation();

-- 5. Migrate legacy v3 attendance rows into training_schedules / attendance_sessions / attendance_entries
DO $$
DECLARE
  v_province_id UUID;
  v_venue_id UUID;
BEGIN
  IF EXISTS (SELECT 1 FROM "legacy_attendance_sessions") THEN
    SELECT "id" INTO v_province_id
    FROM "provinces"
    ORDER BY "created_at" ASC
    LIMIT 1;

    IF v_province_id IS NULL THEN
      INSERT INTO "provinces" ("id", "code", "name")
      VALUES (gen_random_uuid(), 'HCM', 'Thành phố Hồ Chí Minh')
      ON CONFLICT ("code") DO NOTHING;

      SELECT "id" INTO v_province_id
      FROM "provinces"
      WHERE "code" = 'HCM'
      LIMIT 1;
    END IF;

    SELECT "id" INTO v_venue_id
    FROM "venues"
    WHERE "province_id" = v_province_id AND "location_key" = 'legacy-default-venue'
    LIMIT 1;

    IF v_venue_id IS NULL THEN
      INSERT INTO "venues" ("id", "province_id", "name", "location_key")
      VALUES (gen_random_uuid(), v_province_id, 'Legacy Default Venue', 'legacy-default-venue')
      ON CONFLICT ("province_id", "location_key") DO NOTHING;

      SELECT "id" INTO v_venue_id
      FROM "venues"
      WHERE "province_id" = v_province_id AND "location_key" = 'legacy-default-venue'
      LIMIT 1;
    END IF;

    WITH numbered_legacy AS (
      SELECT
        ls."id",
        ls."class_id",
        ls."instructor_id",
        COALESCE(c."default_venue_id", v_venue_id) AS "venue_id",
        ls."session_date",
        ls."created_at",
        ROW_NUMBER() OVER (PARTITION BY ls."session_date" ORDER BY ls."created_at", ls."id") - 1 AS "rn"
      FROM "legacy_attendance_sessions" ls
      JOIN "classes" c ON c."id" = ls."class_id"
    )
    INSERT INTO "training_schedules" (
      "id",
      "class_id",
      "instructor_id",
      "venue_id",
      "session_date",
      "starts_at",
      "ends_at",
      "status",
      "created_at"
    )
    SELECT
      nl."id",
      nl."class_id",
      nl."instructor_id",
      nl."venue_id",
      nl."session_date",
      (nl."session_date"::timestamp AT TIME ZONE 'UTC') + interval '16 hours' + (nl."rn" * interval '1 second'),
      (nl."session_date"::timestamp AT TIME ZONE 'UTC') + interval '16 hours' + (nl."rn" * interval '1 second') + interval '500 milliseconds',
      'COMPLETED'::"ScheduleState",
      nl."created_at"
    FROM numbered_legacy nl
    ON CONFLICT ("id") DO NOTHING;

    INSERT INTO "attendance_sessions" (
      "schedule_id",
      "class_id",
      "status",
      "closed_at",
      "closed_by",
      "created_at"
    )
    SELECT
      ls."id",
      ls."class_id",
      'CLOSED'::"SessionState",
      ls."created_at",
      ls."instructor_id",
      ls."created_at"
    FROM "legacy_attendance_sessions" ls
    ON CONFLICT ("schedule_id") DO NOTHING;

    INSERT INTO "attendance_entries" (
      "id",
      "schedule_id",
      "student_id",
      "enrollment_id",
      "status",
      "confirmed_at",
      "confirmed_by",
      "note"
    )
    SELECT
      lr."id",
      ls."id",
      lr."student_id",
      enr."id",
      lr."status"::text::"AttendanceEntryStatus",
      COALESCE(lr."updated_at", lr."created_at"),
      lr."recorded_by",
      lr."note"
    FROM "legacy_attendance_records" lr
    JOIN "legacy_attendance_sessions" ls ON ls."id" = lr."attendance_session_id"
    JOIN LATERAL (
      SELECT e."id"
      FROM "enrollments" e
      WHERE e."student_id" = lr."student_id"
        AND e."class_id" = ls."class_id"
        AND e."cancelled_at" IS NULL
      ORDER BY
        (daterange((e."enrolled_at")::date, (e."left_at")::date, '[)') @> ls."session_date") DESC,
        e."enrolled_at" DESC
      LIMIT 1
    ) enr ON true
    ON CONFLICT ("schedule_id", "student_id") DO NOTHING;
  END IF;
END $$;

-- 6. Drop legacy v3 attendance tables and enum
DROP TABLE "legacy_attendance_records";
DROP TABLE "legacy_attendance_sessions";
DROP TYPE IF EXISTS "AttendanceStatus";

-- 7. Update leave_requests for v20 schedule-linked workflow & optimistic locking
DROP INDEX IF EXISTS "leave_requests_student_id_class_id_session_date_key";

ALTER TABLE "leave_requests"
ADD COLUMN "reviewed_name" VARCHAR(150),
ADD COLUMN "reviewed_role" VARCHAR(50);

CREATE INDEX "leave_requests_schedule_id_idx" ON "leave_requests"("schedule_id");

ALTER TABLE "leave_requests"
ADD CONSTRAINT "leave_requests_one_valid_schedule_excl"
EXCLUDE USING gist ("student_id" WITH =, "schedule_id" WITH =)
WHERE ("schedule_id" IS NOT NULL AND "status" IN ('PENDING', 'APPROVED'));

-- 8. Update student_evaluations for v20 shape (period DATE, Decimal(4,2) rating, status, RESTRICT class FK)
ALTER TABLE "student_evaluations"
ADD COLUMN "period" DATE,
ADD COLUMN "status" "ActivityState" NOT NULL DEFAULT 'ACTIVE';

UPDATE "student_evaluations"
SET "period" = make_date("period_year", "period_month", 1)
WHERE "period" IS NULL
  AND "period_year" IS NOT NULL
  AND "period_month" IS NOT NULL
  AND "period_month" BETWEEN 1 AND 12;

ALTER TABLE "student_evaluations"
ALTER COLUMN "rating" TYPE DECIMAL(4,2) USING "rating"::DECIMAL(4,2);

ALTER TABLE "student_evaluations"
ADD CONSTRAINT "student_evaluations_rating_range_chk" CHECK ("rating" >= 0 AND "rating" <= 10);

ALTER TABLE "student_evaluations"
DROP CONSTRAINT IF EXISTS "student_evaluations_class_id_fkey";

ALTER TABLE "student_evaluations"
ADD CONSTRAINT "student_evaluations_class_id_fkey"
FOREIGN KEY ("class_id") REFERENCES "classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DROP INDEX IF EXISTS "student_evaluations_student_id_author_user_id_period_month__key";

CREATE UNIQUE INDEX "student_evaluations_student_id_class_id_period_key"
ON "student_evaluations"("student_id", "class_id", "period");

CREATE INDEX "student_evaluations_class_id_period_idx"
ON "student_evaluations"("class_id", "period");
