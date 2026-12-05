# Rollback plan

Three different things get called "rollback". Know which one you are doing.

## 1. Application rollback (most common, ~5 minutes)

The previous image digest is still in the registry, signed and scanned.

```bash
# on the host, with the previous digest recorded in the release receipt
PREV_API=ghcr.io/<owner>/<repo>-api@sha256:...
PREV_WEB=ghcr.io/<owner>/<repo>-web@sha256:...

docker compose -f docker-compose.prod.yml stop api web
docker compose -f docker-compose.prod.yml up -d --no-build \
  --scale api=1 --scale web=1 api web   # after pinning the digests in the compose override
curl -fsS https://$SITE_HOST/api/health/ready
```

If the release included a **backward-compatible** migration (expand → deploy), the
previous version runs happily on the new schema: that is the whole reason for the
rule. If it did not, this is not a rollback — it is a restore.

## 2. Configuration rollback (~2 minutes)

- `.env.production` is versioned outside the repository with a dated copy on the
  host (`/etc/qrdining/env/`), so the previous version is one `cp` away.
- `docker compose up -d api` re-reads it.
- A configuration change that broke boot is visible in the logs as a list of variable
  _names_, never values.

## 3. Data rollback (last resort, 1–2 hours)

Only when data was written wrongly or lost.

1. Stop the API (guests keep their phones; bills stay in the database).
2. Take a snapshot of the **current** state before restoring anything: the bad state
   is evidence, and you may need the payments written after the last backup.
3. Restore the last backup into a **scratch** database first, and inspect it.
4. Restore into production, or replay the specific rows the incident lost (preferred
   when the loss is small — it keeps the payments that happened since).
5. Start the API, verify with `docs/deployment.md §11`, then reconcile the affected
   business day before marking it closed.

Never restore over production without a verified backup file: the restore script
refuses a backup whose hash does not match its manifest, and that refusal is the
feature.

## Decision table

| Situation                       | Do                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------- |
| New release is slow or erroring | application rollback                                                              |
| Config typo / wrong secret      | configuration rollback                                                            |
| Migration fails                 | stop; do not roll back the app into an unmigrated schema — fix forward or restore |
| Wrong bills written by a bug    | application rollback **then** correct the bills individually, never by SQL        |
| Database corrupted or lost      | data rollback + reconcile                                                         |

## After any rollback

- Record: trigger, time, what was restored, what was lost, who decided.
- Open a follow-up: why was the problem not caught by tests, and which test would
  have caught it. The answer becomes a test, not a note.
