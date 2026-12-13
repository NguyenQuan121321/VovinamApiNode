# TASK V20-06 — Belt Ranks, Promotion Proposals, Belt Exams, Exam Results & Belt History

## Prerequisites
- `TASK V20-05` completed.

## Target Endpoints & Specifications
1. **Belt Ranks (`UC-20.01`..`UC-20.08`, `API-065`..`API-069`):**
   - Add `GET /api/v1/belt-ranks/:id` and `DELETE /api/v1/belt-ranks/:id` (block delete with `409` if referenced by students/exams/proposals/history).
   - Add `color`, `description`, `status` (`ACTIVE|PAUSED`); protect `level` from breaking rank order if already in use.
2. **Promotion Proposals (`UC-21.01`..`UC-21.14`, `API-070`..`API-076`, `API-164`):**
   - Include `classId` on `promotion_proposals` (verify active enrollment + target rank active and higher than student's current rank; 1 `PENDING` proposal per student).
   - Add `GET /api/v1/promotion-proposals/:id` (or `/promotions/:id`), `DELETE /promotions/:id`.
   - Support `expectedVersion` (`409` on stale version) on `POST /promotions/:id/actions/approve` and `POST /promotions/:id/actions/reject` (reason required).
   - Add `POST /api/v1/promotions/bulk-review` (`API-164`, `UC-21.12`/`21.13`): batch approve/reject proposals within the same `classId` in one transaction using `{ classId, ids, action, versions, reason? }`.
   - Approval remains advisory: never promotes `students.rank_id` directly.
3. **Belt Exams & Candidates (`UC-22.01`..`UC-22.18`, `API-077`..`API-083` + v20):**
   - `GET/POST/PATCH/DELETE /api/v1/belt-exams` + `GET /belt-exams/:id`: include `provinceId`, `wardId`, `hostClubId`, `examScope`, `rankRange`, `examinerIds`, `startTime`, `fee`, `version`.
   - Exam approval workflow: `POST /belt-exams/:id/actions/approve` and `POST /belt-exams/:id/actions/reject` (`expectedVersion` checked, reason required on reject).
   - Candidates (`UC-22.12`..`22.15`):
     - `GET /api/v1/belt-exams/:id/candidates`
     - `POST /api/v1/belt-exams/:id/candidates` (auto-`APPROVED` for host ward/internal candidates; `PENDING` for guest candidates from other wards).
     - `POST /api/v1/belt-exams/:id/candidates/review` (approve or reject guest candidates with reason).
     - `POST /api/v1/belt-exams/:id/send-fees` (atomically generate `EXAM_FEE` invoices for `APPROVED` candidates with `fee > 0` and no invoice yet, setting `invoiceId` and `feeSentAt`).
   - Exam execution & result locking (`UC-22.16`..`22.18`):
     - `POST /belt-exams/:id/complete` (mark `completedAt`/`completedBy` when `APPROVED`, unlocking score entry).
     - `POST /belt-exams/:id/lock-results` (`resultsLocked = true`).
     - `POST /belt-exams/:id/unlock-results` (`ADMIN` only, requires reason, `resultsLocked = false`).
4. **Exam Results & Belt History (`UC-23.01`..`UC-23.15`, `UC-24.01`..`UC-24.06`, `API-084`..`API-092`):**
   - `GET /api/v1/exam-results`, `GET /api/v1/exam-results/:id`, `POST /api/v1/exam-results`, `PATCH /api/v1/exam-results/:id`, `DELETE /api/v1/exam-results/:id`:
     - Verify exam is `APPROVED` (and completed/unlocked), student enrolled in `classId` on `examDate`, optional `proposalId` is `APPROVED` for same `(student, class, rank)`.
     - Store 4 finite non-negative scores: `quyenScore`, `theoryFitnessScore`, `basicScore`, `sparringScore` (plus computed `totalScore`; total never auto-decides pass/fail).
   - Result decisions (ADMIN only, `expectedVersion`):
     - `POST /api/v1/exam-results/:id/actions/approve` (`outcome: 'PASS' | 'FAIL'`, `expectedVersion`, reason required on `FAIL`):
       - On `PASS`: insert 1 append-only `belt_history` row and promote `students.rankId` ONLY if new rank `level` > current `level` and no newer `belt_history` exists after `examDate`.
     - `POST /api/v1/exam-results/:id/actions/reject`: final rejection (`REJECTED`, reason required, never re-enterable for that exam+student).
   - Bulk import (`UC-23.14`..`23.15`):
     - `GET /api/v1/exam-results/template` (UTF-8 BOM CSV with `studentCode`, 4 score columns).
     - `POST /api/v1/exam-results/import` (validates unlocked exam, candidate eligibility, non-negative finite scores; creates `PENDING` rows and reports per-row errors).
   - `GET /api/v1/belt-history`, `GET /api/v1/belt-history/:id`: role-scoped read of append-only promotions.

## Acceptance Criteria
- Unit + E2E tests for bulk promotion review (version conflict -> rollback), guest candidate review, `send-fees` idempotency, `complete -> import/entry -> lock -> unlock -> approve PASS` promoting rank & writing `belt_history`, `REJECTED` finality, and stale-PASS downgrade guard.
- `openapi.json` regenerated + `npm run contract:lint` 0 errors; all quality gates green.
