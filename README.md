# VovinamApiNode

Backend API for a legally registered Vovinam club: students (including minors), parents, instructors, classes and schedules, attendance, belt ranks and exams, tuition billing (QR gateway + cash), notifications, and data-processing consent.

- **Stack:** NestJS 11 + Prisma + PostgreSQL 16 + Redis (required since V20-01), in-process outbox
- **Spec:** [`docs/PLAN.md`](docs/PLAN.md) is the single source of truth; the approved baselines in `docs/` (architecture, database, API) reconcile it against the code
- **Frontend handoff:** [`docs/FRONTEND_INTEGRATION.md`](docs/FRONTEND_INTEGRATION.md) + committed [`openapi.json`](openapi.json) (**142 paths / 211 operations**, payment endpoints excluded per payment boundary)
- **Status:** V20-01…V20-08, post-merge security/logic/Swagger hardening, and live UAT defect fixes (PR #54, commit `db14194`) are merged and verified; see [`IMPLEMENTATION_PROGRESS.md`](IMPLEMENTATION_PROGRESS.md)
- **V20 alignment:** V20-01 (2026-12-13) expanded the schema to 51 tables, removed TOTP MFA, and added Redis (`REDIS_URL`). V20-05 later dropped the 2 legacy attendance tables, leaving the current schema at **48 Prisma models / 49 PostgreSQL tables** (including `_prisma_migrations`). V20-02 enabled Redis-backed CAPTCHA (`GET /api/v1/auth/captcha`), HTTP `423` lockouts, and dynamic VCEDAP permissions with 5-tier scope. Decisions: [`.agents/v20-alignment/DECISIONS_LOG.md`](.agents/v20-alignment/DECISIONS_LOG.md).

## Quickstart (local)

Prerequisites: Node >= 22, Docker (for Postgres only).

```bash
cp .env.example .env          # defaults match docker-compose.yml
docker compose up -d db redis
npm install
npx prisma migrate dev
npm run seed                  # province, roles, modules, permissions, belt ranks + first admin (ADMIN_EMAIL/ADMIN_PASSWORD)
npm run start:dev
```

- Liveness: `GET /healthz` — readiness (DB + Redis ping): `GET /readyz`
- Metrics (bearer `METRICS_TOKEN`): `GET /metrics`
- Swagger UI: set `SWAGGER_ENABLED=true`, then `GET /docs` (JSON: `/docs-json`)
- All business routes live under `/api/v1` and respond with the envelope `{"code","message","data"}`

> npm 11 blocks dependency install scripts by default. If `prisma generate` did not run:
> `npm install-scripts approve prisma @prisma/client @prisma/engines && npm rebuild prisma @prisma/client @prisma/engines`

## Quality gates

```bash
npm run lint        # eslint (typescript-eslint, zero warnings)
npm run format:check
npm run typecheck   # tsc --noEmit (strict)
npm test            # unit tests (jest)
npm run test:e2e    # supertest e2e; needs DATABASE_URL pointing at a migrated Postgres and a reachable Redis
npm run build       # nest build
```

CI (`.github/workflows/ci.yml`): lint, build-test (coverage floor 75% on auth/billing/classes/redis), migration-dry-run (apply to empty Postgres, assert 49 tables, replay, then the v20 baseline upgrade on a populated v3 database), integration (e2e against Postgres + Redis), `npm audit --audit-level=high`, docker build, container-scan (Trivy HIGH/CRITICAL), deploy-gate (Render hook on main, stubbed until configured).

When `container-scan` fails on Alpine packages (zlib, busybox, musl, openssl), the pinned `node:22-alpine` digest in the `Dockerfile` has aged: look up the current digest for the tag, replace it, and confirm with a scan. Do not add a `.trivyignore` entry for a package the base image can deliver.

## Migrations

Committed SQL under `prisma/migrations/`. Apply with `prisma migrate dev` locally and `prisma migrate deploy` in CI/production; never `prisma db push` outside throwaway dev databases.

`bash scripts/verify-v20-baseline-upgrade.sh postgresql://user:password@host:5432` replays the v20 baseline on a database that still holds v3 rows (what a deployment finds) and asserts the identity backfill. It drops and recreates `vovinam_upgrade_check` on that server; CI runs it in `migration-dry-run`.
