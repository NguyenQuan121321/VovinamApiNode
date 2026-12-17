-- Replace blanket unique constraints with v20 partial unique indexes (V20-07, D2)

-- 1. Tuition rates: max 1 ACTIVE rate per (class_id, period)
DROP INDEX IF EXISTS "tuition_rates_class_id_period_key";
CREATE INDEX IF NOT EXISTS "tuition_rates_class_id_period_idx"
  ON "tuition_rates" ("class_id", "period");
CREATE UNIQUE INDEX IF NOT EXISTS "tuition_rates_one_active_idx"
  ON "tuition_rates" ("class_id", "period")
  WHERE "status" = 'ACTIVE';

-- 2. Tuition reliefs: max 1 PENDING or APPROVED relief per (student_id, class_id, period)
DROP INDEX IF EXISTS "tuition_reliefs_student_id_class_id_period_key";
CREATE INDEX IF NOT EXISTS "tuition_reliefs_student_id_class_id_period_idx"
  ON "tuition_reliefs" ("student_id", "class_id", "period");
CREATE INDEX IF NOT EXISTS "tuition_reliefs_class_id_period_status_idx"
  ON "tuition_reliefs" ("class_id", "period", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "tuition_reliefs_one_valid_idx"
  ON "tuition_reliefs" ("student_id", "class_id", "period")
  WHERE "status" IN ('PENDING', 'APPROVED');

-- 3. Invoices (D2): v20 per-(student, class, period) TUITION uniqueness + legacy classless TUITION idempotency
DROP INDEX IF EXISTS "invoices_student_id_type_period_month_period_year_key";
CREATE INDEX IF NOT EXISTS "invoices_class_id_period_status_idx"
  ON "invoices" ("class_id", "period", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "invoices_tuition_student_class_period_idx"
  ON "invoices" ("student_id", "class_id", "period")
  WHERE "type" = 'TUITION' AND "class_id" IS NOT NULL AND "period" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "invoices_tuition_legacy_student_period_idx"
  ON "invoices" ("student_id", "period_month", "period_year")
  WHERE "type" = 'TUITION' AND "class_id" IS NULL AND "period_month" IS NOT NULL AND "period_year" IS NOT NULL;
