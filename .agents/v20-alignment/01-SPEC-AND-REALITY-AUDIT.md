# Spec Comparison & Reality Audit (`E:\Vovinam_TaiLieu_SoDo` vs `E:\Vovinam_TaiLieu` vs `E:\Vovinam` vs `VovinamApiNode`)

Purpose: Give AI agents an exact, verified map of what changed in BA's v20 packages, what is missing or unrealistic in those AI-generated docs, and how it differs from the existing `VovinamApiNode` codebase.

> [!IMPORTANT]
> **Auth decision (owner, 2026-12-08): drop TOTP MFA — use Redis + SVG CAPTCHA + `HTTP 423` lockout** exactly as `UC-01.01` v20 describes. The current BA drop `E:\Vovinam_TaiLieu_SoDo` is now internally consistent with this (see §1 and `R1`). Record in `DECISIONS_LOG.md`.

---

## 1. Source Inventory

- **`E:\Vovinam_TaiLieu_SoDo` (CURRENT BA drop — v20 revised, 2026-12-07):** use THIS folder as the single source of truth.
  - `Dac_ta_Use_Case.docx` — **360 Use Cases** (adds `UC-26.19` → `POST /invoices/other-fees` `API-190`; text otherwise identical to `E:\Vovinam_TaiLieu\Dac_ta_Use_Case_v20.docx`).
  - `Danh_muc_REST_API.html` — **190 HTTP operations** (`API-001`..`API-190`). Now covers the 18 new v20 UCs: `GET /auth/captcha`, `POST /attendance-workflow/sessions/{id}/unlock-request|unlock-approve` (`API-173/174`, "lưu vết xử lý" on approve), `GET/POST /belt-exams/{id}/candidates` + `candidates/review`, `send-fees`, `complete`, `lock-results`, `unlock-results`, `GET /exam-results/template` + `POST /exam-results/import`, `POST /clubs/{id}/instructors` + `DELETE /clubs/{id}/instructors/{instructorId}`, `POST /clubs/{id}/sync-schedules`, `POST /enrollments/batch-transfer`, `POST /promotions/bulk-review`, `POST /notifications/read-all|read-one`, `GET /reports/overview` (`API-189`) + documented alias `GET /overview` (`API-188`), `POST /invoices/other-fees` (`API-190`). **Still missing: `/venues`, `/provinces`** — and still **no `.sql` scripts** in the drop.
  - `Vovinam_Class_Diagram_PostgreSQL.drawio` — **MFA fully removed** (`mfa_enabled`, `totp_secret_ciphertext`, `totp_last_step`, `mfa_recovery_codes` = 0 occurrences). Residual defects kept: `masters` still carries `scope_level`/`ward_id`/`club_id` (R5), `clubs` still carries `weekly_schedule`/`schedule_slots` (R3), `findAccountsByIdentifier` still present (R8).
  - `Sequence/` — **360 `.drawio` sequence diagrams** matching the 360 UCs; `UC-01.01.drawio` uses Redis CAPTCHA, and **zero MFA/TOTP references** across all sequences.
- **`E:\Vovinam_TaiLieu` (Previous BA drop — v20, superseded):**
  - `Dac_ta_Use_Case_v20.docx` — **359 Use Cases** (`UC-01.01`..`UC-39.03`; removed `UC-01.02`, added 18 UCs).
  - `Vovinam_Class_Diagram_PostgreSQL.drawio` — the version that STILL kept `mfa_enabled` / `totp_*` / `mfa_recovery_codes` (superseded by the SoDo drop).
  - `Sequence/` — 359 `.drawio` sequence diagrams matching v20 UCs.
  - **Missing from `E:\Vovinam_TaiLieu`:** No updated `.sql` scripts and no updated `Danh_muc_REST_API.html`.
- **`E:\Vovinam` (Prior BA drop):**
  - `01_vovinam_schema_tables_indexes.sql`, `02_vovinam_core_logic_views_seed.sql`, `03_vovinam_security_workflow_reports.sql`, `Vovinam_PostgreSQL_Day_Du.sql` (**41 tables** + triggers/views/functions).
  - `Danh_muc_REST_API.html` (**168 HTTP operations** `API-001`..`API-168`).
  - `Dac_ta_Use_Case.docx` (342 UCs).
- **`E:\VovinamApiNode` (Current Codebase):**
  - Built against `docs/PLAN.md` (v3): **28 Prisma models**, **88 OpenAPI paths / 111 operations**, single-club, 4 static roles (`ADMIN`, `INSTRUCTOR`, `STUDENT`, `PARENT`), no `provinces`/`wards`/`clubs`/`venues`, no `MASTER` role, `bcrypt` + `SharedStore` (no Redis), TOTP MFA enforced for `ADMIN`, Parent invite-code linking + `ConsentLog` for minors.

---

## 2. Improvements in the v20 BA drop (SoDo / TaiLieu) Over Old `E:\Vovinam`

1. **Cleaner Master Hierarchy:** Simplifies `MASTER` to **Võ sư (Phường/Xã)** (`WARD` scope) and renames `ADMIN` to **Quản trị viên (Võ sư Tỉnh)** (`PROVINCE` scope). Adds `master_wards` (one master can manage multiple wards, or 0 wards with empty data isolation when newly created).
2. **Multi-Club Instructor Assignment:** Adds `club_instructors` (`UC-08.11`, `UC-08.12`) so one instructor can be assigned to multiple clubs with schedule-conflict validation.
3. **Practical Minor Handling & Multi-Account Phone Login:** Instead of forcing parents to register separate `PARENT` accounts and enter invite codes, `UC-11.07` simply makes `parentName` & `parentPhone` required on `students` when `< 18`. `UC-01.01` allows email or Vietnamese phone login (`+84`/`84` -> `0`) and returns `requiresAccountSelection: true` when multiple active accounts share the same phone number.
4. **Realistic Belt Exam Lifecycle (`UC-22.12`..`UC-22.18`, `UC-23.14`..`UC-23.15`):** Adds `exam_candidates` (with cross-ward guest candidate approval `PENDING`/`APPROVED`/`REJECTED`), batch exam fee invoice generation (`send-fees`), exam completion gate (`complete`), result locking/unlocking with reason (`lock-results`, `unlock-results`), and CSV template download + bulk import for exam scores.
5. **Attendance Unlock Workflow (`UC-17.18`..`UC-17.19`):** Adds `attendance_unlock_requests` to request and approve reopening a `CLOSED` attendance session.
6. **Unified Overview Report (`UC-39.03`):** Adds cross-module KPI overview (`GET /reports/overview`).

---

## 3. Unrealistic Items, Contradictions & Missing Specs in the BA drop (verified still true in `E:\Vovinam_TaiLieu_SoDo` unless marked fixed)

AI agents MUST NOT blindly implement the flaws below. Each item requires either confirmation in `DECISIONS_LOG.md` or applying the documented engineering fix:

| # | Defect / Contradiction Found in `E:\Vovinam_TaiLieu` | Evidence | Recommended Resolution |
|---|---|---|---|
| **R1** | ~~**MFA vs Redis CAPTCHA contradiction**~~ — **RESOLVED (owner decision, 2026-12-08).** The docx had already switched `UC-01.01` to **Redis** + 5-char SVG CAPTCHA (`GET /auth/captcha`, TTL 5 phút) + lockout 10 phút sau 5 lần sai → `HTTP 423`; the old `.drawio` still kept `mfa_enabled`/`totp_*`/`mfa_recovery_codes`. The **SoDo drop removed all MFA artifacts** from the class diagram and all 360 sequences, and `Danh_muc_REST_API.html` now ships `GET /auth/captcha` + `HTTP 423` with zero MFA/TOTP references. `VovinamApiNode` still has TOTP MFA + `SharedStore` (in-memory) — the code must now migrate to Option B. | `UC-01.01` (docx + `Sequence/01_login/UC-01.01.drawio`), SoDo `ClassDiagram`, `Danh_muc_REST_API.html` `auth/captcha` | **DECIDED: drop TOTP MFA; implement Redis-backed fail counter (`auth:fail:<identifier>`), one-shot SVG CAPTCHA (`auth:captcha:<token>`) required from the 3rd failure, 10-min lock returning `HTTP 423` with countdown. Remove `totp_credentials`/recovery-code models and the ADMIN MFA gate; keep JWT `kid` rotation, `pwd_version`, refresh rotation, anti-enumeration timing, AES-256-GCM sealing infra. Requires adding Redis infra (`ioredis`). Do NOT implement the 423 counter with `SharedStore`. |
| **R2** | **Missing `/venues` and `/provinces` APIs despite NOT NULL FKs:** `classes.default_venue_id` and `training_schedules.venue_id` are required FKs to `venues`, and `wards.province_id` / `students.province_id` reference `provinces`. Neither `E:\Vovinam`, `E:\Vovinam_TaiLieu` **nor the new SoDo `Danh_muc_REST_API.html` (190 ops)** defines CRUD endpoints for `/venues` or `/provinces`. | `01_vovinam_schema_tables_indexes.sql`, SoDo `Danh_muc_REST_API.html` (0 hits for `/venues`, `/provinces`) | Add `/venues` CRUD (`GET/POST/PATCH/DELETE`) and `GET /provinces` (plus seed default province) so classes and schedules can actually be created via API (implemented in task `V20-03`). |
| **R3** | **Club-level "3 sessions/week" sync (`UC-08.13`) is unrealistic:** `clubs.schedule_slots` / `weekly_schedule` puts one weekly timetable on the **Club**, hardcoding "3 buổi/tuần" in the UC title. Real clubs have multiple classes (kids 2-4-6, adults 3-5-7, different hours). | `UC-08.13`, `ClassDiagram` `cls-clubs` (`schedule_slots`, `weekly_schedule`) | Model `schedule_slots` per **Class** (or fallback to Club default if empty) and do not hardcode "3 sessions/week" — iterate configured slots (`1..16` weeks as in `UC-16.13`). |
| **R4** | **Hardcoded tuition exemption `level >= 6` (`UC-26.13`):** Auto-skipping tuition invoices when `belt_rank.level >= 6` ("Hoàng đai/Hồng đai") breaks if belt rank levels are numbered differently or club policy changes. | `UC-26.13` basic flow step 2 | Store `tuition_exempt_min_level` (or per-rank `tuition_exempt: boolean`) in `system_settings` / `belt_ranks` rather than hardcoding magic number `6`. |
| **R5** | **Redundant scope columns on `masters` vs `master_wards`:** `ClassDiagram` v20 adds `master_wards(master_id, ward_id)` while leaving `scope_level`, `ward_id`, `club_id` on `masters`. | `ClassDiagram` `cls-masters`, `cls-master_wards` | Treat `master_wards` as authoritative for `MASTER` ward assignments (`ward_id` nullable / unused on `masters` or synced for single-ward compatibility), and `user_accounts.scope_level` for auth scoping. |
| **R6** | **`CLOSED -> OPEN` unlock (`UC-17.18/19`) weakens audit integrity:** Old SQL locked `CLOSED` attendance sessions forever and required `POST /correct` (logging `attendance_changes`). Reopening a session to `OPEN` allows silent edits unless tracked. | `UC-17.18`, `UC-17.19`, `03_vovinam_security_workflow_reports.sql` (`roster_guard`) | Record an `attendance_changes` entry (or `UNLOCK` audit entry with approver + reason) on unlock AND log any subsequent status edits after an unlock. |
| **R7** | **Duplicate / inconsistent endpoint paths in v20 (partially mitigated in SoDo REST catalog):** `UC-39.03` prose still says `GET /reports/overview, GET /overview`; `UC-27.15` still says `GET ..., POST /online-payments/qr/{invoiceId}`; `UC-09.12`/`UC-12.07`/`UC-26.13` still contain draft wording `"bản vá v18"` (1) / `"quy tắc v18"` (2). The SoDo REST catalog keeps **both** `GET /overview` (`API-188`) and `GET /reports/overview` (`API-189`, "đường dẫn báo cáo") as documented aliases, and still lists both QR verbs. | `UC-39.03`, `UC-27.15`, `UC-09.12`, SoDo `Danh_muc_REST_API.html` (`API-188`/`API-189`) | Implement canonical `GET /reports/overview` and register `GET /overview` only as an explicit alias with shared handler (task `V20-08`). Use `POST` for state-creating QR endpoints (payment teammate's scope). Clean `"v18"` wording when implementing related UCs. |
| **R8** | **CPU DoS risk in multi-account phone login (`UC-01.01`) — still unfixed in the SoDo drop:** Checking `bcrypt.compare` against *every* active account sharing a phone number allows CPU exhaustion if 50 accounts share one phone. The SoDo docx adds no per-phone account cap ("tối đa" appears only for pagination/`sĩ số tối đa`), and `findAccountsByIdentifier` remains in the new class diagram. The Redis fail counter + 5-attempt lockout mitigates but does not remove the per-attempt bcrypt fan-out. | `UC-01.01` A1, SoDo `ClassDiagram` `findAccountsByIdentifier` | Cap max active accounts per phone number (e.g., max 5–10) and protect `/auth/login` with per-IP + per-identifier rate limiting (`AuthIpThrottleGuard`). |
| **R9** | **No SQL or REST contract shipped for 18 new v20 UCs — mostly closed by the SoDo drop:** `Danh_muc_REST_API.html` (`API-001`..`API-190`) now defines the endpoints, payloads and status codes for the 18 new UCs (verified: `unlock-approve` `API-174` → `200, 401, 403, 404, 409, 422`; exam-candidate/import/instructor/sync endpoints all present). Still missing: `/venues`, `/provinces` (`R2`) and no `.sql` scripts in any drop. | SoDo `Danh_muc_REST_API.html` | Define clean DTOs in NestJS following existing `VovinamApiNode` conventions (`/api/v1`, `{code, message, data}`, `ParseUuidPipe`, camelCase JSON) and publish via `openapi.json` for FE sign-off. |

---

## 4. Re-verification of the SoDo drop (2026-12-08)

Verified against `E:\Vovinam_TaiLieu_SoDo` (docx diff vs old drop = only `UC-26.19` added; drawio/sequence/REST keyword scans):

| Defect | Status in `E:\Vovinam_TaiLieu_SoDo` | Where it is handled for implementation |
|---|---|---|
| R1 MFA vs Redis CAPTCHA | ✅ **Fixed** — MFA artifacts = 0 in class diagram + 360 sequences + REST catalog; Redis CAPTCHA + `HTTP 423` consistent everywhere | Task `V20-01`/`V20-02` (owner decision recorded in `DECISIONS_LOG.md`) |
| R2 `/venues`, `/provinces` | ❌ Still missing (0 hits in 190-op REST catalog) | Task `V20-03` (gap fix already planned) |
| R3 club-level "3 buổi/tuần" | ❌ Unchanged — `UC-08.13` title/flow still club-level; `clubs.weekly_schedule`/`schedule_slots` kept | Task `V20-01` (schedule slots on `Class`, club fallback) + `V20-04` |
| R4 hardcoded `level >= 6` | ❌ Unchanged — `UC-26.13` step 2 still `"level >= 6, quy tắc v18"` (note: new `UC-26.19` correctly still charges other fees to Hoàng/Hồng đai) | Task `V20-01` decision gate item 4 (`tuition_exempt_min_level`) |
| R5 `masters` scope columns | ❌ Unchanged — `scope_level`/`ward_id {0..1}`/`club_id {0..1}` still on `masters` beside `master_wards` | Task `V20-01` (`MasterWard` authoritative) |
| R6 unlock audit | 🟡 Partial — workflow + reason + approver + `attendance_unlock_requests` shipped; `API-174` says "lưu vết xử lý" but no explicit `attendance_changes`/`UNLOCK` entry requirement | Task `V20-05` (append-only `AttendanceChange` + unlock audit) |
| R7 duplicate routes / v18 wording | 🟡 Partial — `GET /overview` kept as documented alias (`API-188`/`API-189`); QR GET+POST both remain; "v18" wording persists | Task `V20-08` (alias w/ shared handler); QR = payment teammate |
| R8 phone-account DoS cap | ❌ Still unfixed — no cap per phone; `findAccountsByIdentifier` kept | Task `V20-02` ("Enforce R8") |
| R9 REST contract for 18 UCs | ✅ **Mostly fixed** — `API-001`..`API-190` shipped with payloads/status codes; `.sql` still absent | Tasks `V20-01` (schema) .. `V20-08` (OpenAPI) |
