# Failure drills

Each drill has a _scripted_ form (a test or a runbook command) and a stated
invariant: what must stay true while the component is broken. "It came back up" is
not an invariant.

| Drill                    | Kind               | Invariant                                                                                          | Where                                                                           |
| ------------------------ | ------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Payment gateway outage   | scripted + runbook | no payment is recorded as settled without a verified callback; guests can move to cash             | `DRILL` in `resilience.e2e-spec.ts` (no 5xx on the payment path), runbook below |
| SMTP outage              | scripted           | the bill still closes and the guest can still pay; the e-bill is queued and retried, never dropped | `mail.e2e-spec.ts` (retry/backoff), `EbillQueueBacklog` alert                   |
| Database restart         | scripted           | readiness fails (503) while liveness stays 200, so the proxy stops routing without killing pods    | `DRILL-01`, `resilience.e2e-spec.ts`                                            |
| ClamAV down              | scripted           | uploads fail **closed** (503), ordering, billing and payment are unaffected                        | `DRILL-02`, `uploads-clamav.e2e-spec.ts`                                        |
| Realtime reconnect storm | scripted           | 40 sockets reconnecting at once do not take the HTTP surface down                                  | `FLOOD-01`                                                                      |
| Clock skew               | partly scripted    | a token issued outside its window is refused; the server never trusts a client clock               | `TOKEN-01`; NTP is a launch checklist item, not a code property                 |
| Double-tap on "pay"      | scripted           | ten simultaneous requests with one idempotency key produce exactly one payment                     | `RACE-01`                                                                       |
| Full restore             | scripted           | a real backup restores into a scratch database and every table matches                             | CI job `backup · restore drill`                                                 |

## Runbook: payment gateway outage

1. Confirm: `qrdining_payments_failed_24h` is climbing and SSLCommerz's status page
   agrees. A single failure is a card decline, not an outage.
2. Switch the room to cash: Admin → Settings → Payments → _Cash only_ (audited).
   Bills stay open; the counter confirms cash with a step-up token.
3. When the gateway returns, **do not** re-drive pending payments by hand. The
   webhook replay and the reconciliation run settle them; a manual settlement
   bypasses the ledger and is how a mismatch is created.
4. After the incident: reconcile the affected day before closing it, and record the
   window in the incident notes.

## Runbook: SMTP outage

1. `qrdining_ebill_queue_backlog > 5` → check `bill_emails.error`.
2. Guests still get a bill: the printed/PDF path does not use SMTP.
3. Nothing to retry by hand — the dispatcher backs off and retries; the queue is
   bounded by `MAIL_DAILY_LIMIT`, and a full queue defers to tomorrow rather than
   dropping.
4. If the mailbox password rotated, update `SMTP_PASSWORD`, restart the API, and the
   queue drains on the next tick.

## Runbook: clock skew

1. A skewed clock invalidates JWTs early and makes the audit timestamps lie.
2. Check: `docker exec <api> date -u` against `date -u` on the host and against the
   database (`SELECT now();`).
3. Fix NTP, then restart the API — tokens issued under the skew are already
   rejected; staff log in again. Never extend a TTL to compensate.

## Runbook: ClamAV definitions stale

Symptom: `ClamavSignaturesStale` (age > 48 h) or `ClamavSignaturesAbsent`
(`qrdining_clamav_signatures_present < 3`).

What stays true: uploads still fail **closed** — a file the scanner cannot vet is
refused, and ordering, billing and payment never touch the scanner. So this is a
degradation of the _upload_ path and of detection quality, not an outage.

1. Confirm the age:
   `docker compose -f docker-compose.prod.yml exec clamav freshclam --version` and
   `docker compose -f docker-compose.prod.yml logs --tail=100 clamav | grep -i freshclam`.
2. The usual cause is egress, not ClamAV: the `clamav-egress` network plus the host
   allowlist (`deploy/clamav/egress-allowlist.sh`) must permit
   `database.clamav.net:443` and DNS. Mirrors rotate their addresses — re-run the
   script to re-resolve, then `iptables -S DOCKER-USER | grep qrdining-clamav`.
3. Force an update: `docker compose ... exec clamav freshclam --verbose`.
4. If the mirrors are unreachable from the host at all (venue ISP filtering), fetch
   the three `*.cvd` files from a known-good network, verify their signatures against
   the ClamAV key, and copy them into the `clamav-data` volume, then restart clamav.
5. When the age is back under an hour, the alert clears by itself. Record the window
   in the ops log — a 48-hour gap means two days of uploads were refused with only a
   page to show for it.
