# TASK V20-05 — Attendance Workflow, Unlock Requests, Leaves & Evaluations

## Prerequisites
- `TASK V20-04` completed (`training_schedules` and `enrollments` with `joinedOn`/`leftOn` active).

## Target Endpoints & Specifications
1. **Attendance Read Surface (`UC-17.01`..`UC-17.08`, `API-051`..`API-052`):**
   - `GET /api/v1/attendance` (paginated list with filters: classId, status, month, studentId, search; scoped by `ScopeService` / ownership guard).
   - `GET /api/v1/attendance/:id` (detail of an entry, uniform `404` outside scope).
   - Keep `GET /api/v1/students/:id/attendance` and `GET /api/v1/attendance/summary` working or mapped cleanly.
2. **Attendance Workflow (`UC-17.09`..`UC-17.19`, `API-157`..`API-163` + v20 unlock):**
   - `GET /api/v1/attendance-workflow/dates` (dates having `training_schedules` in caller's scope).
   - `GET /api/v1/attendance-workflow/sessions?date=YYYY-MM-DD` (sessions on that date).
   - `GET /api/v1/attendance-workflow/sessions/:id` (roster of eligible students enrolled on `sessionDate`, current entry statuses, and approved leave indicator).
   - `POST /api/v1/attendance-workflow/sessions/:id/present` (`UC-17.12`): mark selected `studentIds` as `PRESENT` (or `LATE` if supported) while session is `OPEN` and schedule has started (`startsAt <= now`, not `CANCELLED`). **R6 hardening:** if the session was previously unlocked (`unlockedAt` is set), every mark edit through this endpoint MUST also write a `CORRECTION` row to `attendance_changes` referencing the unlock request — no silent edits after an unlock.
   - `POST /api/v1/attendance-workflow/sessions/:id/undo` (`UC-17.13`): revert `PRESENT`/`LATE` back to `UNMARKED` while session is `OPEN`, requiring `reason`, writing `UNDO` row to append-only `attendance_changes`.
   - `POST /api/v1/attendance-workflow/sessions/:id/close` (`UC-17.14`): after `endsAt <= now`, fill all `UNMARKED` enrolled students as `EXCUSED` if they have an `APPROVED` leave request for that exact `scheduleId`, else `ABSENT`; lock session to `CLOSED` and mark schedule `COMPLETED`.
   - `POST /api/v1/attendance-workflow/sessions/:id/correct` (`UC-17.15`): `ADMIN` or `MASTER` only on `CLOSED` session, requiring `reason`, updating status (never back to `UNMARKED`) and writing `CORRECTION` row to `attendance_changes`.
   - `POST /api/v1/attendance-workflow/sessions/:id/unlock-request` (`UC-17.18`): instructor/master/admin requests reopening a `CLOSED` session with required `reason` (`attendance_unlock_requests` `PENDING`; block duplicate pending request).
   - `POST /api/v1/attendance-workflow/sessions/:id/unlock-approve` (`UC-17.19`): `ADMIN`/`MASTER` approves or rejects unlock request. On `APPROVED`: set the session back to `OPEN`, stamp `unlockedAt` + `unlockedBy` + link the `attendance_unlock_requests` row (all in one transaction), and write an `UNLOCK` audit entry capturing approver and reason (`R6`). On `REJECTED`: keep the session `CLOSED`. The BA prose only says "lưu vết xử lý" — implement the explicit trail above.
3. **Leave Requests (`UC-18.01`..`UC-18.12`, `API-053`..`API-059`):**
   - Align `/leaves` (keep `/leave-requests` alias only if needed for backwards compatibility, or migrate cleanly):
   - `GET /leaves`, `GET /leaves/:id`, `POST /leaves`, `PATCH /leaves/:id`, `DELETE /leaves/:id`.
   - Link directly to `scheduleId` (`training_schedules`); verify `scheduleId` belongs to `classId`, student is enrolled on `sessionDate`, and attendance session is not `CLOSED`. Enforce 1 `PENDING` or `APPROVED` request per `(studentId, scheduleId)`.
   - `POST /leaves/:id/actions/approve` and `POST /leaves/:id/actions/reject` (reason required on reject): enforce optimistic locking (`expectedVersion` -> `409` on mismatch).
4. **Student Evaluations (`UC-19.01`..`UC-19.11`, `API-060`..`API-064`):**
   - Add `GET /api/v1/evaluations/:id`.
   - Update `POST /evaluations` & `PATCH /evaluations/:id`: require `classId`, normalize `period` to first day of month (`YYYY-MM-01`), verify student has a non-cancelled enrollment in `classId` for at least 1 day of that month, validate `rating` in `0..10` (`numeric(4,2)`), and scope `INSTRUCTOR` to own classes.

## Acceptance Criteria
- Unit + E2E tests covering full attendance workflow (`open -> present -> undo -> close with EXCUSED/ABSENT -> correct -> unlock-request -> unlock-approve -> post-unlock present writes CORRECTION trail`), `attendance_changes` immutability, leave request `expectedVersion` 409 conflict, and evaluation period-enrollment validation.
- `openapi.json` regenerated + `npm run contract:lint` 0 errors; all quality gates green.
