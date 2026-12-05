#!/usr/bin/env bash
# Restore drill: prove that tonight's backup actually restores — every night.
#
#   PG_ADMIN_URL=postgresql://postgres:postgres@db:5432/postgres \
#   SOURCE_DATABASE_URL=postgresql://qrdining_backup:...@db:5432/qrdining \
#   ./restore-drill.sh
#
# It takes a real backup, restores it into a scratch database, and compares the row
# count of every table in both. A drill that only checks "pg_restore exited 0" would
# pass on an empty dump, so the comparison is the assertion.
#
# Exit: 0 drilled clean, 1 drill failed, 2 usage.
set -euo pipefail

: "${PG_ADMIN_URL:?set PG_ADMIN_URL (a role that can create databases)}"
# libpq rejects Prisma's `?schema=public` suffix; strip it before handing any URL
# to psql/pg_dump/pg_restore.
PG_ADMIN_URL="${PG_ADMIN_URL%%\?*}"
SOURCE_DATABASE_URL="${SOURCE_DATABASE_URL%%\?*}"
DRILL_DB="${DRILL_DB:-qrdining_restore_drill}"
BACKUP_ENCRYPTION="${BACKUP_ENCRYPTION:-openssl}"
: "${BACKUP_OPENSSL_PASSPHRASE:?set BACKUP_OPENSSL_PASSPHRASE (drill uses a throwaway key)}"
: "${BACKUP_HMAC_KEY:?set BACKUP_HMAC_KEY (drill uses a throwaway key)}"

WORK="$(mktemp -d)"
cleanup() {
  psql "$PG_ADMIN_URL" -qc "DROP DATABASE IF EXISTS ${DRILL_DB};" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

log() { printf '%s drill: %s\n' "$(date -u +%FT%TZ)" "$*"; }

log "1/5 taking a backup"
BACKUP_DIR="$WORK" BACKUP_ENCRYPTION="$BACKUP_ENCRYPTION" \
  "$(dirname "$0")/backup.sh"
BACKUP_FILE="$(ls "$WORK"/qrdining-*.dump.enc | head -n1)"
[ -n "$BACKUP_FILE" ] || { log "no backup produced"; exit 1; }

log "2/5 creating scratch database ${DRILL_DB}"
psql "$PG_ADMIN_URL" -qc "DROP DATABASE IF EXISTS ${DRILL_DB};"
psql "$PG_ADMIN_URL" -qc "CREATE DATABASE ${DRILL_DB};"
# Swap the database name in the admin URL without pulling in a language runtime.
DRILL_URL="$(printf '%s' "$PG_ADMIN_URL" | sed -E "s#(://[^/]+)/[^?]*#\1/${DRILL_DB}#")"

log "3/5 restoring"
BACKUP_ENCRYPTION="$BACKUP_ENCRYPTION" TARGET_DATABASE_URL="$DRILL_URL" \
  BACKUP_FILE="$BACKUP_FILE" "$(dirname "$0")/restore.sh"

log "4/5 comparing row counts"
# Exact counts, not planner estimates: build one UNION ALL over every base table
# and run it. `%I`/`%L` quote identifiers and literals, so odd table names cannot
# break the generated statement.
counts() {
  local sql
  sql="$(psql "$1" -At -c "
    SELECT coalesce(string_agg(format('SELECT %L, count(*) FROM %I', relname, relname), ' UNION ALL '), '')
    FROM pg_stat_user_tables WHERE schemaname = 'public';")"
  [ -n "$sql" ] || return 0
  psql "$1" -At -F' ' -c "$sql ORDER BY 1;"
}
# ANALYZE so n_live_tup is current in both databases rather than estimated from
# whatever the planner last saw.
psql "$SOURCE_DATABASE_URL" -qc "ANALYZE;" >/dev/null
psql "$DRILL_URL" -qc "ANALYZE;" >/dev/null
counts "$SOURCE_DATABASE_URL" > "$WORK/source.txt"
counts "$DRILL_URL" > "$WORK/restored.txt"

log "5/5 verdict"
if ! diff -u "$WORK/source.txt" "$WORK/restored.txt"; then
  log "FAILED: restored database differs from the source"
  exit 1
fi
TABLES="$(wc -l < "$WORK/source.txt" | tr -d ' ')"
log "PASSED: ${TABLES} tables match exactly"
