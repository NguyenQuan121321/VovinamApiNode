#!/usr/bin/env bash
set -euo pipefail
umask 077

# Zero-mystery rollout script for a single-instance VPS running compose.production.yml.
# Usage: bash scripts/vps-deploy.sh IMAGE_REF [APP_DIR] [--no-pull]

IMAGE_REF="${1:-}"
APP_DIR="/opt/vovinam-api"
NO_PULL="false"

if [[ -z "$IMAGE_REF" || "$IMAGE_REF" == "--help" || "$IMAGE_REF" == "-h" ]]; then
  echo "Usage: bash scripts/vps-deploy.sh IMAGE_REF [APP_DIR] [--no-pull]" >&2
  exit 1
fi

shift
for arg in "$@"; do
  if [[ "$arg" == "--no-pull" ]]; then
    NO_PULL="true"
  else
    APP_DIR="$arg"
  fi
done

COMPOSE_FILE="${APP_DIR}/compose.production.yml"
ENV_FILE="${APP_DIR}/.env.production"
BACKUP_DIR="${APP_DIR}/backups"
ROLLBACK_FILE="${APP_DIR}/.last-known-good-image"

if [[ ! -f "$COMPOSE_FILE" ]]; then
  echo "Missing ${COMPOSE_FILE}" >&2
  exit 1
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing ${ENV_FILE}" >&2
  exit 1
fi

chmod 600 "$ENV_FILE"
mkdir -p "$BACKUP_DIR"
chmod 750 "$BACKUP_DIR"

PG_USER="$(grep -E '^POSTGRES_USER=' "$ENV_FILE" | head -n 1 | cut -d '=' -f 2- || true)"
PG_DB="$(grep -E '^POSTGRES_DB=' "$ENV_FILE" | head -n 1 | cut -d '=' -f 2- || true)"
PG_USER="${PG_USER:-vovinam}"
PG_DB="${PG_DB:-vovinam}"

set_env_image() {
  local target_image="$1"
  local tmp_file
  tmp_file="$(mktemp "${APP_DIR}/.env.production.tmp.XXXXXX")"
  chmod 600 "$tmp_file"
  awk -v img="$target_image" '
    BEGIN { updated = 0 }
    /^VOVINAM_IMAGE=/ {
      print "VOVINAM_IMAGE=" img
      updated = 1
      next
    }
    { print }
    END {
      if (!updated) {
        print "VOVINAM_IMAGE=" img
      }
    }
  ' "$ENV_FILE" >"$tmp_file"
  mv "$tmp_file" "$ENV_FILE"
}

compose() {
  docker compose --project-directory "$APP_DIR" --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"
}

PREVIOUS_IMAGE="$(grep -E '^VOVINAM_IMAGE=' "$ENV_FILE" | head -n 1 | cut -d '=' -f 2- || true)"
if [[ -n "$PREVIOUS_IMAGE" && "$PREVIOUS_IMAGE" != *"REPLACE_WITH_"* ]]; then
  printf '%s\n' "$PREVIOUS_IMAGE" >"$ROLLBACK_FILE"
fi

set_env_image "$IMAGE_REF"

if [[ "$NO_PULL" != "true" ]]; then
  echo "[1/6] Pulling image ${IMAGE_REF}..."
  compose pull api
else
  echo "[1/6] Skipping remote pull (--no-pull enabled) for ${IMAGE_REF}..."
fi

echo "[2/6] Ensuring db and redis are running and healthy..."
compose up -d db redis
for attempt in $(seq 1 20); do
  DB_OK="false"
  REDIS_OK="false"
  if compose exec -T db pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
    DB_OK="true"
  fi
  if compose exec -T redis redis-cli ping 2>/dev/null | grep -q 'PONG'; then
    REDIS_OK="true"
  fi
  if [[ "$DB_OK" == "true" && "$REDIS_OK" == "true" ]]; then
    break
  fi
  if [[ "$attempt" -eq 20 ]]; then
    echo "Timed out waiting for db or redis health." >&2
    exit 1
  fi
  sleep 3
done

echo "[3/6] Taking pre-migration database backup..."
BACKUP_FILE="${BACKUP_DIR}/pre-deploy-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
BACKUP_ERR="$(mktemp)"
if compose exec -T db pg_dump -U "$PG_USER" -d "$PG_DB" --no-owner --no-privileges 2>"$BACKUP_ERR" | gzip >"$BACKUP_FILE"; then
  rm -f "$BACKUP_ERR"
  chmod 600 "$BACKUP_FILE"
  ls -1t "${BACKUP_DIR}"/pre-deploy-*.sql.gz 2>/dev/null | tail -n +15 | xargs -r rm -f
else
  rm -f "$BACKUP_FILE"
  echo "Pre-migration backup skipped or empty ($(head -n 1 "$BACKUP_ERR" 2>/dev/null || echo 'no details')); continuing initial setup." >&2
  rm -f "$BACKUP_ERR"
fi

echo "[4/6] Running Prisma migrations..."
compose run --rm migrate

REVERSE_PROXY="$(grep -E '^VPS_REVERSE_PROXY=' "$ENV_FILE" | head -n 1 | cut -d '=' -f 2- || true)"
if [[ -z "$REVERSE_PROXY" ]]; then
  REVERSE_PROXY="caddy"
fi

echo "[5/6] Starting api (reverse proxy mode: ${REVERSE_PROXY})..."
if [[ "$REVERSE_PROXY" == "caddy" ]]; then
  compose --profile caddy up -d --remove-orphans api caddy
else
  compose up -d --remove-orphans api
fi

echo "[6/6] Waiting for API readiness on 127.0.0.1:3000/readyz..."
READY="false"
for attempt in $(seq 1 30); do
  if compose exec -T api node -e "fetch('http://127.0.0.1:3000/readyz', {signal: AbortSignal.timeout(4000)}).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1; then
    READY="true"
    break
  fi
  sleep 3
done

if [[ "$READY" != "true" ]]; then
  echo "API failed readiness check after rollout. Recent api logs:" >&2
  compose logs --tail=60 api >&2 || true

  if [[ -f "$ROLLBACK_FILE" ]]; then
    ROLLBACK_IMAGE="$(cat "$ROLLBACK_FILE")"
    if [[ -n "$ROLLBACK_IMAGE" && "$ROLLBACK_IMAGE" != "$IMAGE_REF" ]]; then
      echo "Rolling back to previous image ${ROLLBACK_IMAGE}..." >&2
      set_env_image "$ROLLBACK_IMAGE"
      if [[ "$REVERSE_PROXY" == "caddy" ]]; then
        compose --profile caddy up -d --remove-orphans api caddy || true
      else
        compose up -d --remove-orphans api || true
      fi
    fi
  fi
  exit 1
fi

echo "Verified API version:"
compose exec -T api node -e "fetch('http://127.0.0.1:3000/version').then(r => r.text()).then(t => console.log(t))"
docker image prune -f >/dev/null 2>&1 || true
echo "VPS deployment succeeded: ${IMAGE_REF}"
