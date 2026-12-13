# TASK V20-04 — Students, Classes, Enrollments & Training Schedules

## Prerequisites
- `TASK V20-03` completed (wards, clubs, venues, instructors exist).

## Target Endpoints & Specifications
1. **Students (`UC-11.01`..`UC-11.11`, `API-021`..`API-025`):**
   - Update `POST /api/v1/students`:
     - Generate read-only unique `studentCode`.
     - Require `dob`; require `parentName` and `parentPhone` ONLY when age `< 18` (`UC-11.07` v20). Allow empty email if no login account yet.
     - Accept optional `classId` + `rankId` (`beltRankId`) to create `StudentProfile` + initial `Enrollment` atomically in one transaction (with class capacity lock `FOR UPDATE`).
     - Keep `ParentStudentLink` / `inviteCode` behavior if retained in `DECISIONS_LOG.md`.
   - Update `GET /students`, `GET /students/:id`, `PATCH /students/:id`, `DELETE /students/:id`, `PATCH /students/me`:
     - Enforce `ScopeService` (`MASTER` sees wards' students, `INSTRUCTOR` sees own-class students without sensitive/unrelated contacts per serializer, `STUDENT` sees self).
     - `PATCH` preserves `studentCode`, `personId`, and `currentBeltRankId` (rank changes only via exam `PASS`).
2. **Classes (`UC-14.01`..`UC-14.10`, `API-036`..`API-040`):**
   - Update `POST /classes`, `PATCH /classes/:id`, add `DELETE /classes/:id` (block delete with `409` if enrollments/schedules exist; support `PAUSED` archival).
   - Require `clubId`, `instructorId` (must be assigned/active in same club), `defaultVenueId` (same province, active), `capacity >= 1`, `defaultTuition >= 0`.
   - Enforce capacity-shrink check against current and future enrollments.
3. **Enrollments (`UC-15.01`..`UC-15.11`, `API-041`..`API-045`, `API-168`):**
   - Add `GET /api/v1/enrollments/:id`.
   - Update `POST /api/v1/enrollments`: accepts `studentId`, `classId`, `joinedOn` (`YYYY-MM-DD`); checks capacity across the whole `[joinedOn, leftOn)` range, prevents overlapping non-cancelled enrollments (`EXCLUDE USING gist`), rejects backdating into closed attendance sessions.
   - Add `PATCH /api/v1/enrollments/:id`: sets `leftOn` (`> joinedOn`), rejects cutting off dates that already have attendance entries.
   - Update `DELETE /api/v1/enrollments/:id?reason=...`: cancels ONLY unused future enrollments (`joinedOn > today` and 0 attendance entries), storing `cancelledAt`, `cancelledBy`, `cancellationReason`.
   - Add `POST /api/v1/enrollments/batch-transfer` (`API-168`, `UC-15.10`): sorts `ids` (enrollment IDs, NOT student IDs), closes old enrollment on `effectiveDate` and opens new enrollment in `targetClassId` atomically per item, returning `{ updated, skipped, failedIds, errors }`.
4. **Training Schedules (`UC-16.01`..`UC-16.13`, `API-046`..`API-050` + `UC-08.13`):**
   - Replace/upgrade weekly `ClassSchedule` routes with concrete `training_schedules` endpoints:
     - `GET /api/v1/schedules` (filter by classId, status, month, search; role-scoped).
     - `POST /api/v1/schedules` (single session or recurring 1–16 weeks per `UC-16.13`): derives class instructor, checks active venue in same province, converts Vietnam local date/time (`Asia/Ho_Chi_Minh`) to `startsAt`/`endsAt`, rejects class/instructor/venue time-range overlap (`409`).
     - `GET /api/v1/schedules/:id`, `PATCH /api/v1/schedules/:id`, `DELETE /api/v1/schedules/:id`: reject edits/deletes (`409`) if `attendance_entries` or `CLOSED` session or `leave_requests` already exist.
   - `POST /api/v1/clubs/:id/sync-schedules` (`UC-08.13` + `R3` fix): read per-class `schedule_slots` (falling back to club `schedule_slots`), generate non-overlapping sessions in `training_schedules` for N weeks.

## Acceptance Criteria
- Unit + E2E tests covering `<18` parent-field validation, atomic student+enrollment creation, capacity-over-interval & GiST overlap rejection, `batch-transfer` partial failure reporting, unused enrollment cancel, schedule conflict (same class / same instructor / same venue), and schedule lock after attendance.
- `openapi.json` regenerated + `npm run contract:lint` 0 errors; all quality gates green.
