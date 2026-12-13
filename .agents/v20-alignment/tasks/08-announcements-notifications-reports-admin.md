# TASK V20-08 — Announcements Fan-Out, Notifications, Dashboard, Reports, Exports, Settings & Audit

## Prerequisites
- `TASK V20-01`..`TASK V20-07` completed.

## Target Endpoints & Specifications
1. **Announcements Draft-to-Publish & Notification Fan-Out (`UC-31.01`..`UC-31.11`, `API-118`..`API-123`):**
   - Update `announcements` lifecycle: `POST /api/v1/announcements` creates a `DRAFT` (or check if immediate publish option needed); `GET /announcements/:id`, `PATCH /announcements/:id`, `DELETE /announcements/:id` only allowed on `DRAFT` (by author or `ADMIN`).
   - Add `POST /api/v1/announcements/:id/actions/process` (`API-123`, `UC-31.11`): validates `expectedVersion`, transitions `DRAFT -> PUBLISHED`, and **in the same transaction** creates a `notifications` row (`announcementId`, `eventCode: 'ANNOUNCEMENT'`) and fans out `notification_recipients` rows for all active users in `provinceId` (`ALL`) or enrolled active students + assigned instructor (`CLASS`).
2. **In-App Notifications (`UC-04.07`..`UC-04.09`, `API-149`..`API-151`):**
   - Align/add `GET /api/v1/notifications` (or keep `/notifications/me` alias), `POST /api/v1/notifications/read-one`, and **`POST /api/v1/notifications/read-all`** (`markAllNotificationsAsRead`).
   - Include `workflowModule` and `workflowRecordId` so frontend bell items deep-link to the target record.
3. **Dashboard & Overview (`UC-04.01`, `UC-39.03`, `API-148` + v20):**
   - `GET /api/v1/dashboard` (`API-148`): role- and scope-filtered KPIs (students, upcoming schedules, attendance stats, unpaid invoices/receivables).
   - `GET /api/v1/reports/overview` (canonical; optionally alias `GET /api/v1/overview` per `R7`): cross-module KPIs + charts filtered by unit/month in caller's scope.
4. **Domain Reports & Report Charts (`UC-32`..`UC-35`, `UC-39.02`, `API-124`..`API-127`, `API-153`..`API-156`):**
   - `GET /api/v1/student-report` & `GET /api/v1/report-charts/student-report`
   - `GET /api/v1/attendance-report` & `GET /api/v1/report-charts/attendance-report`
   - `GET /api/v1/tuition-report` & `GET /api/v1/report-charts/tuition-report` (outstanding by period, cashflow by payment date, excluding `WAIVED` from cash collected)
   - `GET /api/v1/promotion-report` & `GET /api/v1/report-charts/promotion-report`
   - Enforce scope filter **before** `SUM`/`COUNT DISTINCT` (exclude cancelled enrollments); allow all 4 roles within their own scope (`SELF` for `STUDENT`).
5. **System Excel Export (`UC-39.01`, `API-152`):**
   - `GET /api/v1/exports/system`: generates a multi-sheet `.xlsx` workbook (using a clean MIT/Apache-2.0 library such as `exceljs`, pass `scripts/license-check.js` and `npm audit`) scoped strictly to caller's permissions and stripping all credentials/secrets/tokens.
6. **System Settings (`UC-36.01`..`UC-36.08`, `API-128`..`API-132`):**
   - `GET /api/v1/settings`, `POST /api/v1/settings`, `GET /api/v1/settings/:id`, `PATCH /api/v1/settings/:id`, `DELETE /api/v1/settings/:id` (`ADMIN` only, scoped per `provinceId`, blocking secret values).
7. **System Audit Log (`UC-37.01`..`UC-37.05`, `API-133`..`API-134`):**
   - `GET /api/v1/audit` & `GET /api/v1/audit/:id` (accessible to `ADMIN`, `MASTER`, `INSTRUCTOR` strictly scoped to their `province`/`wards`/`assigned classes` — never leak cross-unit security/auth rows).
   - Record structured `beforeData`, `afterData` (allowlisted fields only, no PII/secrets), `scopeSnapshot`, `reason`, `requestId` on domain mutations.

## Acceptance Criteria
- Unit + E2E tests covering announcement draft->publish fan-out, `read-all`, dashboard/report scoping (including `STUDENT` `SELF` isolation and `WAIVED` exclusion in cashflow), `.xlsx` export content + zero secret leakage, settings CRUD, and scoped audit log reads.
- Full final verification pass: `format:check`, `lint`, `typecheck`, `build`, `npm test -- --coverage`, `npm run test:e2e`, `npm run openapi:generate`, `npm run contract:lint` (0 errors), `node scripts/license-check.js`, `npm audit --audit-level=high`.
