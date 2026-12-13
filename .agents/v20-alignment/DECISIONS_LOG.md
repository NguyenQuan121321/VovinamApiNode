# V20 Alignment — Decisions Log

Confirmed owner decisions that AI agents MUST follow. Tasks must check this file before asking the user anything listed in a decision gate.

---

## D1 — Auth model / R1: Redis CAPTCHA replaces TOTP MFA ✅ DECIDED (owner, 2026-12-08)

- **Decision:** Drop TOTP MFA entirely; implement **Redis + SVG CAPTCHA + HTTP 423 lockout** exactly as `UC-01.01` v20 (Option B from the old decision gate).
- **Rationale:** The current BA drop `E:\Vovinam_TaiLieu_SoDo` is now internally consistent on this: `Dac_ta_Use_Case.docx` `UC-01.01` (Redis fail counter, 5-char SVG CAPTCHA TTL 5 phút from the 3rd failure, 10-min lock → `HTTP 423`), the class diagram has **zero** MFA artifacts (`mfa_enabled`, `totp_*`, `mfa_recovery_codes` removed), all 360 sequences reference no MFA/TOTP, and `Danh_muc_REST_API.html` ships `GET /auth/captcha` + `HTTP 423`.
- **Implementation requirements:**
  - Add `ioredis` + Redis provider; keys `auth:fail:<identifier>` and `auth:captcha:<token>` (TTL 5 phút).
  - Remove the Prisma models `TotpCredential` and `RecoveryCode` plus MFA endpoints/guards/DTOs/tests (versioned migration; never edit applied migrations).
  - Preserve: JWT `kid` rotation, `pwd_version` revocation, refresh rotation + reuse detection, anti-enumeration timing, `AuthIpThrottleGuard`, AES-256-GCM sealing infra.
  - Do NOT implement the 423 counter with in-memory `SharedStore`.
- **Scope:** Tasks `V20-01` (schema/migration + Redis provider) and `V20-02` (login flow + captcha endpoint).

## D2 — Invoice schema at the payment boundary ✅ DECIDED (owner, 2026-12-08): Option A — superset

- **Decision:** `invoices` keeps **every** v3 column (`type`, `subtotal`/`discount`/`total`, `periodMonth`/`periodYear`, `items[]`, `refExamRegistrationId`) and gains the v20 columns as **nullable additions**: `classId`, `period`, `tuitionRateId`, `reliefId`, `reliefPercent`, `baseAmount`, `adjustedBaseAmount`, `priceOverrideReason`, plus `InvoiceStatus.WAIVED` and `exam_candidates.invoice_id`.
- **Boundary:** `payment_transactions` is **untouched** — it belongs to the payment teammate (`02-PAYMENT-BOUNDARY-CONTRACT.md`). Existing billing and payment code keeps working unchanged.
- **Why not the literal BA table:** the BA makes `class_id` and `period` mandatory and replaces `total` with a generated `amount`, which would break the running payment code (`invoice.total` is read in 13 places), the DTOs and `openapi.json`, and would force exam-fee invoices to carry a dummy class/period.
- **Deferred to V20-07:** the BA uniqueness `(student, class, period)`. It cannot coexist with the v3 TUITION key `UQ(studentId, type, periodMonth, periodYear)` for students in several classes; V20-07 switches issuance to the v20 shape and replaces the key.

## D3 — Minor / parent flow ✅ DECIDED (owner, 2026-12-08): keep both

- **Decision:** Add the v20 `parentName` / `parentPhone` to students **and keep** `ParentStudentLink`, `ConsentLog` and the `PARENT` role. Nothing that works today is removed.
- **Consequence:** retiring the parent portal stays a separate, later decision. `PARENT` is seeded as a system role.
- **Note (not assessed):** `ConsentLog` is the only in-system consent record for minors' data. Any legal effect of keeping or later removing it must be verified by a named human/legal reviewer (global contract §11); no compliance claim is made here.

## D4 — Tuition exemption rule / R4 ✅ DECIDED (owner, 2026-12-08): per-province setting threshold

- **Decision:** `system_settings` row `name = 'tuition_exempt_min_level'` (one per province, JSON number). Ranks with `orderIndex >= value` get no batch tuition invoice; **missing or `null` means nobody is exempt**.
- **Why:** replaces the hardcoded `level >= 6` of `UC-26.13`; editable per province without touching the rank catalog.
- **Implementation note:** this repo's ladder is keyed by `belt_ranks.orderIndex` and is numbered differently from the BA's `level`, so the BA's literal `6` is deliberately **not** seeded. The owner sets the value (V20-07 reads it).

---

## Engineering decisions recorded by V20-01 (applied fixes, not owner decisions)

| # | Decision | Reason |
|---|---|---|
| E1 | **Additive transition.** New v20 tables are created in full; existing tables only gain nullable or default-backed columns. No existing column is renamed, retyped or dropped (MFA tables excepted). | "Schema & migrations only": the 19 controllers, DTOs and `openapi.json` keep working until each owning v20 task. |
| E2 | **Legacy attendance tables renamed, not reshaped.** v3 `attendance_sessions`/`attendance_records` become `legacy_attendance_*` (models `LegacyAttendanceSession`/`LegacyAttendanceRecord`); the v20 schedule-keyed `training_schedules` / `attendance_sessions` / `attendance_entries` / `attendance_changes` / `attendance_unlock_requests` take the canonical names. | The two shapes cannot share a table without breaking the running attendance module. V20-05 migrates data and drops the legacy tables. |
| E3 | **R3:** `scheduleSlots` (JSON) lives on `classes`, with `clubs.scheduleSlots` as an optional fallback; nothing is hardcoded to "3 sessions/week". | Audit R3. |
| E4 | **R5:** `masters` carries no scope columns; `master_wards` is the only ward assignment (`wardId` unique). | Audit R5. |
| E5 | **R6 trail:** `attendance_sessions.unlockedAt/unlockedBy` + `attendance_unlock_requests` (reason, approver) + append-only `attendance_changes`. | Audit R6. |
| E6 | **R2:** `venues` table added; `classes.defaultVenueId` and `training_schedules.venueId` reference it. | Audit R2. |
| E7 | `people.cccd` is stored **AES-256-GCM sealed** (`cccd_encrypted`, `SealService`). | Zero of the 360 BA use cases / 190 REST operations read or search it; a plaintext national-ID column would only add exposure (contract §7). `SealService` moved to `src/auth/domain/` and is preserved per D1. |
| E8 | Enrollment overlap is a `btree_gist` exclusion constraint on the **existing** columns: `(student_id, class_id)` with `daterange(enrolled_at::date, left_at::date) WHERE cancelled_at IS NULL`. Training schedules get class / instructor / venue overlap exclusions. | DB-level enforcement (contract §1, §6) without duplicate date columns. `enrolledAt`/`leftAt` ≙ BA `joinedOn`/`leftOn`. |
| E9 | `exam_results.totalScore` is a plain column computed by the service. | A GENERATED column is invisible to Prisma and would report drift forever. |
| E10 | `exam_candidates` is a new table beside `exam_registrations`; `exam_candidates.invoiceId` is nullable. | D2=A; V20-06 cuts registrations over to candidates + results. |
| E11 | The migration backfills identity and roles for existing data (idempotent, insert-then-link): 5 system roles + `users.role_id`; one `people` row per account; students with an account share it; minors get their own row from the profile; soft-deleted profiles are left alone. | V20-02/V20-04 need identity rows for existing accounts. No data leaves the database. |
| E12 | `InvoiceType` gains `INSURANCE` and `CLUB_FUND` (BA API-190 other-fees list). | Needed by V20-07. |
| E13 | Integer primary keys stay on `belt_ranks` (BA uses uuid); `pwdVersion` ≙ BA `authVersion`, `orderIndex` ≙ BA `level`, `isActive` ≙ BA `status`. | Changing the PK type would ripple through every DTO and the published contract. |
| E14 | **Redis boot is fail-fast.** The API refuses to start while Redis cannot answer a PING: `RedisService.onModuleInit` runs `connect()` + `ping()` and otherwise stops the client and throws `Redis is unreachable at startup: <cause>`. | The Redis-backed auth surface has no in-memory fallback (D1), so a node that cannot reach Redis must not join. Consequences, all observed on the built app: `listen()` and the e2e `app.init()` need a live Redis (CI `integration` gets a Redis service); `openapi:generate` does not, because `NestFactory.create()` never runs the init hooks. |
| E15 | **`REDIS_URL` must start with `redis://` or `rediss://`, and its validation message never echoes the value.** Every Redis log line goes through `redactUrl()`, which removes the userinfo up to the last `@`. | Joi's `uri()` accepts `localhost:6379` (scheme "localhost"), which would surface later as a connection error instead of a named failure; Joi's default `pattern` message echoes the value, which may hold credentials. |
| E16 | **The provider is lifecycle only.** `RedisModule` exports the thin client as `REDIS_CLIENT` and the key builders `REDIS_KEYS.authFail` / `authCaptcha`; no counter, TTL or script lives in V20-01. `lazyConnect` is on, `quit()` runs on module destroy, and a refused QUIT never fails a shutdown. | V20-02 owns the counter semantics. The 75 % Jest floor is enforced on `./src/redis/`. |
| E17 | **The OpenAPI contract loses exactly the MFA surface.** Login data is the single object `{ tokens, user }`; `PublicUserResponse` no longer has `mfaEnabled`. | 89 → 82 paths, 112 → 105 operations, and all 63 API-visible enums are unchanged: the new Prisma enum values did not leak, because the contract is hand-authored. Two e2e assertions changed with that, for a stated reason: `auth-lifecycle` asserted `mfaRequired` / `mfaEnabled` to be `false` and now asserts the properties are absent, and the uniform 403 body (`message === 'Forbidden'`) that only the deleted MFA spec checked moved to `students-roles.e2e-spec.ts`. |
| E18 | **The billing e2e fixture derives its period from the stored `enrolledAt`** (UTC month, read from the row). | The service only bills enrollments with `enrolledAt < monthEnd`; the hardcoded October 2026 stopped matching from November 2026 and took three dependent tests down with it. No assertion changed. |
| E19 | **Dependencies:** `npm audit fix` without `--force`, plus one override (`@usebruno/requests` → `ws ^8.23.0`). | 55 findings (2 critical, 11 high, 42 moderate) → 28 (0 critical, 0 high). The remaining moderates need major changes (jest, bruno's cheerio chain, `@nestjs/cli` 12) or have no fix (`license-checker`) and were left alone. |
| E20 | **CI `migration-dry-run`** asserts the 51-table list taken from a real `migrate deploy` and, additionally, that the public schema holds exactly 51 tables. | The second assertion catches a replay that leaves the removed MFA tables behind. |

## Open items for the owner / payment teammate (no decision needed to finish V20-01)

- **Default province** is seeded as code `HCM` / "Thành phố Hồ Chí Minh" (`prisma/seed.ts`) — an assumption, trivially changed.
- **PARENT permissions** in the seeded matrix mirror STUDENT; the BA matrix (233 rows, from `E:\Vovinam\02_vovinam_core_logic_views_seed.sql`) has no PARENT role.
- **Payment modules** (`online-payments`, `transactions`, `payment-confirmations`) are not seeded; the payment teammate adds them. `venues` was added to the module list.
- **Bank columns** on `clubs` / `masters` (BA) are not created — payment collection data belongs to the payment teammate.
- `people.fullName` for accounts **without** a student profile starts as the email local part (a placeholder) until set through the V20-02 profile flow.
- **Interim posture:** the ADMIN second factor is gone until V20-02 ships the Redis CAPTCHA + lockout. The DB-backed password lockout and `AuthIpThrottleGuard` remain in force.
- `APP_ENCRYPTION_KEY` is still required in production; `SealService` (E7) is its consumer.
- **Redis eviction policy in production is not decided.** The compose files start a plain `redis:8-alpine`. `auth:*` counters must not be evicted early (a forgotten lockout weakens brute-force protection), so `noeviction` is the safe default until V20-02 picks the policy. A managed Redis (Render Key Value) has its own setting.
- **Redis is not persisted in compose.** The counter and CAPTCHA are short-lived TTL keys; losing them on a restart only resets counters.
- **28 moderate audit findings remain** (E19). None fails CI; removing them means a major change of jest, the bruno CLI or `@nestjs/cli`.
- **`npm audit fix` moved `@usebruno/cli` 4.2.0 → 4.4.0** (inside its declared range) and the transitive majors its parents allow (`@azure/msal-node` 6 → 7, `open` 10 → 11). The Bruno collections were not re-run with the new CLI.
- **`test/e2e/billing.e2e-spec.ts` still hardcodes the revenue-report range `2026-01-01..2026-12-31`.** It passes today and is the same clock bug as E18; it will start failing on 2027-01-01. Left unchanged because it is outside the fix the handoff named.
- **`bruno/11_payments`** keeps an inert `__totp` helper in five signing scripts. Payment folder: left for the payment teammate.
- **Historical documents were not rewritten.** `docs/SECURITY.md`, `DATABASE_BASELINE.md`, `API_BASELINE.md`, `DEPLOY_RENDER.md`, `LIVE_RENDER_UAT.md`, `BRUNO_UAT.md`, `OPERATIONS.md` and `README.md` carry a dated 2026-12-13 note; instructions that would now be wrong were corrected in place. Past QA reports are untouched.

## Preconditions for later tasks

- **V20-02:** accounts created by the v3 register/admin flows between V20-01 and V20-02 have `person_id`/`role_id` NULL — re-run the idempotent backfill from `20261209000000_v20_schema_baseline` before making them NOT NULL. `users.provinceId` and `scopeLevel` are **not** backfilled (no province anchor in the migration): assign them from the default province before enforcing scope. `GET /auth/captcha` + the `423` counter are not built yet. Inject `@Inject(REDIS_CLIENT)` (an `ioredis` `Redis`) and build keys with `REDIS_KEYS`; decide there what a login does when a Redis command fails at runtime (the client keeps ioredis's default `maxRetriesPerRequest`).
- **V20-04:** student v20 columns (`parentName`/`parentPhone`, `studentCode`, `provinceId`, `clubId`) are not added yet.
- **V20-05:** `student_evaluations` still has the v3 shape (nullable `classId`, Int `rating`); legacy attendance tables must be migrated then dropped.
- **V20-07:** tuition exemption reads `system_settings.tuition_exempt_min_level` (null = nobody exempt).
