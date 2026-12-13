-- V20-01 review: three parts of the target schema that the baseline left out.
-- Everything here is additive; no existing column is renamed, retyped or dropped.
-- 1. training_schedules.session_date: the business date of a session (BA
--    session_date). POST /schedules combines it with a time of day in Vietnamese
--    time, so it cannot be derived from the UTC starts_at. It is a plain column
--    like exam_results.total_score: a GENERATED column is invisible to Prisma.
-- 2. promotion_proposals.class_id + version: POST /promotions takes classId and
--    its reviews compare expectedVersion (UC-21).
-- 3. belt_exams.results_unlocked_at / results_unlocked_by: who reopened locked
--    results and when (UC-22.18), next to the existing lock trail.

-- AlterTable
ALTER TABLE "belt_exams" ADD COLUMN     "results_unlocked_at" TIMESTAMP(3),
ADD COLUMN     "results_unlocked_by" UUID;

-- AlterTable
ALTER TABLE "promotion_proposals" ADD COLUMN     "class_id" UUID,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "training_schedules" ADD COLUMN     "session_date" DATE;

-- SessionDate: no code writes training_schedules yet, so the table is empty
-- everywhere. The backfill only keeps SET NOT NULL safe on a database where a
-- row was inserted by hand.
UPDATE "training_schedules" SET "session_date" = "starts_at"::date WHERE "session_date" IS NULL;

-- AlterTable
ALTER TABLE "training_schedules" ALTER COLUMN "session_date" SET NOT NULL;

-- AddForeignKey
ALTER TABLE "belt_exams" ADD CONSTRAINT "belt_exams_results_unlocked_by_fkey" FOREIGN KEY ("results_unlocked_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_proposals" ADD CONSTRAINT "promotion_proposals_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
