# TASK V20-07 — Tuition Rates, Tuition Reliefs & Non-Payment Invoice Management

## Prerequisites
- `TASK V20-04` completed (`classes`, `enrollments`, `students`).
- Confirmed `invoices` boundary (`D2`) and tuition-exemption rule (`D4`, `R4`) in `DECISIONS_LOG.md` — the batch-invoice flow cannot be implemented while `D4` is pending.

## Explicit Scope Guard
- **DO NOT** implement payment collection (`collect-cash`, `pay-online`), transfer reconciliation (`payment-confirmations`, `transfer_requests`, `verified_receipts`), VietQR/SePay adapters, or `payment_transactions` writes (except `WAIVED` 0-VND settlement if agreed with the payment teammate in `DECISIONS_LOG.md`).

## Target Endpoints & Specifications
1. **Tuition Rates (`UC-25.01`..`UC-25.11`, `API-093`..`API-097`):**
   - `GET /api/v1/tuition` (filters: classId, status, period month, search; role-scoped).
   - `POST /api/v1/tuition` (`ADMIN` only): normalizes `period` to month-start (`YYYY-MM-01`), validates `amount >= 0`, enforces max 1 `ACTIVE` rate per `(classId, period)`.
   - `GET /api/v1/tuition/:id`, `PATCH /api/v1/tuition/:id`, `DELETE /api/v1/tuition/:id`.
2. **Tuition Relief Proposals (`UC-30.01`..`UC-30.11`, `API-113`..`API-117`):**
   - `GET /api/v1/tuition-relief`, `GET /api/v1/tuition-relief/:id` (role-scoped).
   - `POST /api/v1/tuition-relief` (`ADMIN`, `MASTER`, `INSTRUCTOR` in scope):
     - Normalizes `period` to month-start; verifies student has a non-cancelled enrollment in `classId` for at least 1 day of `period`.
     - Validates `EXEMPTION -> percent = 100`, `REDUCTION -> 0 < percent < 100`.
     - Enforces at most 1 `PENDING` or `APPROVED` relief per `(studentId, classId, period)`.
   - `POST /api/v1/tuition-relief/:id/actions/approve` and `POST /api/v1/tuition-relief/:id/actions/reject`:
     - Enforces `expectedVersion` (`409` on stale version); reject requires `reason`.
     - Enforces authority rule (`03_vovinam_security_workflow_reports.sql`): reviewer cannot be the submitter (no self-approval) and must have higher scope authority than submitter (or `ADMIN` reviewing `ADMIN` within province).
3. **Non-Payment Invoice Issuance & Adjustments (`UC-26.01`..`UC-26.18`, `API-098`..`API-102`, `API-167`):**
   - `GET /api/v1/invoices`, `GET /api/v1/invoices/:id` (scoped by role/unit; `STUDENT` self only; exclude `INSTRUCTOR` if financial-exclusion rule stays, or follow `role_permissions` per `DECISIONS_LOG.md`).
   - `POST /api/v1/invoices` (`ADMIN`, `MASTER`): server-side pricing from active `tuition_rates` for `(classId, period)` or fallback `classes.defaultTuition`; applies approved `tuition_reliefs`; supports `adjustedBaseAmount` + `priceOverrideReason` (`ADMIN` only, both required together); rounds once to integer VND; never trusts client `amount` or `discountId`.
   - `POST /api/v1/invoices/batch` (`API-167`, `UC-26.13`): batch-creates invoices for `studentIds` in `(classId, period, dueDate)`, skipping already-invoiced students and applying the configurable belt-exemption rule (`R4` — read from `system_settings` / `belt_ranks`, NOT hardcoded `level >= 6`), auto-settling `0 VND` (`WAIVED`) if configured.
   - `PATCH /api/v1/invoices/:id` (`UC-26.09`, `UC-26.18`): re-price / update `dueDate` / `adjustedBaseAmount` ONLY when invoice is `UNPAID` and has no `PENDING` transfer request (`409` otherwise).
   - `DELETE /api/v1/invoices/:id` (`UC-26.10`): `ADMIN` only, ONLY when `UNPAID` and no payment/transfer exists (`409` otherwise).

## Acceptance Criteria
- Unit + E2E tests for tuition-rate unique-active constraint, relief no-self-approval + authority check + `expectedVersion`, server-derived batch pricing + `adjustedBaseAmount` + `priceOverrideReason` pairing, and locking `PATCH`/`DELETE` on `PAID` or pending-transfer invoices.
- `openapi.json` regenerated + `npm run contract:lint` 0 errors; all quality gates green.
