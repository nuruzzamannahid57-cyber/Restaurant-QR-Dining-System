# Backups: encrypted, versioned, off-site, and rehearsed

The backup job runs nightly inside `docker-compose.prod.yml` (`backup` service) and
is the same script an operator runs by hand. Nothing here needs the application to
be running: `pg_dump` reads the database through the read-only `qrdining_backup`
role.

## What a backup is

| Layer      | Detail                                                                                                                |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| Dump       | `pg_dump --format=custom --compress=9 --no-owner --no-privileges`                                                     |
| Encryption | `age` to an offline recipient (default), or AES-256-CBC + PBKDF2 (600 000 iterations) with a separate HMAC-SHA256 key |
| Integrity  | SHA-256 of the ciphertext (`*.sha256`) **and** of the plaintext, recorded in the manifest                             |
| Manifest   | `qrdining-<UTC>.manifest.json`: timestamp, format, encryption, both hashes, retention, off-site target                |
| Versioning | one immutable directory per backup; off-site upload uses `--immutable`, so an existing object is never overwritten    |
| Off-site   | `rclone copy` to S3-compatible storage. Bucket versioning + object lock are set at the bucket, not by this script     |

Plaintext exists only inside a temporary directory for the duration of the
encryption step and is removed by an `EXIT` trap even when the job crashes.

## Schedule and retention

- **RPO 24 h** (nightly at 03:00 UTC) — the most a completed day's work can lose.
  Payments are reconciled daily, so a same-day loss is re-derivable from the
  aggregator's settlement report.
- **RTO 2 h** — restore of a 5 GB database over the internal network, measured
  dry-run in the restore drill; the drill prints the elapsed time on every run.
- **Retention**: 14 daily copies locally (`BACKUP_RETAIN_COPIES`), 35 daily + 12
  monthly off-site (bucket lifecycle rule). Object lock in governance mode, 35 days.

## Daily drill (automated)

`.github/workflows/ci.yml` job `backup · restore drill (PostgreSQL 16)` runs
`deploy/backup/restore-drill.sh` against a seeded database on every push:

1. take a real backup with a throwaway key;
2. restore it into a scratch database;
3. compare the exact row count of **every** table in both;
4. fail the build on any difference — a drill that only checks `pg_restore` exit
   status would pass on an empty dump.

## Manual runbook

```bash
# take one now
docker compose -f docker-compose.prod.yml exec backup /opt/backup/backup.sh

# list what exists
docker compose -f docker-compose.prod.yml exec backup ls -l /var/backups/qrdining

# restore into a scratch database and look at it before touching production
pg_restore --dbname "$SCRATCH_URL" --no-owner --no-privileges /tmp/qrdining-<stamp>.dump

# real restore: stop the API, restore, start it, then run the smoke checks
docker compose -f docker-compose.prod.yml stop api web
BACKUP_FILE=... TARGET_DATABASE_URL=... /opt/backup/restore.sh
docker compose -f docker-compose.prod.yml up -d
curl -fsS https://$SITE_HOST/api/health/ready
```

Restoring **never** overwrites a backup: the file is opened read-only, verified and
decrypted to a temporary path. A failed hash check aborts before `pg_restore` runs.

## What a bad backup looks like

- `backup: FAILED` in the container log → alert rule `BackupFailed`.
- No manifest with today's date by 05:00 UTC → alert rule `BackupMissing`
  (`deploy/observability/alerts.yml`).
- A drill that differs from the source → the CI job turns red and the change that
  caused it cannot merge.
