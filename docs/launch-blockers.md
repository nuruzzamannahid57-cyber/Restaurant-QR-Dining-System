# Launch blockers — work that cannot be done in code

Everything below needs a person, an account, a device or a signature. Status is
**not done** at the time of writing unless stated. The owner column is who can actually
close it.

| #   | Item                                                                                                            | Owner                              | How to verify it is done                                                                                 | Status     |
| --- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------- |
| 1   | **External penetration test** against staging, findings fixed to their SLAs                                     | Technical owner (contracts tester) | Signed report + `docs/pen-test-findings.csv` showing every finding closed or accepted by the owner       | ☐ not done |
| 2   | **SSLCommerz sandbox round-trip**, then live credentials and a live ৳10 test payment refunded the same day      | Owner + technical owner            | Sandbox payment id and live payment id in the go-live notes; reconciliation matches both days            | ☐ not done |
| 3   | **Real e-bill delivery with SPF/DKIM/DMARC passing** from the restaurant's own domain                           | Owner (DNS access)                 | Send to Gmail, Outlook and a Bangladeshi provider; all three show `pass` in the headers; no spam folder  | ☐ not done |
| 4   | **Router / VLAN / captive portal setup** per `docs/captive-portal.md`                                           | Owner's network installer          | The six checks in §6 pass from two guest devices and one staff device                                    | ☐ not done |
| 5   | **Staff device lockdown**: kiosk browser, no personal accounts, screen lock, asset tags                         | Owner                              | Each device's settings photographed and filed; kiosk mode tested for a full shift                        | ☐ not done |
| 6   | **Staff training**: EN + BN guides walked through with every staff member, one practice service                 | Floor lead                         | Signed training sheet per person; one full practice service on stage 1                                   | ☐ not done |
| 7   | **Legal / privacy notice**: what data is stored, for how long, guest rights, e-bill consent wording             | Owner + legal counsel              | Published privacy page linked from the QR landing screen; counsel sign-off on file                       | ☐ not done |
| 8   | **Bank / MFS agreements** for the merchant account, settlement timing and refund path                           | Owner                              | Merchant agreement signed; settlement schedule matches the reconciliation report times                   | ☐ not done |
| 9   | **Load test on production-sized data** (k6 profiles in `loadtest/`)                                             | Technical owner                    | `docs/performance.md` updated with real p95/p99 numbers and thresholds met                               | ☐ not done |
| 10  | **Backup keys held offline** and a first human-driven production restore drill                                  | Technical owner                    | `age` identity stored offline in two places; restore-drill output pasted into the ops log                | ☐ not done |
| 11  | **Cloudflare account, DNS, WAF tuning window** (2 weeks in log mode before blocking)                            | Technical owner                    | Screenshot of the rule set in blocking mode + the tuning notes                                           | ☐ not done |
| 12  | **On-call phone number and escalation contacts** filled into the runbook                                        | Owner                              | `docs/oncall.md` has real names/numbers (kept out of this repo) and a test page arrives                  | ☐ not done |
| 13  | **First CA certificate issued for the real domain** and auto-renewal proven                                     | Technical owner                    | `curl -I` shows the real certificate; one forced renewal performed                                       | ☐ not done |
| 14  | **`security.txt` placeholders replaced** with the real contact and PGP key                                      | Technical owner                    | `https://<domain>/.well-known/security.txt` resolves with no `example.com`                               | ☐ not done |
| 15  | **Printed QR table cards** produced, laminated and mounted per `docs/table-cards.md`                            | Owner                              | A walk of the room: every table has a card matching its number, none damaged                             | ☐ not done |
| 16  | **Cloudflare deployment exercised once** (staging): deploy workflow run, smoke script green                     | Technical owner                    | `scripts/cloudflare/smoke.sh` output pasted into the ops log, every check `ok`, none `skip`              | ☐ not done |
| 17  | **Media durability decided before cutover**: uploaded photos survive a container restart                        | Technical owner                    | Either R2/an object store in front of `/media/:id`, or photos in the database; proven by a restart drill | ☐ not done |
| 18  | **Managed Postgres accepts Cloudflare egress**, TLS enforced                                                    | Technical owner                    | `DATABASE_URL` from the container with `sslmode=require`; the provider's allowlist screenshot filed      | ☐ not done |
| 19  | **ClamAV freshness observable on Cloudflare**: a failing scan check or a stale-signature alert                  | Technical owner                    | Deliberately break a signature check on staging and see the alert arrive                                 | ☐ not done |
| 20  | **Image-transformation cost accepted** (ADR CF-4) or the pre-generated-variant follow-up scheduled              | Owner                              | Written approval of the per-transformation bill, or the follow-up on the roadmap                         | ☐ not done |
| 21  | **DAST job reaches a healthy stack**: it has never produced a ZAP report (fails in "Build and start the stack") | Technical owner                    | A run whose ZAP step executes and whose artifact contains `baseline.json`; the gate then means something | ☐ not done |
| 22  | **Container scheduling policy migrated off the deprecated `default` policy** (ADR CF-13)                        | Technical owner                    | A replacement Container on the `durable_object` policy, with the one-instance rule enforced in code      | ☐ not done |
| 23  | **Playwright e2e suite has no fixture data**: no table token, PIN or menu exists in the memory driver           | Technical owner                    | `npm run test:e2e:web -- --project=chromium` green, then the same command as a `ci.yml` job              | ☐ not done |

## How this list is used

- **Stage 1 of the rollout** (`docs/go-live.md`) may start with items 4, 5, 6 and 15
  open — staff are doing the ordering.
- **Stage 2** (three live tables) requires 3, 7, 8, 13, 14 and 15.
- **Stage 3** (whole room) requires all of them, including the penetration test (1)
  and the load test (9).

Items 16–20 are Cloudflare-shaped: they exist because that deployment is specified
([cloudflare-architecture.md](cloudflare-architecture.md)) but has not been run. **Item 17
is the one that can lose data** — a container's disk is ephemeral, so a deploy can leave
photo rows pointing at files that no longer exist.

Item 1 can be _assisted_ by a self-hosted agent (PentAGI — see
[pen-test-pack.md](pen-test-pack.md) §7) but not replaced by one: an agent's finding is a
lead to reproduce, and the signed report a person writes is what closes the item.

An item may be _accepted_ rather than closed — but only in writing, by the owner, with
the residual risk named. That is how this list stays honest.

> **Step 11 addition, now under #23:** `apps/web/e2e/interactions.spec.ts` (spice ladder,
> add-to-cart, tracker, hold-to-call, split bill, payment confirmation, reduced-motion,
> staff density) is written against a seeded stack and has never been executed. It is part of
> #23, not of the Cloudflare rollout — and not a passing test.
