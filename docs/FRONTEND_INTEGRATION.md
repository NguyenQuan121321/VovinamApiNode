# Frontend Integration Guide (V20 Handoff)

This document is the frontend integration handoff for **VovinamApiNode** (V20 domain & security baseline).

## 1. API Contract & Swagger Access

- **OpenAPI Spec (Source of Truth):** [`openapi.json`](../openapi.json) contains **140 paths** and **209 operations** covering all active non-payment V20 endpoints. All business routes use the `/api/v1` prefix; operational endpoints live at root (`/version`, `/healthz`, `/readyz`, `/metrics`).
- **Retired v3 Endpoints Removed:** Superseded v3 endpoints (e.g. `/api/v1/admin/audit-log`, `/api/v1/admin/billing/*`, `/api/v1/discounts*`, `/api/v1/admin/reports/attendance|belts|revenue|tuition`, `/api/v1/notifications/me`, `/api/v1/notifications/:id/read`, `/api/v1/classes/:id/schedules*`, `/api/v1/belt-exams/:id/register`, `/api/v1/exam-registrations*`) have been removed and return `404`.
- **Interactive Swagger UI:** Set `SWAGGER_ENABLED=true` on staging/review environments to access `/docs` (UI) and `/docs-json` (raw OpenAPI JSON). Helmet applies relaxed Swagger CDN/inline CSP **only** on `/docs` and `/docs-json`; all API routes keep strict default CSP.
- **Public Operational Routes:**
  - `GET /version` — returns `{ code, message, data: { service, version, commit } }` (`commit` is the deployed 40-char SHA or `null`).
  - `GET /healthz` — liveness probe (never hits DB/Redis).
  - `GET /readyz` — readiness probe (verifies PostgreSQL `SELECT 1` + Redis `PING` within 3 seconds).
  - `GET /metrics` — Prometheus plain text (requires `Authorization: Bearer <METRICS_TOKEN>`).

## 2. Response Envelope, Pagination & Timezone

- **Uniform JSON Envelope:** Every JSON response (success and error) uses:
  ```json
  { "code": 200, "message": "OK", "data": { ... } }
  ```
  On errors, `data` is `null` and `message` describes the validation/domain error.
- **3 Raw Non-Envelope Routes:**
  1. `GET /metrics` (`text/plain` Prometheus metrics)
  2. `GET /api/v1/exam-results/template` (`text/csv; charset=utf-8` UTF-8 BOM template)
  3. `GET /api/v1/exports/system` (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` `.xlsx` workbook)
- **Pagination:** List endpoints accept `?page=1&limit=20` (`limit` capped at `100`) and return `{ items, total, page, limit }`.
- **Dates, Periods & Timezone:** Club operations follow `Asia/Ho_Chi_Minh` (`UTC+7`). Send calendar dates as `YYYY-MM-DD` and billing/evaluation periods as `YYYY-MM` or `YYYY-MM-DD` (the server normalizes periods to month-start `YYYY-MM-01`).

## 3. Authentication Lifecycle (No TOTP MFA)

> **Important:** V20 removed TOTP MFA (`/api/v1/auth/mfa/*` returns `404`). Security uses password + Redis-backed CAPTCHA challenge + HTTP `423` lockout + single-use email tokens + rotating refresh tokens.

1. **Login (`POST /api/v1/auth/login`):**
   - Accepts `{ email, password }` **or** `{ phone, password }`.
   - **Multi-Account Phone Flow:** Up to `AUTH_MAX_ACCOUNTS_PER_PHONE` active accounts may share one phone number. If multiple active accounts match that phone & password, the backend returns HTTP `200` with:
     ```json
     {
       "requiresAccountSelection": true,
       "accounts": [{ "userId": "...", "email": "...", "fullName": "...", "role": "STUDENT" }]
     }
     ```
     Show the account picker in UI, then re-POST `/api/v1/auth/login` with `{ phone, password, userId }`.
   - **Redis CAPTCHA & 423 Lockout:** After repeated failed logins (`MAX_LOGIN_ATTEMPTS`), responses may require a CAPTCHA challenge or return `423 Locked` (Wait `retryAfterSeconds` before retrying). Fetch a challenge via `GET /api/v1/auth/captcha` (`{ captchaId, svgDataUrl }` or challenge payload) and submit `{ captchaId, captchaAnswer }` with `POST /api/v1/auth/login`.
   - Never pass `accessToken`, `refreshToken`, `password`, or reset/verification tokens in URLs or browser logs.
2. **Self-Registration (`POST /api/v1/auth/register`):** Only adult `STUDENT` or `PARENT` roles may self-register. Instructors, Masters, and Admins are provisioned via `/api/v1/masters`, `/api/v1/instructors`, or `/api/v1/users`.
3. **Token Refresh (`POST /api/v1/auth/refresh-token`):** Rotates opaque refresh token and extends the session expiration window (sliding session). Always serialize refresh calls in the FE HTTP interceptor so parallel 401s do not reuse an already-rotated token.
4. **Session & Profile Endpoints:**
   - `GET /api/v1/auth/me` — returns caller identity, `role`, `scopeLevel`, and granted permissions map (`permissions`) for UI menu/button gating.
   - `PATCH /api/v1/auth/profile`, `POST /api/v1/auth/change-password`, `POST /api/v1/auth/change-email/request|confirm`, `GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/:id`, `POST /api/v1/auth/logout`, `POST /api/v1/auth/logout-all`, `POST /api/v1/auth/deactivate`, `DELETE /api/v1/auth/me`, `GET /api/v1/auth/me/audit-log`.
   - `POST /api/v1/auth/verify-email`, `POST /api/v1/auth/resend-verification`, `POST /api/v1/auth/forgot-password`, `POST /api/v1/auth/reset-password` (public, uniform anti-enumeration responses).

## 4. Dynamic RBAC & 5-Tier Scope Hierarchy

- **Permissions Matrix (VCEDAP):** Actions are `V` (View), `C` (Create), `E` (Edit), `D` (Delete), `A` (Approve), `P` (Process/Publish). Read/manage roles and matrix via `/api/v1/roles` and `GET`/`PATCH /api/v1/permissions`.
- **5 Scope Levels:**
  1. `PROVINCE` (ADMIN) — full province access.
  2. `WARD` (MASTER) — restricted to `master_wards` assignments (0 wards -> empty list / `404`).
  3. `CLUB` (club-scoped custom role) — restricted to single club.
  4. `ASSIGNED` (INSTRUCTOR) — restricted strictly to classes where `class.instructorId === user.id` (assigned attendance/schedules/evaluations), **no financial visibility** (`AD-06`), and student personal contact PII (`email`, `phone`, `address`, `parentName`, `parentPhone`, `emergencyContact*`) is redacted.
  5. `SELF` (STUDENT / PARENT) — own student profile or verified-linked minor profiles.
- **Anti-Probing Rule:** Cross-scope or nonexistent UUIDs return the uniform `404 Not found`. Do not treat `403` as a signal to retry weaker routes.

## 5. Module Workflow Summary

| Module | Key Endpoints | Frontend Notes |
|---|---|---|
| **Org & Lookups** | `/provinces`, `/wards`, `/clubs` (`POST`, `PATCH`, `PUT`, `POST /:id/sync-schedules`, `POST/DELETE /:id/instructors`), `/venues`, `/organization/navigation`, `/lookups` | `PUT /api/v1/clubs/:id` performs full replacement (requires `wardId`, `name`, `address`; omitted optional fields reset to `null`). In `/lookups`, use `instructors[].userId` as `class.instructorId`. Slices in `/lookups` are filtered by caller permissions. |
| **Staff** | `/masters`, `PUT /masters/:id/wards`, `/instructors` | Updating email or pausing staff updates/suspends the linked login account inside the transaction. |
| **Students, Parents & Consent** | `/students`, `/students/me`, `/students/:id/invite-code`, `/parents/link`, `/parents/me/children`, `/parents/links/:studentId`, `/consent`, `/consent/revoke`, `/consent/me` | Invite codes are single-use (`parents/link`). Proxy consent/revocation for minors (`studentId`) is allowed **only** for verified `PARENT` links. |
| **Classes, Enrollments & Schedules** | `/classes`, `/enrollments`, `POST /enrollments/batch-transfer`, `/schedules` | Enrollments enforce `FOR UPDATE` class capacity lock over date intervals and reject backdating into closed attendance sessions (`409`). |
| **Attendance & Workflow** | `/attendance`, `/attendance/:id`, `/students/:id/attendance`, `/attendance/summary`, `/attendance-workflow/dates|sessions|present|undo|close|correct|unlock-request|unlock-approve` | Roll call marks `PRESENT`/`LATE`/`ABSENT`/`EXCUSED` on active sessions; `CANCELLED` schedules cannot be unlocked; correcting after `close` requires `unlock-request` + `unlock-approve`. |
| **Leaves & Evaluations** | `/leaves` (`POST`, `PATCH`, `DELETE`, `approve`, `reject`, `cancel`), `/evaluations` | `Evaluations` omit `authorEmail` intentionally (use `evaluatorName`). `ASSIGNED` instructors can edit/delete only evaluations they authored. Numeric score/rating inputs reject booleans/empty strings. |
| **Belts, Promotions & Exams** | `/belt-ranks`, `/promotions` (`bulk-review`, `approve`, `reject`), `/belt-exams` (`approve`, `reject`, `candidates`, `candidates/review`, `send-fees`, `complete`, `lock-results`, `unlock-results`), `/exam-results` (`template`, `import`, `approve`, `reject`), `/belt-history` | `approve`/`reject` on belt exams is `ADMIN`-only. Exam fees are derived server-side from `exam.feeAmount`. `POST /exam-results/import` supports quoted/multiline CSV up to 500 rows and neutralizes spreadsheet formulas in notes. |
| **Tuition & Non-Payment Billing** | `/tuition`, `/tuition-relief` (`approve`, `reject`), `/invoices` (`POST`, `POST /batch`, `POST /other-fees`, `PATCH`, `DELETE`) | All tuition invoice amounts are derived server-side (only `ADMIN` may pass `adjustedBaseAmount` + `priceOverrideReason`). `PATCH /invoices/:id` blocks invoices with `PENDING`/`SUCCESS`/`DISPUTED` payments; send `reprice: false` to update only `dueDate`/`note` without recalculating amounts. |
| **Announcements & Notifications** | `/announcements` (`POST`, `PATCH`, `DELETE`, `POST /:id/actions/process`), `/notifications` (`GET`, `POST /read-one`, `POST /read-all`) | Drafts are visible only to author/`ADMIN` until published (`process` with `expectedVersion`). `/notifications` returns **only `INAPP`** notifications (email/SMS outbox rows never appear in the feed). |
| **Dashboard, Reports & Exports** | `/dashboard`, `/reports/overview`, `/overview`, `/student-report`, `/attendance-report`, `/tuition-report`, `/promotion-report`, `/report-charts/*`, `/exports/system` | `/dashboard` and `/overview` zero out report blocks the caller's role lacks `V` permission on; `INSTRUCTOR`/`ASSIGNED` never receives tuition/invoice metrics (`403`/`0`). `/exports/system` downloads formula-safe `.xlsx` filtered to caller permissions and scope. |
| **Settings & Audit** | `/settings`, `/audit`, `/audit/:id` | Settings are `PROVINCE`-admin only, accept `value: null`, limit JSON to 8 KB / depth <= 8, and reject secret-like keys/tokens. `/audit` excludes caller IP addresses and hides auth/security events from non-ADMIN staff. |

## 6. Optimistic Concurrency & Standard Error Codes

- **Optimistic Locking:** Approval/publish endpoints (`belt-exams`, `exam-results`, `promotions`, `leaves`, `tuition-relief`, `announcements`, `attendance` unlock) require `expectedVersion`. On `409 Conflict`, re-fetch the record, show the updated state to the user, and retry with the new `version`.
- **Error Status Catalog:**
  - `400` — DTO validation error, malformed CSV/JSON, invalid business input.
  - `401` — Missing/expired/invalid JWT.
  - `403` — Role or dynamic RBAC permission denied (do not retry weaker endpoints).
  - `404` — Resource does not exist **or** lies outside caller scope (anti-probing).
  - `409` — Version mismatch, state conflict (`CLOSED`/`PUBLISHED`/`PAID`/`DISPUTED`), capacity/overlap collision, duplicate unique value.
  - `423` — Account temporarily locked due to failed logins (read `retryAfterSeconds`).
  - `429` — Rate limit exceeded (global or `/auth` per-IP throttle).
  - `503` — Database or Redis unreachable (`/readyz` or fail-closed auth routes).

## 7. Payment Boundary

Payment execution, QR checkout generation, provider webhooks, and cash/refund reconciliation (`PAYMENTS_GATEWAY`, `/api/v1/payments*`) are handled separately by the payment backend service per `.agents/v20-alignment/02-PAYMENT-BOUNDARY-CONTRACT.md` and are **intentionally excluded** from `openapi.json` and Swagger UI. Wait for the payment service contract when integrating checkout/payment status screens.
