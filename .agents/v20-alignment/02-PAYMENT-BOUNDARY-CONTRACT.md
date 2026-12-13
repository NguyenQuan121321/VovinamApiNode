# Payment Exclusion & Shared Boundary Contract

The user has assigned **all payment collection, transfer reconciliation, and gateway webhook work** to another developer. AI agents working on this prompt suite MUST NOT implement or rewrite payment endpoints, while keeping the shared `invoices` boundary clean and compatible.

---

## 1. Explicitly OUT OF SCOPE (Do Not Implement / Do Not Modify Without Coordination)

In `E:\Vovinam` / `E:\Vovinam_TaiLieu`:
- Endpoints:
  - `GET/POST /online-payments`, `GET /online-payments/{id}`, `POST /online-payments/{id}/actions/process`
  - `GET/POST /online-payments/qr/{invoiceId}`, `POST /online-payments/webhook`, `GET /online-payments/sepay/status`
  - `GET /transactions`, `GET /transactions/{id}`
  - `GET /payment-confirmations`, `GET /payment-confirmations/{id}`, `POST /payment-confirmations/{id}/actions/approve`, `POST /payment-confirmations/{id}/actions/reject`
  - `POST /invoices/{id}/collect-cash`
  - `POST /invoices/{id}/pay-online`
- Tables:
  - `transfer_requests`
  - `verified_receipts`
  - `payment_transactions`
- Existing `VovinamApiNode` payment files (leave untouched unless schema alignment on `invoices` requires minimal field compatibility):
  - `src/billing/payments.service.ts`
  - `src/billing/payos.gateway.ts`
  - `src/billing/simulated.gateway.ts`
  - `src/billing/payment-gateway.port.ts`
  - `PaymentsController` in `src/billing/billing.controller.ts`

---

## 2. IN SCOPE (Core Non-Payment Billing & Shared Boundary)

We ARE responsible for:
1. **Tuition Rates (`tuition_rates`, `/tuition*`):** Per-class monthly tuition rates (plus class `default_tuition`).
2. **Tuition Reliefs (`tuition_reliefs`, `/tuition-relief*`):** Proposals for `REDUCTION` / `EXEMPTION` per `(student, class, period)` with hierarchical approval.
3. **Invoice Issuance & Adjustment (`/invoices`, `/invoices/{id}`, `/invoices/batch`):**
   - Creating single or batch tuition invoices, computing `base_amount`, `adjusted_base_amount` + `price_override_reason`, `relief_id` + `relief_percent`, final `amount`.
   - Supporting exam-fee invoices triggered by `POST /belt-exams/{id}/send-fees` (`exam_candidates.invoice_id`).
   - Blocking `PATCH`/`DELETE` on `invoices` when the invoice is already `PAID` or has a `PENDING` payment/transfer request.
   - Auto-settling `0 VND` invoices (`WAIVED`) if agreed in schema decisions.
4. **Tuition & Revenue Reporting (`/tuition-report`, `/report-charts/tuition-report`, `/reports/overview`):** Read-only aggregation over `invoices` (and `payment_transactions` if present in DB).

---

## 3. Coordination Checkpoints Before Schema Migration (`TASK V20-01`)

The `invoices` table differs structurally between current `VovinamApiNode` and `E:\Vovinam_TaiLieu`:
- **Current `VovinamApiNode`:** `invoices` has `type` (`TUITION | EXAM_FEE | UNIFORM | OTHER`), `periodMonth`, `periodYear`, `subtotal`, `discount`, `total`, `items[]` (`InvoiceItem`), `UQ(studentId, type, periodMonth, periodYear)`.
- **`E:\Vovinam_TaiLieu`:** `invoices` has `classId`, `period` (first day of month), `tuitionRateId`, `reliefId`, `baseAmount`, `reliefPercent`, `adjustedBaseAmount`, `priceOverrideReason`, `amount`, `UQ(studentId, classId, period)`, plus `exam_candidates.invoice_id` for exam fees.

**Rule for `TASK V20-01`:** Before altering `Invoice` or `PaymentTransaction` in `prisma/schema.prisma`, explicitly confirm with the user / payment teammate whether:
- Option A: Keep `Invoice` supporting both `TUITION` (per `student + class + period`) and `EXAM_FEE` (`exam_candidates.invoice_id`), preserving `PaymentTransaction` compatibility for the payment teammate; OR
- Option B: Adopt the exact `E:\Vovinam_TaiLieu` `invoices` columns and let the payment teammate build `transfer_requests` / `verified_receipts` / `payment_transactions` on top.
