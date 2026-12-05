#!/usr/bin/env bash
# Runs backup.sh on a timer inside the compose `backup` service. A failed backup is
# logged loudly and retried at the next interval; it never takes the stack down.
set -uo pipefail
INTERVAL="${BACKUP_INTERVAL_SECONDS:-86400}"
echo "backup loop: every ${INTERVAL}s, encryption=${BACKUP_ENCRYPTION:-age}"
while true; do
  if /opt/backup/backup.sh; then
    echo "backup: ok"
  else
    echo "backup: FAILED (exit $?) — see alert rule BackupMissing"
  fi
  sleep "${INTERVAL}"
done
