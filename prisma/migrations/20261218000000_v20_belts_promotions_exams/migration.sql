-- V20-06: Belt ranks, promotion proposals (reviewer snapshot + 1 PENDING per student),
-- belt exams (approval workflow + creator/reviewer attribution), and append-only belt_history trigger.

-- 1. PromotionProposal reviewer snapshot & classId index + partial unique PENDING guard
ALTER TABLE "promotion_proposals"
ADD COLUMN "reviewed_name" VARCHAR(150),
ADD COLUMN "reviewed_role" VARCHAR(50);

CREATE INDEX "promotion_proposals_class_id_idx" ON "promotion_proposals"("class_id");

CREATE UNIQUE INDEX "promotion_proposals_one_pending_per_student_idx"
ON "promotion_proposals"("student_id")
WHERE "status" = 'PENDING';

-- 2. BeltExam v20 approval status and creator/reviewer attribution
ALTER TABLE "belt_exams"
ADD COLUMN "approval_status" "ReviewState" NOT NULL DEFAULT 'PENDING',
ADD COLUMN "created_by" UUID,
ADD COLUMN "reviewed_by" UUID,
ADD COLUMN "reviewed_name" VARCHAR(150),
ADD COLUMN "reviewed_role" VARCHAR(50),
ADD COLUMN "reviewed_at" TIMESTAMP(3),
ADD COLUMN "review_reason" VARCHAR(500);

ALTER TABLE "belt_exams"
ADD CONSTRAINT "belt_exams_created_by_fkey"
FOREIGN KEY ("created_by") REFERENCES "users"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "belt_exams"
ADD CONSTRAINT "belt_exams_reviewed_by_fkey"
FOREIGN KEY ("reviewed_by") REFERENCES "users"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "belt_exams_province_id_idx" ON "belt_exams"("province_id");
CREATE INDEX "belt_exams_ward_id_idx" ON "belt_exams"("ward_id");
CREATE INDEX "belt_exams_approval_status_idx" ON "belt_exams"("approval_status");

-- 3. Append-only immutability trigger on belt_history (UPDATE/DELETE forbidden)
CREATE OR REPLACE FUNCTION prevent_belt_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'belt_history is append-only and cannot be updated or deleted';
END;
$$;

CREATE TRIGGER belt_history_append_only_trg
BEFORE UPDATE OR DELETE ON "belt_history"
FOR EACH ROW EXECUTE FUNCTION prevent_belt_history_mutation();
