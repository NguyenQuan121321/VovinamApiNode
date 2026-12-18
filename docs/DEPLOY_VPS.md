# VPS Deployment Runbook

This guide covers deploying `VovinamApiNode` to a single Ubuntu/Debian VPS using `compose.production.yml`, Caddy (automatic HTTPS via Let's Encrypt), PostgreSQL 16, and Redis 8.

The existing Render deployment in `.github/workflows/ci.yml` (`deploy + smoke test`) and `docs/DEPLOY_RENDER.md` remains intact and independent so staging/testing on Render continues to work without interference.

## Topology

```text
Internet (HTTPS 443 / HTTP 80)
  └── caddy (Caddy 2.10, automatic TLS, strips untrusted forwarded headers)
        └── api (127.0.0.1:3000 -> container :3000, TRUST_PROXY_HOPS=1)
              ├── db    (postgres:16-alpine, internal Docker network only)
              └── redis (redis:8-alpine, appendonly yes, maxmemory-policy noeviction, internal only)
```

- PostgreSQL (`db`) and Redis (`redis`) are **never** published on host ports.
- `api` binds strictly to `127.0.0.1:${HOST_API_PORT:-3000}` on the host; external traffic enters only through Caddy (`VPS_REVERSE_PROXY=caddy`) or an existing host Nginx + Certbot (`VPS_REVERSE_PROXY=nginx`) on ports `80` and `443`.
- Keep one `api` instance unless shared distributed stores are explicitly tested and enabled (`docs/OPERATIONS.md`).

## 1. First-Time VPS Provisioning

1. **Authorize an SSH key first** (`ed25519` recommended). Do not rely on password login.
2. Run the bootstrap script on the VPS as `root`:

   ```bash
   sudo bash scripts/vps-setup.sh /opt/vovinam-api
   ```

   This installs Docker Engine + Compose plugin, configures Docker JSON log rotation, adds a 2 GB swapfile if total RAM is under 4 GB, creates a non-root `deploy` user with Docker access and `/opt/vovinam-api`, and enables `ufw` allowing only `22/tcp`, `80/tcp`, `443/tcp`, and `443/udp`.

3. **Verify SSH key login as `deploy`**, then harden SSH via `/etc/ssh/sshd_config.d/00-vovinam-hardening.conf` (named `00-*` so OpenSSH's first-match-wins evaluation takes precedence over cloud-init drop-ins on Ubuntu 24.04):

   ```text
   PasswordAuthentication no
   KbdInteractiveAuthentication no
   PermitRootLogin no
   PubkeyAuthentication yes
   ```

   Reload SSH (`sudo systemctl reload ssh` or `sshd`) and rotate the original `root` password via `passwd`.

## 2. Environment Configuration (`.env.production`)

Create `/opt/vovinam-api/.env.production` from `.env.production.example` and lock permissions (`chmod 600 /opt/vovinam-api/.env.production`):

- Generate fresh random secrets with `openssl rand -hex 32` for `JWT_SECRET` and `APP_ENCRYPTION_KEY` (32 bytes = 64 hex chars), and `openssl rand -hex 24` for `POSTGRES_PASSWORD`, `METRICS_TOKEN`, and `PAYMENTS_WEBHOOK_SECRET`.
- Ensure `DATABASE_URL` embeds the exact `POSTGRES_PASSWORD` and connects to `@db:5432`.
- Keep `REDIS_URL=redis://redis:6379`.
- **Never** replace `APP_ENCRYPTION_KEY` once `people.cccd` records exist; doing so makes existing sealed identity values unreadable.

### Staging vs. Production Boot Rules

`src/config/env.validation.ts` enforces strict release rules:

- `APP_ENCRYPTION_KEY` (64 hex chars) is **required** in `production` (and strongly recommended in `staging`, rejected if malformed).
- `ACCESS_TOKEN_TTL`, `REFRESH_TOKEN_TTL`, and `LOGIN_LOCKOUT_DURATION` must match `^\d+[smhd]?$`.
- `CORS_ALLOWED_ORIGINS` fails fast in `production` on wildcards (`*`), credentials, non-http(s) protocols, and URLs with paths/queries/fragments while normalizing bare `http://` / `https://` origins (including trailing slashes); non-production (`local` / `test` / `staging`) safely discards wildcards, malformed entries, credentials, and non-http(s) URLs while normalizing valid `http(s)` URLs to deduplicated bare origins.
- In `production`: `PAYMENTS_GATEWAY=simulated` and `MAIL_LOG_FILE` are **forbidden** (`payos` + `PAYOS_*` required); `METRICS_TOKEN` (>= 16 chars) is **required**; `MAIL_DRIVER=smtp` enforces `requireTLS` on non-465 ports in both `staging` and `production`.
- Global Helmet enforces strict CSP on all API routes even when `SWAGGER_ENABLED=true` (Swagger's relaxed `'unsafe-inline'` CSP is scoped strictly to `/docs` and `/docs-json`). Reverse proxies strip server banners (`header -Server` in `deploy/Caddyfile`, `server_tokens off;` in `deploy/nginx-vovinam-api.conf`).

For initial testing before payOS merchant credentials and SMTP are configured, run with `NODE_ENV=staging`, `PAYMENTS_GATEWAY=simulated`, `APP_ENCRYPTION_KEY`, and `SWAGGER_ENABLED=true`. When promoting to `production`, switch `NODE_ENV=production`, `SWAGGER_ENABLED=false`, configure `MAIL_DRIVER=smtp`, and configure real `PAYOS_*` credentials.

## 3. Initial and Automated Deployment

### Automated CI/CD (`.github/workflows/deploy-vps.yml`)

The `Deploy VPS` workflow runs after `CI` succeeds on `main` (or manually via `workflow_dispatch`), builds an immutable image tagged with the exact 40-character Git SHA, pushes it to GitHub Container Registry (`ghcr.io`), syncs `compose.production.yml`, `deploy/Caddyfile`, and `scripts/vps-deploy.sh` to the VPS, runs `scripts/vps-deploy.sh`, and verifies `/version`, `/healthz`, and `/readyz` with `scripts/verify-deployment.cjs`.

Create a GitHub Environment named `vps` and configure these secrets:

| Secret | Required | Description |
|---|---|---|
| `VPS_HOST` | Yes | Public IP or hostname of the VPS (`203.0.113.10`) |
| `VPS_USER` | Yes | Non-root deployment user (`deploy`) |
| `VPS_SSH_KEY` | Yes | Private SSH key authorized for `VPS_USER` on the VPS |
| `VPS_SMOKE_TEST_URL` | Yes | HTTPS base URL checked after deploy (`https://203-0-113-10.sslip.io` or custom domain) |
| `VPS_PORT` | No | SSH port (defaults to `22`) |
| `VPS_APP_DIR` | No | Deployment directory on the VPS (defaults to `/opt/vovinam-api`) |
| `VPS_SSH_KNOWN_HOSTS` | Recommended | Output of `ssh-keyscan -H <VPS_HOST>` to pin the host key (`StrictHostKeyChecking=yes`) |

### Manual Rollout / Rollback on VPS

```bash
cd /opt/vovinam-api
bash scripts/vps-deploy.sh ghcr.io/nguyenquan121321/vovinamapinode:<40-char-sha> /opt/vovinam-api
```

For a locally built image without pulling from GHCR:

```bash
bash scripts/vps-deploy.sh vovinam-api:<tag> /opt/vovinam-api --no-pull
```

`scripts/vps-deploy.sh`:
1. Records the previous `VOVINAM_IMAGE` in `.last-known-good-image`.
2. Ensures `db` and `redis` are healthy.
3. Dumps a compressed pre-migration PostgreSQL backup to `backups/` (`umask 077`, `chmod 750` on `backups/`, retaining the 14 newest files; reads `POSTGRES_USER`/`POSTGRES_DB` from `.env.production`).
4. Runs `compose run --rm migrate` (`./node_modules/.bin/prisma migrate deploy`).
5. Starts `api` (and `caddy` when `VPS_REVERSE_PROXY=caddy`; skips `caddy` when `VPS_REVERSE_PROXY=nginx`) and polls `http://127.0.0.1:3000/readyz` inside the container.
6. Automatically rolls back `.env.production` and recreates `api` if readiness fails.

### Shared-VPS Host Nginx Mode (`VPS_REVERSE_PROXY=nginx`)

When sharing a VPS where host Nginx already owns ports `80`/`443` (and another service binds `127.0.0.1:3000`):

1. Set `HOST_API_PORT=3001` and `VPS_REVERSE_PROXY=nginx` in `/opt/vovinam-api/.env.production`.
2. Copy `deploy/nginx-vovinam-api.conf` to `/etc/nginx/sites-available/vovinam-api-node`, update `server_name` and `proxy_pass` port if needed, enable it in `/etc/nginx/sites-enabled/`, test with `nginx -t`, and issue HTTPS via `certbot --nginx -d api.example.com --redirect`.
3. Note `X-Forwarded-For $remote_addr` in `deploy/nginx-vovinam-api.conf` strips untrusted client-supplied forwarded headers so `TRUST_PROXY_HOPS=1` resolves the true client IP.

## 4. Custom Domain Migration (from `sslip.io`)

1. Point an `A` DNS record for your domain (e.g., `api.example.com`) to the VPS IPv4 address.
2. Update `/opt/vovinam-api/.env.production`:
   - `VPS_DOMAIN=api.example.com`
   - `CORS_ALLOWED_ORIGINS=...` (include your frontend origins)
3. Update GitHub Environment secret `VPS_SMOKE_TEST_URL` to `https://api.example.com`.
4. Apply on the VPS:

   ```bash
   cd /opt/vovinam-api
   docker compose --env-file .env.production -f compose.production.yml up -d api caddy
   ```

Caddy automatically obtains and renews the Let's Encrypt TLS certificate on ports 80/443.

## 5. Administrator Provisioning

The runtime production image intentionally omits TypeScript development dependencies (`ts-node`). Provision an initial `ADMIN` account only from a trusted operator checkout with database access using `npm run seed` (`ADMIN_EMAIL` and `ADMIN_PASSWORD` supplied at runtime; see `docs/DEPLOY_RENDER.md`). Do not expose any public admin-bootstrap HTTP endpoint.

## 6. Security and Infrastructure Boundaries

- **Application vs. Infrastructure DDoS Protection:** NestJS rate limiting (`RATE_LIMIT_*`, `AUTH_IP_LIMIT_*`) and Caddy's 10 MB body limit protect against application-layer abuse only. They do **not** stop volumetric network or L3/L4/L7 DDoS floods; place Cloudflare or another upstream WAF/CDN in front of the VPS (and restrict origin HTTP/HTTPS firewall rules accordingly) if volumetric DDoS mitigation is required.
- **Operator Responsibilities:** Unattended OS security upgrades, offsite database backup shipping/restore drills (`scripts/backup-restore-drill.sh`), external uptime/certificate monitoring, and SSH key rotation remain operator responsibilities.
