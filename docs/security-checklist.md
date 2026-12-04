# Security checklist — pre-launch and recurring

Companion to [security.md](security.md). Every line is either an automated gate or a named owner's sign-off. Nothing ships to production with an unchecked **Blocker**.

Legend: 🚫 Blocker · ⚠️ Must be true before go-live · 🔁 Recurring

## 1. Application

| #    | Check                                                                                                                                                                                                                      | Gate      | Status |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------ |
| 1.1  | Every REST route has a guard or an explicit `@Public` marking; authorization matrix test green                                                                                                                             | 🚫 CI     | ☐      |
| 1.2  | IDOR probes on every id-bearing route (guest A cannot read guest B's session/order/bill)                                                                                                                                   | 🚫 CI     | ☐      |
| 1.3  | SQLi/XSS payload corpus passes against every input, including nested add-ons and notes                                                                                                                                     | 🚫 CI     | ☐      |
| 1.4  | `$queryRawUnsafe` / `$executeRawUnsafe` absent; ESLint rule fails the build                                                                                                                                                | 🚫 CI     | ☐      |
| 1.5  | No `exec`, `eval`, dynamic `require`, or user-controlled path/filename                                                                                                                                                     | 🚫 CI     | ☐      |
| 1.6  | CSV/Excel exports escape `= + - @` cells (test with `=cmd\|'/c calc'!A0`)                                                                                                                                                  | ⚠️ CI     | ☐      |
| 1.7  | Email header fields reject CR/LF (test with a newline in the guest's name)                                                                                                                                                 | ⚠️ CI     | ☐      |
| 1.8  | PDF/bill generation escapes guest text                                                                                                                                                                                     | ⚠️ CI     | ☐      |
| 1.9  | CSP ships without `unsafe-inline`/`unsafe-eval`; nonce verified in staging; Trusted Types where supported                                                                                                                  | 🚫 Manual | ☐      |
| 1.10 | `X-Content-Type-Options: nosniff`, `frame-ancestors 'none'`, `Referrer-Policy: same-origin` present                                                                                                                        | ⚠️ Manual | ☐      |
| 1.11 | No `dangerouslySetInnerHTML` in the codebase (or each use DOMPurify-sanitised and reviewed)                                                                                                                                | 🚫 CI     | ☐      |
| 1.12 | CSRF double-submit enforced on cookie-authenticated unsafe methods; forged-token test fails                                                                                                                                | 🚫 CI     | ☐      |
| 1.13 | Rate limits verified: orders, waiter calls, activation, seating requests (2 min/table), seating strike block and its manager override, payments, reviews, games                                                            | ⚠️ CI     | ☐      |
| 1.14 | **Venue traffic never IP-keyed:** 50 tables on one `venueIpRanges` address all seat, one spamming device is blocked alone, zero `IP_ADDRESS` budgets created — [venue-traffic.md](test-cases/venue-traffic.md) V1–V7 green | 🚫 CI     | ☐      |
| 1.15 | `X-Forwarded-For` honoured only from `TRUSTED_PROXY_CIDRS`, walked from the right; forged header from an untrusted peer demotes to off-site (D-26)                                                                         | 🚫 CI     | ☐      |
| 1.16 | `venueIpRanges` changes are audited and validated as CIDRs; an empty list means everything is off-site                                                                                                                     | ⚠️ CI     | ☐      |
| 1.17 | Activation lockout cannot be triggered from a foreign IP (regression test for D-08)                                                                                                                                        | 🚫 CI     | ☐      |
| 1.18 | PIN is single-use, 15-min TTL, never printed, never logged                                                                                                                                                                 | 🚫 Manual | ☐      |

## 2. Authentication & authorization

| #   | Check                                                                                                                                                                                                                                                                                                                                    | Gate           | Status |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------ |
| 2.1 | argon2id params meet the tuned baseline; password min length 12; breached-password check active                                                                                                                                                                                                                                          | 🚫 CI          | ☐      |
| 2.2 | TOTP MFA enrolled for **every** staff account (ADMIN, CASHIER, WAITER, KITCHEN); no account past its `mfaGraceEndsAt` without enrolment; recovery codes generated and stored offline                                                                                                                                                     | 🚫 CI + Manual | ☐      |
| 2.3 | Step-up MFA enforced for price changes, refunds, user management, token/PIN regeneration                                                                                                                                                                                                                                                 | 🚫 CI          | ☐      |
| 2.4 | JWT algorithm pinned; 10-min access expiry; refresh rotation with reuse detection revokes the family                                                                                                                                                                                                                                     | 🚫 CI          | ☐      |
| 2.5 | Password change revokes all sessions; "revoke all" works end to end                                                                                                                                                                                                                                                                      | ⚠️ CI          | ☐      |
| 2.6 | Login throttling keyed on **account+IP pair** first, with a class-aware per-IP ceiling (20/min venue on login and MFA verify, 10/5 min off-site) and per-account lockout + backoff; 8 colleagues on one venue address all succeed, one account's failures lock only it (test V8); generic errors; no user enumeration (timing + wording) | 🚫 CI          | ☐      |
| 2.7 | Cookies are `__Host-` prefixed, `Secure`, `HttpOnly`, `SameSite` correct per role                                                                                                                                                                                                                                                        | ⚠️ Manual      | ☐      |
| 2.8 | Staff "active sessions/device list" shows IP, user agent, last used, with per-device revoke                                                                                                                                                                                                                                              | ⚠️ Manual      | ☐      |

## 3. Payments

| #    | Check                                                                                                | Gate      | Status |
| ---- | ---------------------------------------------------------------------------------------------------- | --------- | ------ |
| 3.1  | No card/wallet data anywhere in DB, logs, analytics or error reports (scrubber test green)           | 🚫 CI     | ☐      |
| 3.2  | Amount/currency/bill always recomputed server-side; tampered amount rejected with `AMOUNT_MISMATCH`  | 🚫 CI     | ☐      |
| 3.3  | Webhook signature verified; server-side re-query performed; `processed_webhook_events` blocks replay | 🚫 CI     | ☐      |
| 3.4  | Timestamp tolerance enforced; source IP allowlist configured where the aggregator publishes it       | ⚠️ Manual | ☐      |
| 3.5  | Race-condition double-pay test passes (two concurrent confirms → one success)                        | 🚫 CI     | ☐      |
| 3.6  | Idempotency keys required on initiate/confirm/refund endpoints                                       | ⚠️ CI     | ☐      |
| 3.7  | Cash TTL sweeper releases the table; late confirmation handled idempotently                          | ⚠️ CI     | ☐      |
| 3.8  | Refund/discount dual control above threshold; reason mandatory; audit entries verified               | 🚫 CI     | ☐      |
| 3.9  | Nightly reconciliation job runs, writes `reconciliation_runs`, alerts on mismatch                    | ⚠️ Manual | ☐      |
| 3.10 | PCI scope documented as SAQ A (hosted checkout only); no card fields in any form                     | 🚫 Manual | ☐      |
| 3.11 | Refund/void runbook written (manual aggregator steps)                                                | ⚠️ Manual | ☐      |

## 4. QR, table and venue

| #   | Check                                                                                        | Gate      | Status |
| --- | -------------------------------------------------------------------------------------------- | --------- | ------ |
| 4.1 | Printed card shows full short domain + restaurant name; QR resolves only to our domain       | 🚫 Manual | ☐      |
| 4.2 | Verified restaurant name/logo/table number rendered before any payment step                  | ⚠️ Manual | ☐      |
| 4.3 | Redirect allowlist (`allowed_payment_hosts`) enforced; no client-supplied redirect accepted  | 🚫 CI     | ☐      |
| 4.4 | Tamper-evident stickers/laminated cards in use; daily QR inspection in the opening checklist | ⚠️ Manual | ☐      |
| 4.5 | Token revoke/regenerate tested — old printed links die immediately                           | ⚠️ Manual | ☐      |
| 4.6 | HSTS preload submitted; `CAA` record published; look-alike domains watched                   | ⚠️ Manual | ☐      |
| 4.7 | Guest WiFi on its own VLAN with client isolation; no route to staff apps, printers, POS      | 🚫 Manual | ☐      |
| 4.8 | Staff devices: kiosk mode, auto-lock, updates on, EDR on any Windows terminal, USB blocked   | ⚠️ Manual | ☐      |

## 5. Uploads

| #   | Check                                                                                      | Gate      | Status |
| --- | ------------------------------------------------------------------------------------------ | --------- | ------ |
| 5.1 | Magic-byte allowlist (JPEG/PNG/WebP only), size cap, SVG rejected                          | 🚫 CI     | ☐      |
| 5.2 | Every image re-encoded server-side; EXIF stripped; random storage key                      | 🚫 CI     | ☐      |
| 5.3 | EICAR test quarantined; `QUARANTINED` assets never served                                  | 🚫 CI     | ☐      |
| 5.4 | Assets served from object storage / cookieless host with `Content-Disposition` + `nosniff` | ⚠️ Manual | ☐      |
| 5.5 | No user-controlled path traversal in upload/download handlers                              | 🚫 CI     | ☐      |

## 6. Supply chain & CI

| #    | Check                                                                                   | Gate      | Status |
| ---- | --------------------------------------------------------------------------------------- | --------- | ------ |
| 6.1  | Lockfile committed; `npm ci` only; `--ignore-scripts` on install                        | 🚫 CI     | ☐      |
| 6.2  | Dependency scan (npm audit + OSV) blocks high/critical                                  | 🚫 CI     | ☐      |
| 6.3  | SAST (CodeQL/Semgrep) blocks high findings                                              | 🚫 CI     | ☐      |
| 6.4  | Secret scan (gitleaks) in CI + pre-commit hook                                          | 🚫 CI     | ☐      |
| 6.5  | Container scan (Trivy) blocks high/critical                                             | 🚫 CI     | ☐      |
| 6.6  | DAST (ZAP baseline) green against staging                                               | ⚠️ CI     | ☐      |
| 6.7  | SBOM (CycloneDX) produced per release and archived                                      | ⚠️ CI     | ☐      |
| 6.8  | GitHub Actions pinned by commit SHA; `GITHUB_TOKEN` least privilege                     | 🚫 Manual | ☐      |
| 6.9  | Signed commits required; `main` protected; review mandatory; 2FA on repo/cloud accounts | 🚫 Manual | ☐      |
| 6.10 | Dependency justification list (`docs/dependencies.md`) current                          | ⚠️ Manual | ☐      |

## 7. Infrastructure

| #   | Check                                                                                      | Gate      | Status |
| --- | ------------------------------------------------------------------------------------------ | --------- | ------ |
| 7.1 | Container: non-root, read-only FS, dropped capabilities, minimal base, multi-stage         | 🚫 Manual | ☐      |
| 7.2 | No secrets in images, git, or `.env` committed; secret store used per environment          | 🚫 CI     | ☐      |
| 7.3 | DB: separate app vs migration roles, no superuser, no DDL at runtime, TLS, private network | 🚫 Manual | ☐      |
| 7.4 | Redis (if used): password + private network only                                           | ⚠️ Manual | ☐      |
| 7.5 | Encryption at rest (DB + backups); off-site, versioned, encrypted backups                  | 🚫 Manual | ☐      |
| 7.6 | Restore rehearsed and timed; RPO/RTO recorded in `deployment.md`                           | 🚫 Manual | ☐      |
| 7.7 | TLS 1.2+ only, HSTS, automatic renewal; WAF/CDN with bot protection in front               | ⚠️ Manual | ☐      |
| 7.8 | Log shipping to append-only off-host store; retention configured                           | ⚠️ Manual | ☐      |
| 7.9 | Audit chain verifier run on production data after seeding                                  | ⚠️ Manual | ☐      |

## 8. Logging, monitoring, response

| #   | Check                                                                           | Gate      | Status |
| --- | ------------------------------------------------------------------------------- | --------- | ------ |
| 8.1 | No secrets/tokens/PINs/card patterns/full emails in logs (automated scrub test) | 🚫 CI     | ☐      |
| 8.2 | `request_id` present on every log line and in error responses                   | ⚠️ CI     | ☐      |
| 8.3 | All alerts in security.md §13 wired to a real destination and test-fired        | 🚫 Manual | ☐      |
| 8.4 | Incident-response runbook written and walked through once                       | 🚫 Manual | ☐      |
| 8.5 | Key-rotation runbook written and rehearsed for JWT + aggregator keys            | ⚠️ Manual | ☐      |
| 8.6 | `security.txt` + vulnerability disclosure policy published                      | ⚠️ Manual | ☐      |
| 8.7 | Breach-notification steps documented (who, when, how, 72-hour clock)            | 🚫 Manual | ☐      |

## 9. Privacy

| #   | Check                                                                                        | Gate      | Status |
| --- | -------------------------------------------------------------------------------------------- | --------- | ------ |
| 9.1 | Email collected only for the e-bill, with consent text and `consent_at` stored               | ⚠️ Manual | ☐      |
| 9.2 | Retention jobs configured and dry-run: `session_retention_days`, `bill_email_retention_days` | ⚠️ Manual | ☐      |
| 9.3 | Export/delete request path tested end to end                                                 | ⚠️ Manual | ☐      |
| 9.4 | Privacy notice on the guest app; staff privacy notice signed                                 | ⚠️ Manual | ☐      |

## 10. Go-live gates

| #    | Gate                                                                                   | Owner    | Status |
| ---- | -------------------------------------------------------------------------------------- | -------- | ------ |
| 10.1 | **Independent penetration test completed and all High/Critical findings fixed**        | external | ☐      |
| 10.2 | All 🚫 items above closed; ⚠️ items have a dated plan                                  | lead     | ☐      |
| 10.3 | Seed/demo data removed or rotated; no default credentials (seed requires explicit env) | lead     | ☐      |
| 10.4 | Rollback plan tested (previous image deploys cleanly)                                  | ops      | ☐      |
| 10.5 | Staff trained: PIN handling, no photographs of the console, phishing/QR awareness      | venue    | ☐      |

## 11. Recurring cadence

| Frequency    | Activity                                                                                             |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| Every commit | secret scan, lint (raw SQL ban), unit tests                                                          |
| Every PR     | SAST, dependency scan, authorization matrix, review                                                  |
| Every build  | container scan, SBOM                                                                                 |
| Weekly       | dependency review (Dependabot), alert triage, backup verification sample                             |
| Monthly      | access review (who is ADMIN/CASHIER), audit chain verification, restore test                         |
| Quarterly    | threat-model review, dependency pruning, key rotation rehearsal, **security review of new features** |
| Annually     | independent penetration test, ASVS re-assessment, privacy/retention policy review                    |

## 12. Vulnerability SLA

| Severity                                     | Fix target                | Notes                                    |
| -------------------------------------------- | ------------------------- | ---------------------------------------- |
| Critical (RCE, auth bypass, payment forgery) | **24 h**                  | hotfix branch, post-mortem within 5 days |
| High                                         | **7 days**                | next scheduled release at most           |
| Medium                                       | **30 days**               |                                          |
| Low                                          | **90 days** or next major |                                          |

A finding that is exploited in the wild overrides the table: mitigate first (feature flag/disable), then fix.

## Appendix — CI scan gates as of step 3

| Gate                    | Tool                                                    | Status       | Notes                                                                                                                               |
| ----------------------- | ------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| SAST                    | CodeQL (`security-extended`)                            | **blocking** | Runs on push, PR and weekly                                                                                                         |
| SAST (second opinion)   | Semgrep `p/owasp-top-ten` + `p/secrets`, ERROR severity | advisory     | Rule packs are fetched from semgrep.dev at run time; a registry outage must not block a release. `.semgrepignore` excludes fixtures |
| Secret scan             | secretlint (pinned devDependency)                       | **blocking** | `npm run secrets:scan`; run it locally before pushing. `gitleaks` remains the recommended pre-commit hook for workstations          |
| Dependency audit + SBOM | `npm audit --omit=dev --audit-level=high`, CycloneDX    | **blocking** | Two transitive overrides keep the audit at zero findings (`docs/dependencies.md`)                                                   |
| Container scan          | Trivy (HIGH/CRITICAL with a fix), via `docker run`      | advisory     | Flip to blocking once the first green run is on record; the image is otherwise exercised by the CI job that boots the API           |
| Dependency review       | GitHub dependency review                                | **removed**  | Requires GitHub Advanced Security on a private repository; the npm audit job is the blocking equivalent                             |
| DAST                    | OWASP ZAP baseline                                      | not yet      | Lands with the first HTTP surface that serves guest traffic (step 4/5)                                                              |

A scan that is advisory must still be looked at: a red advisory job with an unexplained
finding is a stop-ship item under §4 of this checklist.

## CodeQL triage (step 5)

The `security-extended` suite reports findings that are triaged here rather than
silenced silently. Two things changed with this step: the webhook field map and the
`/media/{id}` lookup were tightened (prototype-less maps, a UUID guard before any
path is built, and delivery now looks the row up by storage key and requires
`CLEAN`), and the CodeQL configuration gained **one** exclusion.

| Finding                                           | Where                                                                                  | Verdict                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `js/insufficient-password-hash`                   | `sslcommerz.gateway.ts` (MD5), `breach-check.service.ts` (SHA-1)                       | **Excluded, protocol-mandated.** SSLCommerz specifies MD5 over the sorted IPN fields; HIBP's k-anonymity API is queried by SHA-1 prefix by design. Neither hashes a stored credential: staff passwords are Argon2id, and the signature is never trusted as proof of amount — every settlement is re-confirmed against the validation API. Excluded by id in `.github/codeql/codeql-config.yml`, with spec/test paths ignored. Confirmed absent from the annotations after the change. |
| `js/user-controlled-bypass` on the step-up branch | `auth.service.ts`                                                                      | **Open, false positive.** The user-controlled value is the TOTP _verification result_, which is precisely what the branch must depend on. Needs an inline triage rule or a refactor that keeps the decision visible.                                                                                                                                                                                                                                                                  |
| dynamic property write                            | `common/cookies.ts`, `settings/settings.service.ts`, `payments/payments.controller.ts` | **Hardened, still reported.** The objects are prototype-less and the webhook field map skips `__proto__`/`constructor`/`prototype`, so there is nothing to pollute; CodeQL's data-flow model cannot see the constructor. Needs an inline suppression carrying this reasoning, or a `Map` rewrite.                                                                                                                                                                                     |
| `js/path-injection` on `/media/{id}`              | `uploads.service.ts`                                                                   | **Hardened, still reported.** The id must be a UUID before a path is built, and delivery requires a `CLEAN` row found by storage key; `UP-06` exercises the traversal-shaped inputs. The regex guard is not a barrier CodeQL recognises.                                                                                                                                                                                                                                              |
| temp-file creation                                | `uploads.service.ts`                                                                   | **Open.** The pipeline writes into `UPLOAD_DIR`, not the OS temp dir; the query is following the test helper's `mkdtemp`. Confirm and annotate.                                                                                                                                                                                                                                                                                                                                       |

Net effect: the step-5-specific MD5 finding is gone, the traversal and prototype hazards are
closed in code, and four annotations remain — three of which need an inline triage rule rather
than a code change. They open the step-6 hardening pass; `quality`, `database` and `clamav` are
green, and they are the gates that protect behaviour.
