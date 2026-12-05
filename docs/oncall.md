# On-call: alert routing, escalation and response

One page, written for the person holding the phone at 21:00 on a Friday.

## 1. Routing

| Severity | Meaning                                               | Route                                              | Response              |
| -------- | ----------------------------------------------------- | -------------------------------------------------- | --------------------- |
| `page`   | guests are affected now, or money/security is at risk | phone + SMS to primary, then secondary after 5 min | 15 minutes            |
| `ticket` | degraded, or a control that must be checked today     | chat channel + email                               | next business morning |
| `info`   | recorded only                                         | log archive                                        | quarterly review      |

Primary on-call is the restaurant's technical owner; secondary is the named agency
contact (`docs/launch-blockers.md` records who). Either may declare an incident;
the incident commander is whoever is on the phone first, and they stay until they
hand over explicitly.

## 2. First five minutes of any page

1. `https://$SITE_HOST/api/health/ready` — is the API up and is its database reachable?
2. `https://$SITE_HOST/healthz` — is the web tier up?
3. `docker compose -f docker-compose.prod.yml ps` — which container is unhealthy/restarting?
4. Check the last deploy: `git log -1 --oneline` on the host, and the CI run that produced it.
5. If guests are mid-meal, prefer **restoring service** over finding the cause. Bills and
   payments stay correct because the API is idempotent; a restart during service is
   survivable, a lost bill is not.

## 3. Runbooks

### Failed-login spike

`FailedLoginSpike` — more than 20 failures in 15 minutes.

- Query the audit log for `auth.login_failed` in the window: source IP, user agent, account.
- One account, many addresses → targeted lockout: leave the automatic lock in place, do not
  unlock until the owner has spoken to that staff member.
- Many accounts, one address → credential stuffing: block the address at Cloudflare (WAF
  custom rule), confirm no login succeeded, then check `auth.login_succeeded` from that address.
- Never disable the lockout to "let service continue". Change the staff member's password
  and re-enrol MFA instead.

### Account lockout

`AccountLockouts` — a staff account locked during service.

- Confirm it is a genuine staff member (call the restaurant's floor phone).
- Unlock: Admin → Users → _Unlock_ (this is audited as `auth.account_unlocked`).
- If it happened twice in a week, treat it as a credential problem, not a typo.

### Token replay

`RefreshTokenReuse` — a refresh token was presented twice.

- The session family is already revoked by the API; the user is logged out. Nothing to do
  to contain it.
- Find the device: `auth.refresh_reuse_detected` metadata carries the user agent and IP.
- If the IP is not the venue, assume the device is compromised: rotate that user's password
  and MFA, and review `admin` actions by that user for 30 days.

### Webhook forgery

`WebhookSignatureFailures` — repeated denied requests.

- Confirm the gateway secret matches the SSLCommerz panel _and_ `.env.production`.
  A secret rotation is the usual cause (see `docs/key-rotation.md`).
- If the secret matches and denials continue, the endpoint is being probed: rate-limit and
  block at Cloudflare, keep the endpoint up (the gateway must still be able to reach it).
- Reconcile affected days afterwards: no forged webhook can change a payment without a
  signature, but the attempts should appear in the settlement comparison.

### Gateway errors

`PaymentGatewayErrors` / `PaymentsStuckPending`

- Check SSLCommerz status page and the failing percentage in the dashboard.
- Guests pay at the table: switch the room to **cash-only** in Admin → Settings → Payments
  (audited), and confirm cash at the counter. The bill stays open; nothing is lost.
- When the gateway recovers, do not re-drive pending payments by hand — the reconciliation
  run and the webhook replay handle it, and manual settlement bypasses the ledger.

### Reconciliation mismatch

`ReconciliationMismatch` / `ReconciliationMissing`

- A mismatch means the aggregator's settled total and ours differ for a business date.
- Pull the day's settlement report, compare per-transaction. The report is the source of
  truth for _what was paid_; our ledger is the source of truth for _what was owed_.
- Missing report = nobody downloaded it. The daily owner is named in
  `docs/payments-sandbox.md §6`. Place it in `SETTLEMENT_REPORT_DIR` and rerun.
- Never mark a mismatch resolved without a note naming the transaction and the amount.

### E-bill backlog

`EbillQueueBacklog` / `EbillFailures`

- `qrdining_ebill_queue_backlog` counts e-bills queued more than 15 minutes ago: the
  dispatcher is stalled or SMTP is refusing.
- Check `bill_emails.error`. Auth failures are usually a rotated mailbox password.
- Guests can still get a printed bill; the e-bill retries with backoff and is never dropped.

### ClamAV signatures stale

`ClamavSignaturesStale` — the newest signature database is more than 48 hours old.

- This is almost always egress: the `clamav-egress` network needs the mirrors on 443
  plus DNS, and the host allowlist (`deploy/clamav/egress-allowlist.sh`) must be
  re-run when the mirrors' addresses change.
- Uploads still fail closed, so a stale scanner refuses images rather than accepting
  unscanned ones — the menu keeps working with existing photos.
- Full procedure: `docs/failure-drills.md#runbook-clamav-definitions-stale`.

### API down

`ApiDown`

- `docker compose ps`, then `docker compose logs --tail=200 api`.
- A crash loop on boot is usually a configuration refusal (the API prints variable _names_,
  never values) — compare `.env.production` with `.env.production.example`.
- Roll back rather than debug in service: `docs/rollback.md`.

### Database down

`DatabaseDown`

- `pg_isready`, then disk (`DiskAlmostFull` often fires first).
- Restore only if the volume is lost: `deploy/backup/README.md`. A restart is the first move;
  PostgreSQL recovers from its WAL without help.

### Disk space

`DiskAlmostFull`

- Largest consumers: Docker images (`docker system df`), the local backup volume (14 copies),
  and the Caddy data directory. Prune images; never prune the backup volume.

### Audit chain

Not an alert — a scheduled check, because verifying the hash chain is O(n).

```bash
# weekly, and after any suspected intrusion
curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" https://$SITE_HOST/api/admin/audit/verify
```

A negative result means a row was changed or deleted outside the application. Treat it as
tampering: preserve the disk, notify the owner, follow `docs/incident-response.md`.

## 4. What is _not_ alerted, on purpose

- Individual 4xx/5xx bursts — Cloudflare and the access log see them; paging on them trains
  people to ignore pages.
- Single failed payments — guests mistype, cards decline. The rule fires on a rate.
- Container restarts — the restart policy handles them; see the gap table in
  `deploy/observability/README.md`.

## 5. Handover

At handover, the outgoing on-call states: open incidents, changes made in the last 24 h,
any alert that is silenced and why, and the next scheduled job (reconciliation runs after
closing; backups at 03:00 UTC).
