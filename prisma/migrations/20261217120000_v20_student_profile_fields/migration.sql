-- V20-04: additive student_profiles fields (studentCode, parentName, parentPhone, provinceId, clubId)
-- Additive and idempotent so existing v3/v20 rows and scripts/verify-v20-baseline-upgrade.sh stay compatible.

ALTER TABLE "student_profiles"
  ADD COLUMN "student_code" VARCHAR(32),
  ADD COLUMN "parent_name" VARCHAR(100),
  ADD COLUMN "parent_phone" VARCHAR(20),
  ADD COLUMN "province_id" UUID,
  ADD COLUMN "club_id" UUID;

CREATE UNIQUE INDEX "student_profiles_student_code_key" ON "student_profiles"("student_code");
CREATE INDEX "student_profiles_province_id_idx" ON "student_profiles"("province_id");
CREATE INDEX "student_profiles_club_id_idx" ON "student_profiles"("club_id");

ALTER TABLE "student_profiles"
  ADD CONSTRAINT "student_profiles_province_id_fkey"
  FOREIGN KEY ("province_id") REFERENCES "provinces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "student_profiles"
  ADD CONSTRAINT "student_profiles_club_id_fkey"
  FOREIGN KEY ("club_id") REFERENCES "clubs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Idempotent backfill for existing rows
UPDATE "student_profiles"
SET "student_code" = 'VS-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))
WHERE "student_code" IS NULL;

UPDATE "student_profiles" sp
SET "club_id" = sub."club_id"
FROM (
  SELECT DISTINCT ON (e."student_id") e."student_id", c."club_id"
  FROM "enrollments" e
  JOIN "classes" c ON c."id" = e."class_id"
  WHERE e."cancelled_at" IS NULL AND c."club_id" IS NOT NULL
  ORDER BY e."student_id", (e."left_at" IS NULL) DESC, e."enrolled_at" DESC
) sub
WHERE sp."id" = sub."student_id" AND sp."club_id" IS NULL;

UPDATE "student_profiles" sp
SET "province_id" = COALESCE(
  (SELECT u."province_id" FROM "users" u WHERE u."id" = sp."user_id"),
  (SELECT w."province_id" FROM "clubs" c JOIN "wards" w ON w."id" = c."ward_id" WHERE c."id" = sp."club_id"),
  (SELECT p."id" FROM "provinces" p WHERE p."code" = 'HCM' LIMIT 1)
)
WHERE sp."province_id" IS NULL;
