#!/usr/bin/env bash
# Restore one backup into a target database.
#
#   BACKUP_FILE=/var/backups/qrdining/qrdining-20260101T030000Z.dump.age \
#   TARGET_DATABASE_URL=postgresql://qrdining_migrate:...@db:5432/qrdining_restored \
#   ./restore.sh
#
# Integrity is checked before a single byte is restored: the ciphertext hash must
# match the manifest, and in openssl mode the HMAC must verify. A backup that fails
# either check is corrupt or was tampered with — restore nothing, page the owner.
set -euo pipefail

: "${BACKUP_FILE:?set BACKUP_FILE to the .dump.age / .dump.enc / .dump file}"
# libpq rejects Prisma's `?schema=public` suffix; strip it before handing any URL
# to psql/pg_dump/pg_restore.
TARGET_DATABASE_URL="${TARGET_DATABASE_URL%%\?*}"
BACKUP_ENCRYPTION="${BACKUP_ENCRYPTION:-age}"
: "${BACKUP_OPENSSL_PASSPHRASE:=}"

log() { printf '%s restore: %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

[ -f "$BACKUP_FILE" ] || die "no such file: $BACKUP_FILE"
MANIFEST="$(ls "${BACKUP_FILE%%.dump.*}.manifest.json" 2>/dev/null || true)"

if [ -n "$MANIFEST" ]; then
  EXPECTED="$(sed -n 's/.*"ciphertextSha256": *"\([a-f0-9]*\)".*/\1/p' "$MANIFEST")"
  ACTUAL="$(sha256sum "$BACKUP_FILE" | cut -d' ' -f1)"
  [ "$EXPECTED" = "$ACTUAL" ] || die "ciphertext hash mismatch (manifest $EXPECTED, file $ACTUAL)"
  log "ciphertext hash verified"
else
  log "WARNING: no manifest beside $BACKUP_FILE — cannot verify the ciphertext hash"
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

case "$BACKUP_FILE" in
  *.age)
    command -v age >/dev/null || die "age is not installed"
    : "${BACKUP_AGE_IDENTITY:?set BACKUP_AGE_IDENTITY (path to the private key)}"
    age --decrypt --identity "$BACKUP_AGE_IDENTITY" --output "$WORK/restore.dump" "$BACKUP_FILE"
    ;;
  *.enc)
    : "${BACKUP_OPENSSL_PASSPHRASE:?set BACKUP_OPENSSL_PASSPHRASE}"
    if [ -f "${BACKUP_FILE}.hmac" ]; then
      : "${BACKUP_HMAC_KEY:?set BACKUP_HMAC_KEY}"
      EXPECTED_HMAC="$(cat "${BACKUP_FILE}.hmac")"
      ACTUAL_HMAC="$(openssl dgst -sha256 -hmac "$BACKUP_HMAC_KEY" -binary "$BACKUP_FILE" | base64)"
      [ "$EXPECTED_HMAC" = "$ACTUAL_HMAC" ] || die "HMAC mismatch — the backup was modified"
      log "HMAC verified"
    else
      die "no .hmac beside $BACKUP_FILE — refusing to restore unauthenticated ciphertext"
    fi
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 \
      -pass env:BACKUP_OPENSSL_PASSPHRASE -in "$BACKUP_FILE" -out "$WORK/restore.dump"
    ;;
  *.dump)
    log "WARNING: restoring an unencrypted dump"
    cp "$BACKUP_FILE" "$WORK/restore.dump"
    ;;
  *)
    die "unrecognised backup file: $BACKUP_FILE"
    ;;
esac

if [ -n "$MANIFEST" ]; then
  EXPECTED_PLAIN="$(sed -n 's/.*"plaintextSha256": *"\([a-f0-9]*\)".*/\1/p' "$MANIFEST")"
  ACTUAL_PLAIN="$(sha256sum "$WORK/restore.dump" | cut -d' ' -f1)"
  [ "$EXPECTED_PLAIN" = "$ACTUAL_PLAIN" ] || die "plaintext hash mismatch — the backup is corrupt"
  log "plaintext hash verified"
fi

log "restoring into the target database"
pg_restore --dbname "$TARGET_DATABASE_URL" --clean --if-exists --no-owner --no-privileges \
           --single-transaction --exit-on-error "$WORK/restore.dump" \
  || die "pg_restore failed"

log "restore complete"
