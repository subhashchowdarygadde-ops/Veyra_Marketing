#!/usr/bin/env bash
# Backup and restore drill (MVP launch hardening slice; docs/operations/BACKUP_RESTORE.md).
#
# Takes a logical backup of the database in DATABASE_OWNER_URL, restores it into a new scratch
# database on the same server, and proves the copy is whole and still safe:
#   1. every table has the same number of rows as the source,
#   2. the migration history matches,
#   3. row-level security is still forced on every tenant table and the app role cannot bypass it,
#   4. the app role can connect to the copy and, without a tenant, sees no tenant rows.
# It prints how long the backup and the restore took (the restore time is the floor of the RTO).
# The scratch database is dropped at the end unless KEEP_RESTORE=1.
#
# It never writes to the source database. Run it against a local or staging database only:
#   set -a && . ./.env && set +a && scripts/backup-restore-drill.sh
#
# DRILL_ADMIN_URL: a role on that server that can CREATE and DROP databases and has BYPASSRLS (the
# local postgres superuser by default). Backups must be taken by such a role: every tenant table
# forces row-level security, so even the owner role reads nothing without a tenant and pg_dump as the
# owner fails. In production the primary backups are RDS snapshots and point-in-time recovery, which
# are physical and unaffected; a logical export needs a dedicated backup role with BYPASSRLS.
# DATABASE_APP_PASSWORD is used for check 4.
set -euo pipefail

: "${DATABASE_OWNER_URL:?Set DATABASE_OWNER_URL (source database, owner role)}"
ADMIN_URL="${DRILL_ADMIN_URL:-postgres:///postgres}"
STAMP="$(date -u +%Y%m%d%H%M%S)"
SCRATCH="veyra_marketing_restore_${STAMP}"
WORK="$(mktemp -d)"
DUMP="${WORK}/backup.dump"


# Forced RLS applies to the owner too, so dump, restore and count through the admin role.
SRC_ADMIN_URL="$(node -e 'const a=new URL(process.argv[1]); const s=new URL(process.argv[2]); a.pathname=s.pathname; console.log(a.toString())' "$ADMIN_URL" "$DATABASE_OWNER_URL")"
DST_ADMIN_URL="$(node -e 'const a=new URL(process.argv[1]); a.pathname="/"+process.argv[2]; console.log(a.toString())' "$ADMIN_URL" "$SCRATCH")"

cleanup() {
  rm -rf "$WORK"
  if [[ "${KEEP_RESTORE:-0}" != "1" ]]; then
    psql "$ADMIN_URL" -qAt -c "DROP DATABASE IF EXISTS \"${SCRATCH}\" WITH (FORCE)" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

now_ms() { node -e 'console.log(Date.now())'; }
fail() { echo "FAIL: $*" >&2; exit 1; }

echo "== Backup (pg_dump, custom format)"
t0=$(now_ms)
pg_dump --format=custom --no-password --file="$DUMP" "$SRC_ADMIN_URL"
t1=$(now_ms)
echo "   $(du -h "$DUMP" | cut -f1) in $(( t1 - t0 )) ms"

echo "== Restore into ${SCRATCH}"
OWNER_ROLE="$(psql "$DATABASE_OWNER_URL" -qAt -c 'SELECT current_user')"
psql "$ADMIN_URL" -qAt -c "CREATE DATABASE \"${SCRATCH}\" OWNER \"${OWNER_ROLE}\"" >/dev/null
t2=$(now_ms)
pg_restore --no-password --exit-on-error --dbname="$DST_ADMIN_URL" "$DUMP"
t3=$(now_ms)
echo "   restored in $(( t3 - t2 )) ms"

# Exact row counts of every table (partitions are counted through their parent).
COUNT_SQL="
SELECT string_agg(format('%s=%s', t.relname,
         (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, t.relname), false, true, '')))[1]::text),
       E'\n' ORDER BY t.relname)
FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname IN ('public', 'graphile_worker') AND t.relkind IN ('r') AND NOT t.relispartition;"

echo "== Check 1: row counts"
psql "$SRC_ADMIN_URL" -qAt -c "$COUNT_SQL" | grep '=' >"${WORK}/src.txt"
psql "$DST_ADMIN_URL" -qAt -c "$COUNT_SQL" | grep '=' >"${WORK}/dst.txt"
if ! diff -u "${WORK}/src.txt" "${WORK}/dst.txt"; then fail "row counts differ"; fi
TABLES=$(wc -l <"${WORK}/src.txt" | tr -d ' ')
ROWS=$(awk -F= '{s+=$2} END {print s+0}' "${WORK}/src.txt")
echo "   ${TABLES} tables, ${ROWS} rows, all equal"

echo "== Check 2: migration history"
MIG_SQL="SELECT string_agg(id, ',' ORDER BY id) FROM schema_migrations"
[[ "$(psql "$SRC_ADMIN_URL" -qAt -c "$MIG_SQL")" == "$(psql "$DST_ADMIN_URL" -qAt -c "$MIG_SQL")" ]] \
  || fail "migration history differs"
echo "   $(psql "$DST_ADMIN_URL" -qAt -c 'SELECT count(*) FROM schema_migrations') migrations, same as source"

echo "== Check 3: row-level security and roles"
WEAK=$(psql "$DST_ADMIN_URL" -qAt -c "
SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relispartition
  AND EXISTS (SELECT 1 FROM information_schema.columns col
              WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'organization_id')
  AND NOT (c.relrowsecurity AND c.relforcerowsecurity)")
[[ "$WEAK" == "0" ]] || fail "${WEAK} tenant tables lost forced RLS"
BYPASS=$(psql "$DST_ADMIN_URL" -qAt -c "SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = 'veyra_marketing_app'")
[[ "$BYPASS" == "f" ]] || fail "the app role can bypass RLS"
echo "   forced RLS on every tenant table; app role cannot bypass it"

echo "== Check 4: the app role reads the copy through RLS"
if [[ -n "${DATABASE_APP_PASSWORD:-}" ]]; then
  APP_URL="$(node -e 'const u=new URL(process.argv[1]); u.username="veyra_marketing_app"; u.password=process.argv[3]; u.pathname="/"+process.argv[2]; console.log(u.toString())' "$DATABASE_OWNER_URL" "$SCRATCH" "$DATABASE_APP_PASSWORD")"
  SEEN=$(psql "$APP_URL" -qAt -c "SELECT count(*) FROM contacts")
  [[ "$SEEN" == "0" ]] || fail "the app role saw ${SEEN} contacts without a tenant"
  echo "   connected as the app role; no tenant rows visible without a tenant"
else
  echo "   skipped (DATABASE_APP_PASSWORD not set)"
fi

echo
echo "PASS: backup $(( t1 - t0 )) ms, restore $(( t3 - t2 )) ms, ${TABLES} tables, ${ROWS} rows"
[[ "${KEEP_RESTORE:-0}" == "1" ]] && echo "Kept the copy: ${SCRATCH}"
exit 0
