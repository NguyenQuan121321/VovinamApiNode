# TASK V20-02 — Auth Profile, Multi-Account Phone Login, Users & Dynamic RBAC

## Prerequisites
- `TASK V20-01` completed (`DECISIONS_LOG.md` + schema/migration in place).

## Target Endpoints & Specifications
1. **Auth Profile (`UC-06.01`, `API-140`):**
   - `PATCH /api/v1/auth/profile` (authenticated: all roles).
   - Updates `people.fullName` (trimmed, min 2 chars) and `people.phone` (validated format) for the caller's linked `Person` record.
   - Update `GET /api/v1/auth/me` to return `fullName`, `phone`, `role` code, `scopeLevel`, `provinceId`, `wardIds`/`clubId`, and effective permission matrix summary.
2. **Email or Phone Login (`UC-01.01` v20):**
   - Extend `POST /api/v1/auth/login` to accept `identifier` (or `email` for backward compatibility) supporting email OR Vietnamese phone (`+84`/`84` normalized to `0`).
   - If multiple active `user_accounts` share the same phone and the password matches, return `{ requiresAccountSelection: true, accounts: [...] }` without creating a session yet. **Security:** the follow-up call must re-submit `identifier` + `password` + `accountId`, and the server MUST re-verify the password against that specific account before issuing tokens — never issue a session from `accountId` alone. The selection list is only returned on a password match (never reveals account existence without valid credentials) and is capped by the `R8` limit below.
   - Enforce `R8`: cap active accounts per phone (configurable, default `10` — add to `src/config/` Joi env, e.g. `AUTH_MAX_ACCOUNTS_PER_PHONE`) and keep `AuthIpThrottleGuard` active.
   - Implement the **decided auth model (R1 — Option B)**: Redis-backed SVG CAPTCHA (`GET /api/v1/auth/captcha`, 5-char one-shot token, TTL 5 minutes, required from the 3rd failed attempt) + failure counter `auth:fail:<identifier>` (5th failure → 10-minute lock, `HTTP 423` with countdown). **Remove the TOTP MFA flow** (endpoints, guards, DTOs, tests) per `DECISIONS_LOG.md`; keep the existing JWT/refresh/anti-enumeration machinery untouched.
   - **Anti-enumeration guardrails for the new 423 flow (BA skeleton, hardened):**
     - Key the failure counter and the 10-minute lock by the **normalized identifier**, applied regardless of whether the identifier exists; the `423` response body is identical for existing and non-existing identifiers (a countdown for an unknown identifier leaks nothing).
     - Consume the CAPTCHA token atomically server-side (`GETDEL` / Redis transaction) so a token is exactly one-shot; on failed CAPTCHA verification, do NOT reveal whether the identifier exists.
     - Throttle `GET /auth/captcha` per IP (`@nestjs/throttler`, e.g. 10/min) — SVG generation is CPU-bound and the endpoint is unauthenticated.
3. **Admin Users (`UC-09.01`..`UC-09.16`, `API-011`..`API-015`):**
   - Add `GET /api/v1/users/:id` (`ParseUuidPipe`).
   - Update `GET/POST /api/v1/users` and `PATCH/DELETE /api/v1/users/:id`:
     - Support `roleId` / `roleCode`, `scopeLevel`, `provinceId`, `wardId`/`wardIds`, `clubId`, `profileId` (linking verified `Student`/`Master`/`Instructor` `personId`), `status` (`ACTIVE`/`PAUSED`).
     - Validate role-to-scope invariants (`ADMIN -> PROVINCE`, `MASTER -> WARD`, `INSTRUCTOR -> ASSIGNED`, `STUDENT -> SELF`).
     - Deactivating/pausing or changing role/scope increments `authVersion`/`pwdVersion` and revokes active sessions immediately.
     - Enforce `managesGlobalRoles` check where required.
4. **Dynamic Roles & Permission Matrix (`UC-10.01`..`UC-10.10`, `API-016`..`API-020`, `API-144`..`API-145`):**
   - `GET /api/v1/roles`, `POST /api/v1/roles`, `GET /api/v1/roles/:id`, `PATCH /api/v1/roles/:id`, `DELETE /api/v1/roles/:id`:
     - Server-generated read-only `code` on create; protect `isSystem = true` roles from deletion (`409` if in use or system role).
     - Restrict writes to `ADMIN` with `managesGlobalRoles`.
   - `GET /api/v1/permissions` (authenticated — returns caller/matrix permissions), `PATCH /api/v1/permissions` (`ADMIN` with `managesGlobalRoles` — updates `role_permissions` and bumps `authVersion` for affected users).
5. **Authorization & Scope Infrastructure:**
   - Implement `PermissionsGuard` / `@RequirePermission(module, action)` alongside or evolving `RolesGuard` so every route enforces DB `role_permissions` (`V/C/E/D/A/P`) rather than static enum-only checks.
   - Implement `ScopeService` (`PROVINCE`, `WARD` via `master_wards`, `CLUB`, `ASSIGNED` via `classes`/`club_instructors`, `SELF` via `students`) with uniform `404` anti-probing on cross-scope IDs.

## Acceptance Criteria
- Unit tests for phone normalization, multi-account selection, role-scope invariant validation, permission matrix updates, and `ScopeService`.
- E2E tests covering `PATCH /auth/profile`, phone login with account selection, `GET /users/:id`, `/roles` CRUD + system-role protection, `PATCH /permissions` invalidating stale permissions.
- `openapi.json` regenerated + `npm run contract:lint` 0 errors; all quality gates green.
