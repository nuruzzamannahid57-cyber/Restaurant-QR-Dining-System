# Key and secret rotation

Rotation that cannot lose data has an order. Getting the order wrong is how a
rotation becomes an outage.

## JWT_SECRET (staff sessions)

1. Off-peak: write the new value to `.env.production`.
2. `docker compose -f docker-compose.prod.yml up -d api` (rolling restart).
3. Every staff session is now invalid; staff log in again (MFA). Tell the floor lead
   **before** you do it.
4. No invariant is at risk: tokens are stateless and the refresh store rejects the
   old family on reuse.

## MFA_ENCRYPTION_KEY (TOTP seeds)

This is the only key that needs a migration, because existing rows are encrypted
with the old value.

1. Take a backup (`deploy/backup/backup.sh`) and verify it restores in the drill.
2. Re-wrap in place with a small script: decrypt each seed with the old key, encrypt
   with the new one, in one transaction per row, recording the count.
3. Only when the count matches: swap the key in `.env.production`, restart.
4. If any row fails to decrypt, stop and restore the backup — do not "skip" a row.

## Database passwords

1. `ALTER ROLE qrdining_app WITH PASSWORD '<new>'` as the owner role (audited).
2. Update `APP_DB_PASSWORD`, restart `api`. Existing connections keep working until
   they recycle; the new password is used on reconnect.
3. Repeat per role. Never rotate the migration role during a release.

## SSLCommerz credentials

1. Rotate in the aggregator panel first, then in `.env.production`, then restart.
2. Between the two steps, webhooks fail signature verification — that is _safe_
   (they are refused, not accepted), so prefer a quiet period.
3. Confirm: a sandbox payment completes end-to-end, and `payment.settled` appears in
   the audit log.

## SMTP password

Rotate at the provider, update `.env.production`, restart. Queued e-bills retry with
backoff and drain on the next tick.

## Backup keys

- `age` identity: generate a new key pair, re-encrypt **nothing** (old backups stay
  readable with the old identity), add the new recipient, and keep both identities
  offline until the retention window has passed.
- Rotate on staff change, immediately. The public recipient can be rotated without
  touching history.

## Housekeeping

Every rotation is recorded in the operations log: what, when, by whom, and the value
fingerprint (`sha256` prefix) — never the secret. `docs/oncall.md` links here from
the alerts that mean "a rotation probably went wrong".
