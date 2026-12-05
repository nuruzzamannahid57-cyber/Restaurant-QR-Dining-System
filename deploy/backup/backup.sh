#!/usr/bin/env bash
# Encrypted, versioned, off-site PostgreSQL backup.
#
#   SOURCE_DATABASE_URL=postgresql://qrdining_backup:...@db:5432/qrdining \
#   BACKUP_ENCRYPTION=age BACKUP_AGE_RECIPIENT=age1... \
#   BACKUP_REMOTE=s3:qrdining-backups/pg \
#   ./backup.sh
#
# What lands on disk (and then in object storage) is a *ciphertext* of the dump,
# its SHA-256, and a small manifest — never a plaintext copy, and never for longer
# than it takes to encrypt it. `BACKUP_RETAIN_COPIES` prunes local copies only;
# object storage keeps its own retention (lifecycle rule + object lock), because a
# compromised host must not be able to erase history.
#
# Exit codes: 0 ok, 2 usage, 3 missing tool, 4 dump failed, 5 encryption failed,
# 6 upload failed.
set -euo pipefail

# libpq rejects Prisma's `?schema=public` suffix; strip it before handing any URL
# to psql/pg_dump/pg_restore.
SOURCE_DATABASE_URL="${SOURCE_DATABASE_URL%%\?*}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/qrdining}"
BACKUP_ENCRYPTION="${BACKUP_ENCRYPTION:-age}"
BACKUP_RETAIN_COPIES="${BACKUP_RETAIN_COPIES:-14}"
BACKUP_REMOTE="${BACKUP_REMOTE:-}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BASE="qrdining-${STAMP}"

log() { printf '%s backup: %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }
die() { local code="$1"; shift; log "ERROR: $*"; exit "$code"; }

mkdir -p "$BACKUP_DIR"
umask 077
WORK="$(mktemp -d "${BACKUP_DIR}/.work-XXXXXX")"
# A dump left behind by a crash is a plaintext database on disk; always remove it.
trap 'rm -rf "$WORK"' EXIT

case "$BACKUP_ENCRYPTION" in
  age)
    command -v age >/dev/null 2>&1 || die 3 "age is not installed"
    : "${BACKUP_AGE_RECIPIENT:?set BACKUP_AGE_RECIPIENT (age public key)}"
    ;;
  openssl)
    command -v openssl >/dev/null 2>&1 || die 3 "openssl is not installed"
    : "${BACKUP_OPENSSL_PASSPHRASE:?set BACKUP_OPENSSL_PASSPHRASE}"
    # The HMAC key is separate from the passphrase on purpose: reusing one secret
    # for encryption and integrity means a single leak defeats both.
    : "${BACKUP_HMAC_KEY:?set BACKUP_HMAC_KEY (32+ random characters)}"
    ;;
  *)
    die 2 "BACKUP_ENCRYPTION must be 'age' or 'openssl'"
    ;;
esac

log "dumping to a temporary file (custom format, level 9)"
pg_dump --dbname "$SOURCE_DATABASE_URL" --format=custom --compress=9 \
        --no-owner --no-privileges --file "$WORK/${BASE}.dump" \
  || die 4 "pg_dump failed"

PLAINTEXT_SHA="$(sha256sum "$WORK/${BASE}.dump" | cut -d' ' -f1)"
log "plaintext sha256 ${PLAINTEXT_SHA}"

case "$BACKUP_ENCRYPTION" in
  age)
    age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" \
        --output "${BACKUP_DIR}/${BASE}.dump.age" "$WORK/${BASE}.dump" \
      || die 5 "age encryption failed"
    ;;
  openssl)
    openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt \
      -pass env:BACKUP_OPENSSL_PASSPHRASE \
      -in "$WORK/${BASE}.dump" -out "${BACKUP_DIR}/${BASE}.dump.enc" \
      || die 5 "openssl encryption failed"
    openssl dgst -sha256 -hmac "$BACKUP_HMAC_KEY" -binary "${BACKUP_DIR}/${BASE}.dump.enc" \
      | base64 > "${BACKUP_DIR}/${BASE}.dump.enc.hmac"
    ;;
esac

# The plaintext never leaves $WORK; the trap removes it when this script exits.
CIPHERTEXT="$(ls "${BACKUP_DIR}/${BASE}".dump.* | grep -v '\.hmac$' | head -n1)"
sha256sum "$CIPHERTEXT" > "${CIPHERTEXT}.sha256"

cat > "${BACKUP_DIR}/${BASE}.manifest.json" <<JSON
{
  "backup": "${BASE}",
  "createdAt": "$(date -u +%FT%TZ)",
  "database": "qrdining",
  "format": "pg_dump/custom",
  "encryption": "${BACKUP_ENCRYPTION}",
  "ciphertext": "$(basename "$CIPHERTEXT")",
  "ciphertextSha256": "$(cut -d' ' -f1 "${CIPHERTEXT}.sha256")",
  "plaintextSha256": "${PLAINTEXT_SHA}",
  "retentionCopies": ${BACKUP_RETAIN_COPIES},
  "offsite": "${BACKUP_REMOTE:-none}"
}
JSON
chmod 0444 "${BACKUP_DIR}/${BASE}".*

if [ -n "$BACKUP_REMOTE" ]; then
  command -v rclone >/dev/null 2>&1 || die 3 "rclone is not installed but BACKUP_REMOTE is set"
  log "uploading to ${BACKUP_REMOTE}"
  # --immutable: an existing object with the same name is never overwritten, so a
  # compromised host cannot replace an old backup with a doctored one.
  rclone copy "${BACKUP_DIR}/${BASE}.manifest.json" \
               "${BACKUP_DIR}/${BASE}".dump.* \
               "${BACKUP_DIR}/${BASE}".dump.*.sha256 \
               "${BACKUP_REMOTE}/${BASE}/" --immutable --s3-no-check-bucket \
    || die 6 "off-site upload failed"
fi

# Local retention: keep the newest N, delete the rest. Off-site history is the
# source of truth; this only bounds the disk in the container.
mapfile -t OLD < <(find "$BACKUP_DIR" -maxdepth 1 -name 'qrdining-*.manifest.json' -printf '%f\n' | sort | head -n "-${BACKUP_RETAIN_COPIES}")
for manifest in "${OLD[@]:-}"; do
  [ -n "$manifest" ] || continue
  copy="${manifest%.manifest.json}"
  log "pruning local copy ${copy}"
  rm -f "${BACKUP_DIR}/${copy}"*
done

# Prometheus textfile metric, if the operator wired one up (node_exporter's
# textfile collector, or a pushgateway). Without it the BackupMissing rule simply
# never fires — the drill in CI is still what proves the backup works.
if [ -n "${BACKUP_PROM_FILE:-}" ]; then
  mkdir -p "$(dirname "$BACKUP_PROM_FILE")"
  cat > "${BACKUP_PROM_FILE}.tmp" <<PROM
# HELP qrdining_backup_last_success_seconds Unix time of the last successful backup
# TYPE qrdining_backup_last_success_seconds gauge
qrdining_backup_last_success_seconds $(date +%s)
# HELP qrdining_backup_bytes Size of the last ciphertext, in bytes
# TYPE qrdining_backup_bytes gauge
qrdining_backup_bytes $(stat -c %s "$CIPHERTEXT")
PROM
  mv "${BACKUP_PROM_FILE}.tmp" "$BACKUP_PROM_FILE"
fi

log "done: ${BASE} (${BACKUP_ENCRYPTION})"
