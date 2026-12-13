# TASK V20-03 — Organization Units (Wards, Clubs, Venues) & Staff (Masters, Instructors)

## Prerequisites
- `TASK V20-02` completed (dynamic permissions + `ScopeService` active).

## Target Endpoints & Specifications
1. **Wards (`UC-07.01`..`UC-07.10`, `API-001`..`API-005`):**
   - `GET /api/v1/wards` (filter search/status/class, paginated, scoped to `ADMIN` province or `MASTER` assigned wards).
   - `POST /api/v1/wards`, `GET /api/v1/wards/:id`, `PATCH /api/v1/wards/:id`, `DELETE /api/v1/wards/:id` (`ADMIN` only for C/E/D per `UC-07.07`..`09`).
   - Server-generated `code` (read-only), unique within province; `DELETE` returns `409` if clubs/exams/users depend on it.
2. **Clubs & Instructor Assignment (`UC-08.01`..`UC-08.12`, `API-006`..`API-010` + v20):**
   - `GET /api/v1/clubs`, `POST /api/v1/clubs`, `GET /api/v1/clubs/:id`, `PATCH /api/v1/clubs/:id`, `DELETE /api/v1/clubs/:id` (`ADMIN` and `MASTER` within assigned `master_wards`).
   - Server-generated `code` (unique within ward), `monthlyTuition` (>= 0), `address` required.
   - `POST /api/v1/clubs/:id/instructors` (`UC-08.11`): assign active instructor to club (`club_instructors`) after checking no schedule overlap across clubs.
   - `DELETE /api/v1/clubs/:id/instructors/:instructorId` (`UC-08.12`): remove assignment (block or warn if instructor still owns active future classes/schedules).
3. **Venues & Provinces (`R2` Gap Resolution):**
   - Add `GET /api/v1/venues`, `POST /api/v1/venues`, `GET /api/v1/venues/:id`, `PATCH /api/v1/venues/:id`, `DELETE /api/v1/venues/:id` scoped by `provinceId` so `classes.defaultVenueId` and `training_schedules.venueId` can be managed cleanly via API.
   - Add `GET /api/v1/provinces` (read-only, paginated, searchable): the BA drop defines no province CRUD at all, but `wards.provinceId` / `students.provinceId` FKs and scope checks need a reference lookup. Scoped roles (`MASTER`, `INSTRUCTOR`, `STUDENT`) see only their own province; creation/mutation stays a seed/migration concern (no public write endpoints).
4. **Organization Navigation & Lookups (`API-146`, `API-147`):**
   - `GET /api/v1/organization/navigation`: returns hierarchical tree `Province -> Wards -> Clubs` filtered to caller's allowed scope.
   - `GET /api/v1/lookups`: returns reference lists (`beltRanks`, `venues`, `wards`, `clubs`, `classes`, `instructors`, `roles` as permitted by caller's scope) for UI dropdowns without over-exposing out-of-scope entities.
5. **Masters (`UC-12.01`..`UC-12.10`, `API-026`..`API-030`):**
   - `GET /api/v1/masters`, `POST /api/v1/masters`, `GET /api/v1/masters/:id`, `PATCH /api/v1/masters/:id`, `DELETE /api/v1/masters/:id`.
   - Support saving `MASTER` with 0 assigned wards (`master_wards` empty -> empty data isolation per `UC-12.07`/`UC-12.08`), plus endpoint/payload to assign/unassign `wardIds` (`master_wards`).
   - Pausing/deleting master profile automatically sets linked `user_accounts.status = PAUSED` and revokes active sessions.
6. **Instructors (`UC-13.01`..`UC-13.10`, `API-031`..`API-035`):**
   - `GET /api/v1/instructors`, `POST /api/v1/instructors`, `GET /api/v1/instructors/:id`, `PATCH /api/v1/instructors/:id`, `DELETE /api/v1/instructors/:id`.
   - Email optional if account not yet provisioned; pausing profile suspends linked user account & revokes sessions; immutable `personId` / origin `clubId` rules enforced on update.

## Acceptance Criteria
- Unit + E2E tests for ward/club/venue CRUD, provinces scoped read, master empty-ward isolation, multi-ward assignment, instructor club assignment + removal, session revocation on staff pause, and cross-ward/cross-province 404 anti-probing.
- `openapi.json` regenerated + `npm run contract:lint` 0 errors; all quality gates green.
