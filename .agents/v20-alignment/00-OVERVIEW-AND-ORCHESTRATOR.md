# VovinamApiNode — v20 Alignment Orchestrator

This folder contains the structured prompt suite and reconciled specification for upgrading **VovinamApiNode** from its current v3 baseline (`docs/PLAN.md`, single-club, 4 static roles) to the BA's v20 specification — **current BA drop: `E:\Vovinam_TaiLieu_SoDo`** (supersedes `E:\Vovinam_TaiLieu`; SQL/REST baseline in `E:\Vovinam`), **excluding payment execution/reconciliation** (handled by a separate developer).

> [!IMPORTANT]
> **Read `01-SPEC-AND-REALITY-AUDIT.md` and `02-PAYMENT-BOUNDARY-CONTRACT.md` BEFORE executing any task.**
> Do NOT blindly rewrite working security, auth, logging, OpenAPI, or CI foundations. Evolve the modular monolith incrementally with versioned Prisma migrations, unit tests, E2E tests, and regenerated `openapi.json`.

> [!DECISION — Owner, 2026-12-08]
> **R1 resolved: DROP TOTP MFA; use Redis + SVG CAPTCHA + `HTTP 423` lockout** per `UC-01.01` v20 (verified consistent across the whole `E:\Vovinam_TaiLieu_SoDo` drop: docx, class diagram, 360 sequences, `Danh_muc_REST_API.html` `API-190`). See `DECISIONS_LOG.md` and `R1` in the audit file.

---

## Current Repository Baseline (Verified 2026-12-07)

- **Stack:** NestJS 11 (Express), TypeScript strict, Prisma 6, PostgreSQL, REST `/api/v1`, Pino, Helmet, `@nestjs/throttler`, Swagger/OpenAPI + Spectral.
- **Current Scale:** 28 Prisma models (`prisma/schema.prisma`), 88 OpenAPI paths / 111 operations (`openapi.json`), 19 controllers.
- **Strong Foundations to Preserve:**
  - `src/common/` (envelope `{code, message, data}`, exception filter, `ParseUuidPipe`, `PaginationDto`, `IpThrottlerGuard` with IPv6 `/64`, `SharedStore`, `RequestIdMiddleware`).
  - `src/config/` (Joi fail-fast env validation).
  - `src/auth/` (JWT `kid` rotation, `pwd_version` instant revocation, refresh token rotation + reuse detection, anti-enumeration timing, `AuthIpThrottleGuard`, AES-256-GCM sealing infra). *Note: the TOTP MFA gate is being **replaced** by Redis + SVG CAPTCHA per the owner decision above — keep the surrounding session/secret machinery, remove the TOTP flow.*
  - `src/students/student-ownership.service.ts` (404 anti-IDOR posture) and `src/students/serialize-student.ts`.
  - `src/openapi/` (`enrich-openapi.ts` + `openapi.contract.spec.ts` fail-loud drift guard).

---

## Non-Negotiable Engineering Rules

All immutable rules in `.agents/prompts/00-global-contract.md` remain in force:
1. **Modular Monolith:** Controllers never access Prisma directly; Services never import HTTP classes (`Request`, `Response`, guards).
2. **Contract Sync:** Every route/DTO/status change MUST update Swagger decorators + `src/openapi/contract.ts`, then run `npm run openapi:generate` and `npm run contract:lint` (0 errors).
3. **Database Integrity:** Never edit applied migrations; add new versioned migrations via `prisma migrate dev` / verify empty replay. Financial records (`invoices` and payment chain) are never hard-deleted.
4. **Testing & Gates:** Every task must include unit + E2E/security regression tests and pass:
   - `npm run format:check`
   - `npm run lint`
   - `npm run typecheck`
   - `npm test -- --coverage`
   - `npm run test:e2e`
   - `npm run build`
   - `npm run openapi:generate` + `npm run contract:lint`
5. **Payment Exclusion:** Do NOT modify or implement `/online-payments*`, `/transactions*`, `/payment-confirmations*`, `collect-cash`, `pay-online`, `transfer_requests`, `verified_receipts`, or payment gateway webhooks/adapters unless explicitly coordinating the shared `invoices` table per `02-PAYMENT-BOUNDARY-CONTRACT.md`.

---

## How an AI Agent Should Work With These Prompts

Run **exactly ONE task** per session in strict dependency order:

| Order | Task ID | File | Scope Summary |
|---|---|---|---|
| 1 | `V20-01` | [01-architecture-decisions-and-schema.md](./tasks/01-architecture-decisions-and-schema.md) | Resolve remaining spec conflicts with user (R4 tuition-exempt config, payment invoices, minor flow — R1 auth is already DECIDED), design target Prisma schema (`provinces`..`exam_candidates`), remove MFA models, add `version` fields, migrate & seed |
| 2 | `V20-02` | [02-auth-profile-users-rbac.md](./tasks/02-auth-profile-users-rbac.md) | `PATCH /auth/profile`, email/phone login + `requiresAccountSelection`, `GET /users/:id`, `people`-linked `/users`, dynamic `/roles` & `/permissions` + `ScopeService` |
| 3 | `V20-03` | [03-organization-and-staff.md](./tasks/03-organization-and-staff.md) | `/wards`, `/clubs`, `/venues` (gap fix), `/organization/navigation`, `/lookups`, `/masters` + `master_wards`, `/instructors` + `club_instructors` |
| 4 | `V20-04` | [04-students-classes-enrollments-schedules.md](./tasks/04-students-classes-enrollments-schedules.md) | `/students` v20 fields + atomic enroll, `/classes` + `DELETE`, `/enrollments` `GET/:id`/`PATCH`/`DELETE`/`batch-transfer`, `training_schedules` (`/schedules` + `/clubs/:id/sync-schedules`) |
| 5 | `V20-05` | [05-attendance-workflow-leaves-evaluations.md](./tasks/05-attendance-workflow-leaves-evaluations.md) | `/attendance` list/detail, `/attendance-workflow/*` (`dates`, `sessions`, `present`, `close`, `undo`, `correct`, `unlock-request`, `unlock-approve`) + `attendance_changes`, `/leaves` v20 (`scheduleId`, `expectedVersion`), `/evaluations` v20 |
| 6 | `V20-06` | [06-belts-promotions-exams-results.md](./tasks/06-belts-promotions-exams-results.md) | `/belt-ranks` v20, `/promotions` + `bulk-review`, `/belt-exams` approval + `candidates` + `send-fees` + `complete` + `lock/unlock-results`, `/exam-results` 4-score + 2-step approve + CSV import, `/belt-history` |
| 7 | `V20-07` | [07-tuition-reliefs-and-invoices-non-payment.md](./tasks/07-tuition-reliefs-and-invoices-non-payment.md) | `/tuition` (`tuition_rates` per class+month), `/tuition-relief` (proposal + hierarchical approve/reject), `/invoices` (`PATCH` override, `DELETE`, `batch`, `WAIVED`) — *no payment processing* |
| 8 | `V20-08` | [08-announcements-notifications-reports-admin.md](./tasks/08-announcements-notifications-reports-admin.md) | `/announcements` `DRAFT -> PUBLISHED` fan-out, `/notifications` `read-all` + workflow links, `/dashboard`, `/reports/overview`, `/report-charts/*`, `/student-report`, `/exports/system` (`.xlsx`), `/settings`, `/audit` |

### Session Protocol
1. Read this file + `01-SPEC-AND-REALITY-AUDIT.md` + `02-PAYMENT-BOUNDARY-CONTRACT.md`.
2. Inspect `git status`, `IMPLEMENTATION_PROGRESS.md`, `prisma/schema.prisma`, and existing tests.
3. Load ONLY the single target task file from `tasks/`.
4. If the task lists **Open Decisions** that are not yet answered in `DECISIONS_LOG.md` (create once resolved), ask the user BEFORE editing code.
5. Implement, write/update tests, run all quality gates, update `IMPLEMENTATION_PROGRESS.md`, and stop.
