# TASK V20-01 — Architecture Decisions, Target Schema & Migration Baseline

## Objective
Lock the open architectural conflicts in `E:\Vovinam_TaiLieu`, extend/reconcile `prisma/schema.prisma` to support the v20 multi-unit Vovinam domain, create a clean versioned migration verified against an empty PostgreSQL database, and update `prisma/seed.ts`.

## Mandatory Pre-Code Decision Gate (Ask User Before Writing Code)
Before writing schema or code, confirm these decisions against `.agents/v20-alignment/DECISIONS_LOG.md`:
1. **Auth Model (`R1`) — ✅ DECIDED (owner, 2026-12-08): Option B.** Drop TOTP MFA entirely (Prisma models `TotpCredential`, `RecoveryCode`; ADMIN MFA gate — remove models, endpoints, DTOs, and tests); implement **Redis**-backed login failure counter (`auth:fail:<identifier>`), one-shot 5-char SVG CAPTCHA (`GET /auth/captcha`, `auth:captcha:<token>` TTL 5 minutes, required from the 3rd failure) and 10-min lock returning `HTTP 423` with countdown, per `UC-01.01` in `E:\Vovinam_TaiLieu_SoDo`. Add `ioredis` + a Redis provider and a fail-fast `REDIS_URL` env entry in `src/config/` (Joi). Do NOT ask the user again about this.
2. **Invoice Schema Compatibility (`02-PAYMENT-BOUNDARY-CONTRACT.md`):**
   - Confirm with the payment developer how `invoices` will represent both `TUITION` (per student + class + month) and `EXAM_FEE` (from `exam_candidates.invoice_id`), and whether existing `PaymentTransaction` columns stay intact during transition.
3. **Minor / Parent Flow (`UC-11.07` vs `PLAN.md §7.1`):**
   - Keep `ParentStudentLink` + `ConsentLog` alongside `students.parentName` / `parentPhone`, or simplify minors to `parentName` / `parentPhone` only?
4. **Tuition Exemption Rule (`R4`):**
   - Make `tuition_exempt` configurable in `system_settings` / `belt_ranks` instead of hardcoding `level >= 6` (`UC-26.13`).

## Scope (Schema & Migrations Only — Minimal/No Feature Routes Yet)
0. **Auth realignment (R1 — decided):** remove the Prisma models `TotpCredential` and `RecoveryCode` (and their `User` relations/flags) from `prisma/schema.prisma` with a versioned migration; introduce the Redis connection/provider (`ioredis`, graceful shutdown hook) and the key namespace for `auth:fail:*` / `auth:captcha:*` (service wiring itself lands in `V20-02`). The in-memory `SharedStore` must NOT back the new auth counters.
1. **Organization & Venues:** `Province`, `Ward`, `Club` (with `schedule_slots` optional fallback), `Venue` (note `R2`).
2. **People, Dynamic RBAC & Staff:**
   - `Person` (`fullName`, `email` unique citext/lowercase, `phone`, `cccd`, `address`).
   - `Role` (`code`, `name`, `description`, `isSystem`), `AppModule` (`code`, `name`), `RolePermission` (`roleId`, `moduleCode`, `action` `V|C|E|D|A|P`).
   - Update `User` (or `UserAccount` mapping) with `personId`, `roleId`, `provinceId`, `scopeLevel` (`PROVINCE|WARD|CLUB|ASSIGNED|SELF`), `wardId`, `clubId`, `managesGlobalRoles`, `pwdVersion`/`authVersion`.
   - `Master` + `MasterWard` (`masterId`, `wardId` unique) — avoid redundant conflicting ward logic (`R5`).
   - `Instructor` + `ClubInstructor` (`clubId`, `instructorId` unique).
3. **Training & Attendance:**
   - `Class` (`clubId`, `instructorId`, `defaultVenueId`, `defaultTuition`, `scheduleSlots`).
   - `Enrollment` (`joinedOn`, `leftOn`, `cancelledAt`, `cancelledBy`, `cancellationReason` + GiST exclusion constraint in SQL migration).
   - `TrainingSchedule` (`classId`, `instructorId`, `venueId`, `startsAt`, `endsAt`, `sessionDate`, `status` + GiST overlap exclusion constraints for class/instructor/venue).
   - `AttendanceSession` (`scheduleId` PK or unique link, `OPEN|CLOSED`, `closedAt`, `closedBy`, `unlockedAt`, `unlockedBy` for the `R6` unlock trail), `AttendanceEntry` (`UNMARKED|PRESENT|LATE|ABSENT|EXCUSED`), `AttendanceChange` (append-only `UNDO|CORRECTION`), `AttendanceUnlockRequest`.
   - `LeaveRequest` (link `scheduleId`, `version`).
   - `StudentEvaluation` (`classId` required, `period` month-start, `rating` Decimal `4,2`).
4. **Belts & Exams:**
   - `BeltRank` (`level`, `color`, `description`, `status`).
   - `PromotionProposal` (`classId`, `version`).
   - `BeltExam` (`provinceId`, `wardId`, `hostClubId`, `examScope`, `rankRange`, `examinerIds`, `startTime`, `resultsLocked`, `resultsLockedAt`, `resultsLockedBy`, `resultsUnlockReason`, `completedAt`, `completedBy`, `version`).
   - `ExamCandidate` (`examId`, `studentId`, `clubId`, `sourceWardId`, `targetRankId`, `fee`, `invoiceId`, `feeSentAt`, `approvalStatus`, `approvedBy`, `approvedAt`, `rejectReason`).
   - `ExamResult` (`quyenScore`, `theoryFitnessScore`, `basicScore`, `sparringScore`, `totalScore`, `proposalId`, `classId`, `status` `PENDING|PASS|FAIL|REJECTED`, `version`).
   - `BeltHistory` (append-only on `PASS`).
5. **Non-Payment Billing, Comms & Admin:**
   - `TuitionRate`, `TuitionRelief` (`version`), `Invoice` adjustments (`adjustedBaseAmount`, `priceOverrideReason`, `tuitionRateId`, `reliefId`, `reliefPercent`).
   - `Announcement` (`provinceId`, `status` `DRAFT|PUBLISHED`, `publishedBy`, `publishedAt`, `version`), `Notification` + `NotificationRecipient` (`workflowModule`, `workflowRecordId`).
   - `SystemSetting` (`provinceId`, `name`, `value`, `status`).
   - `AuditLog` (`provinceId`, `actorName`, `actorRole`, `action`, `entityType`, `entityId`, `beforeData`, `afterData`, `scopeSnapshot`, `reason`, `requestId`).

## Acceptance Criteria
- `DECISIONS_LOG.md` committed with user-confirmed answers to R1–R4.
- `prisma/schema.prisma` passes `prisma validate` and `prisma generate`.
- New additive/restructuring SQL migration (including PostgreSQL `btree_gist` / exclusion constraints where Prisma syntax cannot express them) replays cleanly from an empty database (`prisma migrate deploy` + `prisma migrate diff` clean).
- `prisma/seed.ts` idempotently seeds default `Province`, system `Role`s (`ADMIN`, `MASTER`, `INSTRUCTOR`, `STUDENT`, plus `PARENT` if kept), `AppModule`s, default `RolePermission` matrix, and `BeltRank` ladder.
- Existing unit/E2E suites updated or compilation verified green (`npm run typecheck`, `npm run build`).
