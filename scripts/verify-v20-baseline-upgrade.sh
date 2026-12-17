#!/usr/bin/env bash
# Verifies the v20 schema baseline on a POPULATED v3 database.
#
# CI replays every migration on an empty database, which proves the DDL but never
# exercises the statements that read existing rows: the identity backfill (people
# and roles), the drop of the TOTP tables and the validation of the exclusion
# constraints. This script builds the database a deployment would actually find —
# every migration before the baseline applied in order, plus rows in each shape
# the backfill has to tell apart — runs `prisma migrate deploy` and asserts the
# result. It then re-runs the backfill section alone, which is what V20-02 does
# for accounts created in the meantime, and asserts it is still idempotent.
#
# Usage: scripts/verify-v20-baseline-upgrade.sh SERVER_URL NODE_BIN
#   scripts/verify-v20-baseline-upgrade.sh postgresql://vovinam:vovinam@localhost:5432
# NODE_BIN defaults to node. The database vovinam_upgrade_check on that server
# is dropped and recreated. The server url must carry its credentials: psql and
# Prisma share it as is.
set -euo pipefail

# No angle brackets in the message: the Bash grammar Semgrep scans with reads
# them as redirections and fails the sast job on the parse error.
SERVER_URL="${1:?usage: $0 SERVER_URL, then an optional NODE_BIN}"
NODE_BIN="${2:-node}"
DB="vovinam_upgrade_check"
URL="${SERVER_URL%/}/${DB}"
ADMIN_URL="${SERVER_URL%/}/postgres"
BASELINE="20261209000000_v20_schema_baseline"
PRISMA=("$NODE_BIN" node_modules/prisma/build/index.js)

sql() { psql "$URL" -v ON_ERROR_STOP=1 -q "$@"; }

# expect <label> <query returning one value> <expected value>
expect() {
  local actual
  actual=$(psql "$URL" -t -A -v ON_ERROR_STOP=1 -c "$2")
  if [ "$actual" != "$3" ]; then
    echo "::error title=Upgrade check::$1: expected '$3', got '$actual'"
    exit 1
  fi
  echo "  ok   $1 = $actual"
}

cleanup() { psql "$ADMIN_URL" -q -c "DROP DATABASE IF EXISTS \"$DB\" WITH (FORCE)"; }
trap cleanup EXIT

# ── 1. The database as the last v3 release leaves it ─────────────────────────
psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q \
  -c "DROP DATABASE IF EXISTS \"$DB\" WITH (FORCE)" -c "CREATE DATABASE \"$DB\""
for dir in prisma/migrations/*/; do
  name=$(basename "$dir")
  [ "$name" = "$BASELINE" ] && break
  sql -f "$dir/migration.sql"
  # Records the migration as applied without running it again: Prisma owns the
  # checksum format of _prisma_migrations.
  DATABASE_URL="$URL" "${PRISMA[@]}" migrate resolve --applied "$name" > /dev/null
done
echo "v3 schema in place: $(( $(sql -t -A -c "SELECT count(*) FROM _prisma_migrations") )) migrations recorded"

# Fixed ids keep the fixture readable. 0000..0005 are accounts, 1002..1007
# student profiles, 2001 a class, 3001..3005 enrollments.
sql <<'EOF'
INSERT INTO "users" (id, email, password_hash, role, email_verified_at, deleted_at, updated_at) VALUES
  ('00000000-0000-4000-8000-000000000000', 'ALPHA@example.com', 'x', 'ADMIN', now(), now(), now()),
  ('00000000-0000-4000-8000-000000000001', 'alpha@example.com', 'x', 'ADMIN', now(), NULL, now()),
  ('00000000-0000-4000-8000-000000000002', 'beta@example.com', 'x', 'STUDENT', now(), NULL, now()),
  ('00000000-0000-4000-8000-000000000003', 'BETA@example.com', 'x', 'STUDENT', NULL, NULL, now()),
  ('00000000-0000-4000-8000-000000000004', 'gamma@example.com', 'x', 'INSTRUCTOR', now(), now(), now()),
  ('00000000-0000-4000-8000-000000000005', 'delta@example.com', 'x', 'PARENT', now(), NULL, now());

INSERT INTO "student_profiles"
  (id, user_id, full_name, dob, gender, phone, address, invite_code, status, deleted_at, updated_at) VALUES
  ('00000000-0000-4000-8000-000000001002', '00000000-0000-4000-8000-000000000002',
   'Beta Adult', '2006-03-12', 'MALE', NULL, 'Addr B', 'BETA0002', 'ACTIVE', NULL, now()),
  ('00000000-0000-4000-8000-000000001005', NULL,
   'Minor Five', '2014-07-20', 'FEMALE', '0905000005', 'Addr M', 'MINOR005', 'ACTIVE', NULL, now()),
  ('00000000-0000-4000-8000-000000001006', NULL,
   'Minor Six', '2014-07-20', 'MALE', '0906000006', 'Addr N', 'MINOR006', 'ACTIVE', now(), now()),
  ('00000000-0000-4000-8000-000000001007', NULL,
   'Pending Seven', '2005-01-02', 'OTHER', NULL, NULL, 'PENDING7', 'PENDING', NULL, now());

INSERT INTO "totp_credentials" (user_id, secret_encrypted, enabled_at)
  VALUES ('00000000-0000-4000-8000-000000000005', '\x00', now());
INSERT INTO "recovery_codes" (id, user_id, code_hash) VALUES
  ('00000000-0000-4000-8000-000000004001', '00000000-0000-4000-8000-000000000005', 'h1'),
  ('00000000-0000-4000-8000-000000004002', '00000000-0000-4000-8000-000000000005', 'h2');

INSERT INTO "classes" (id, name, instructor_id, updated_at)
  VALUES ('00000000-0000-4000-8000-000000002001', 'Class One', '00000000-0000-4000-8000-000000000004', now());

-- Shapes the enrollment exclusion constraint has to accept on existing data: an
-- open period, a closed one, a rejoin on the very day of leaving (adjacent
-- half-open ranges), and a same-day leave (an empty range) followed by a rejoin.
INSERT INTO "enrollments" (id, student_id, class_id, enrolled_at, left_at) VALUES
  ('00000000-0000-4000-8000-000000003001', '00000000-0000-4000-8000-000000001002',
   '00000000-0000-4000-8000-000000002001', '2026-01-05 10:00:00', NULL),
  ('00000000-0000-4000-8000-000000003002', '00000000-0000-4000-8000-000000001005',
   '00000000-0000-4000-8000-000000002001', '2026-01-05 10:00:00', '2026-02-01 09:00:00'),
  ('00000000-0000-4000-8000-000000003003', '00000000-0000-4000-8000-000000001005',
   '00000000-0000-4000-8000-000000002001', '2026-02-01 15:00:00', NULL),
  ('00000000-0000-4000-8000-000000003004', '00000000-0000-4000-8000-000000001007',
   '00000000-0000-4000-8000-000000002001', '2026-03-03 08:00:00', '2026-03-03 20:00:00'),
  ('00000000-0000-4000-8000-000000003005', '00000000-0000-4000-8000-000000001007',
   '00000000-0000-4000-8000-000000002001', '2026-03-04 08:00:00', NULL);

INSERT INTO "attendance_sessions" (id, class_id, session_date, instructor_id)
  VALUES ('00000000-0000-4000-8000-000000005001', '00000000-0000-4000-8000-000000002001',
          '2026-01-10', '00000000-0000-4000-8000-000000000004');
INSERT INTO "attendance_records" (id, attendance_session_id, student_id, status, recorded_by, updated_at)
  VALUES ('00000000-0000-4000-8000-000000006001', '00000000-0000-4000-8000-000000005001',
          '00000000-0000-4000-8000-000000001002', 'PRESENT', '00000000-0000-4000-8000-000000000004', now());
EOF

# ── 2. The upgrade itself ─────────────────────────────────────────────────────
DATABASE_URL="$URL" "${PRISMA[@]}" migrate deploy

echo "Populated-database upgrade:"
expect "TOTP tables dropped" \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('totp_credentials', 'recovery_codes')" "0"
expect "legacy attendance tables dropped after V20-05 migration" \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('legacy_attendance_sessions', 'legacy_attendance_records')" "0"
expect "v3 attendance session migrated to CLOSED v20 session" \
  "SELECT count(*) FROM attendance_sessions WHERE status = 'CLOSED'" "1"
expect "v3 attendance record migrated to v20 entry" \
  "SELECT count(*) FROM attendance_entries WHERE status = 'PRESENT'" "1"
expect "exclusion constraints present" \
  "SELECT count(*) FROM pg_constraint WHERE contype = 'x' AND conrelid::regclass::text IN ('enrollments', 'training_schedules')" "4"
expect "v3 enrollments accepted by the exclusion constraint" \
  "SELECT count(*) FROM enrollments" "5"
# Each case-twin pair shares one lower-case email, and people.email is unique:
# V20-01 links one account per pair; V20-02 (20261215000000_v20_auth_rbac) gives
# the remaining case-twin accounts an identity row with email IS NULL and
# populates provinces, scope_level, manages_global_roles, and role_permissions.
expect "one account linked per case-twin email" \
  "SELECT count(*) FROM users u JOIN people p ON p.id = u.person_id
   WHERE lower(u.email) IN ('alpha@example.com', 'beta@example.com') AND p.email = lower(u.email)" "2"
expect "every user account linked to an identity row after V20-02" \
  "SELECT count(*) FROM users WHERE person_id IS NULL" "0"
expect "case-twin accounts get identity rows without an email" \
  "SELECT count(*) FROM users u JOIN people p ON p.id = u.person_id WHERE p.email IS NULL" "2"
expect "active admin keeps manages_global_roles" \
  "SELECT count(*) FROM users WHERE manages_global_roles = true" "1"
expect "all accounts receive default province and scope" \
  "SELECT count(*) FROM users WHERE province_id IS NOT NULL AND scope_level IS NOT NULL" "6"
expect "seeded app modules" "SELECT count(*) FROM app_modules" "29"
expect "seeded role permissions" "SELECT count(*) FROM role_permissions" "245"
expect "soft-deleted account still gets its identity row" \
  "SELECT count(*) FROM users u JOIN people p ON p.id = u.person_id WHERE u.email = 'gamma@example.com' AND p.email = 'gamma@example.com'" "1"
expect "every account points at the role of its own code" \
  "SELECT count(*) FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = u.role::text" "6"
expect "account without a profile keeps the email local part as its name" \
  "SELECT count(*) FROM people p JOIN users u ON u.person_id = p.id WHERE u.email = 'delta@example.com' AND p.full_name = 'delta'" "1"
expect "account with a profile shares the profile's identity row" \
  "SELECT count(*) FROM student_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.full_name = 'Beta Adult' AND sp.person_id = u.person_id" "1"
expect "shared identity row carries the student's real name and email" \
  "SELECT count(*) FROM people WHERE full_name = 'Beta Adult' AND email = 'beta@example.com'" "1"
expect "minor without an account gets an identity row from the profile" \
  "SELECT count(*) FROM people WHERE full_name = 'Minor Five' AND phone = '0905000005' AND address = 'Addr M' AND email IS NULL" "1"
expect "profile with no contact data gets an identity row with empty contacts" \
  "SELECT count(*) FROM people WHERE full_name = 'Pending Seven' AND phone IS NULL AND address IS NULL" "1"
expect "soft-deleted profile is left alone" \
  "SELECT count(*) FROM student_profiles WHERE full_name = 'Minor Six' AND person_id IS NULL" "1"
expect "soft-deleted profile gets no identity row" \
  "SELECT count(*) FROM people WHERE full_name = 'Minor Six'" "0"
expect "identity rows in total" "SELECT count(*) FROM people" "8"

# ── 3. The backfill alone, re-run on accounts created since the baseline ──────
# The section is extracted by its boundary comments so that the test runs the
# committed SQL, not a copy of it.
BACKFILL=$(awk '/^-- BackfillIdentity/ { on = 1 } /^-- ExcludeConstraint/ { on = 0 } on' \
  "prisma/migrations/$BASELINE/migration.sql")
[ -n "$BACKFILL" ] || { echo "::error title=Upgrade check::backfill section not found in $BASELINE"; exit 1; }
printf '%s\n' "$BACKFILL" | sql -f - > /dev/null
expect "second run changes nothing (identity rows)" "SELECT count(*) FROM people" "8"
sql <<'EOF'
-- What the v3 register and admin flows still write today: no identity row, no dynamic role.
INSERT INTO "users" (id, email, password_hash, role, updated_at)
  VALUES ('00000000-0000-4000-8000-000000000006', 'late@example.com', 'x', 'STUDENT', now());
INSERT INTO "student_profiles"
  (id, user_id, full_name, dob, gender, invite_code, status, updated_at) VALUES
  ('00000000-0000-4000-8000-000000001008', NULL,
   'Late Eight', '2013-01-01', 'MALE', 'LATE0008', 'ACTIVE', now());
EOF
printf '%s\n' "$BACKFILL" | sql -f - > /dev/null
expect "late account linked by the re-run" \
  "SELECT count(*) FROM users u JOIN people p ON p.id = u.person_id WHERE u.email = 'late@example.com' AND p.email = 'late@example.com'" "1"
expect "late account got its role by the re-run" \
  "SELECT count(*) FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = 'late@example.com' AND r.code = 'STUDENT'" "1"
expect "late profile linked by the re-run" \
  "SELECT count(*) FROM student_profiles sp JOIN people p ON p.id = sp.person_id WHERE sp.full_name = 'Late Eight'" "1"
expect "identity rows after the re-run" "SELECT count(*) FROM people" "10"
expect "unlinked accounts after the re-run" "SELECT count(*) FROM users WHERE person_id IS NULL" "0"

echo "Populated-database upgrade check passed."
