# Control → verification traceability

Every control in `docs/security.md` maps to either an automated test or a named
manual check. A control with no row here does not exist as far as this project is
concerned.

Legend: **A** automated (fails the build), **M** manual (someone does it, on a
schedule, and records the result).

## Authentication and sessions

| Control                                             | Kind | Evidence                                                                    |
| --------------------------------------------------- | ---- | --------------------------------------------------------------------------- |
| Argon2id password hashing with production floor     | A    | `auth/password.service.spec.ts`, HARDEN-01/10                               |
| Mandatory TOTP for every staff role                 | A    | `auth-login.e2e-spec.ts`, `admin.e2e-spec.ts`                               |
| Lockout with exponential backoff                    | A    | `auth-lockout` cases in `auth-login.e2e-spec.ts`, `lockout.service.spec.ts` |
| Refresh rotation + replay detection                 | A    | `auth-session.e2e-spec.ts`, `TOKEN-01`                                      |
| Access token TTL 10 min, staff token memory-only    | A    | `auth-session.e2e-spec.ts`, `apps/web/src/lib/staff.tsx` unit tests         |
| Guest token stripped from the URL after first paint | A    | Playwright `security.spec.ts` (CI job `e2e-web`)                            |
| Step-up token for money movement                    | A    | `admin.e2e-spec.ts`, `staff-bill.e2e-spec.ts`                               |

## Authorization

| Control                                           | Kind | Evidence                                                    |
| ------------------------------------------------- | ---- | ----------------------------------------------------------- |
| Deny-by-default matrix, every route declared      | A    | `rbac.e2e-spec.ts` (reflection over registered controllers) |
| No route reachable anonymously that should not be | A    | `abuse-sweep.e2e-spec.ts` IDOR-01 (all staff routes)        |
| No route reachable by a role the matrix excludes  | A    | IDOR-02                                                     |
| Guest sessions cannot reach staff routes          | A    | GUEST-01                                                    |
| Cross-table access answered as "not found"        | A    | GDPR-01                                                     |

## Input handling

| Control                                             | Kind | Evidence                                                   |
| --------------------------------------------------- | ---- | ---------------------------------------------------------- |
| Parameterised queries only                          | A    | lint rule banning raw SQL; `INJ-03`                        |
| No `eval`, no `dangerouslySetInnerHTML`             | A    | `eslint.config.mjs` (bans are errors)                      |
| Hostile payloads in forms never authenticate or 500 | A    | `INJ-01`                                                   |
| Table tokens are matched, not interpreted           | A    | `INJ-02`                                                   |
| E-bill address rejects header injection             | A    | `ABUSE-01`                                                 |
| Uploads re-encoded and scanned; EICAR quarantined   | A    | `uploads.e2e-spec.ts`, CI job `uploads · live ClamAV scan` |

## Money

| Control                               | Kind | Evidence                                                                           |
| ------------------------------------- | ---- | ---------------------------------------------------------------------------------- |
| Integer paisa everywhere              | A    | `money.spec.ts` (API), `money.test.ts` (web)                                       |
| Payment idempotency under concurrency | A    | `RACE-01`                                                                          |
| Webhook signature + replay store      | A    | `AGGR-01`, `payments.e2e-spec.ts`                                                  |
| Coupon cannot double-discount         | A    | `RACE-02`, PRIZE-01…07                                                             |
| Refund reverses the coupon            | A    | `prizes.e2e-spec.ts`                                                               |
| Daily reconciliation, 48 h alert      | A/M  | `step5b.e2e-spec.ts`; alert `ReconciliationMissing`; report download is **manual** |
| Velocity limits by traffic class      | A    | `velocity.e2e-spec.ts` VL-02/VL-03                                                 |

## Transport, headers, edge

| Control                                             | Kind | Evidence                                                                       |
| --------------------------------------------------- | ---- | ------------------------------------------------------------------------------ |
| API security headers incl. CSP `default-src 'none'` | A    | `http-surface.e2e-spec.ts` HTTP-02                                             |
| HSTS on in production                               | A    | HARDEN-10, `http-surface`                                                      |
| Web CSP with nonce + `strict-dynamic`               | A    | Playwright `security.spec.ts`                                                  |
| Body and time limits at the edge                    | M    | `deploy/caddy/Caddyfile` review + `curl` in `docs/deployment.md §11`           |
| Trusted proxy CIDR matches the edge                 | A/M  | HARDEN-04 (required in prod); exact value is a **manual** check on each deploy |
| TLS 1.2+, certificate renewal                       | M    | `CertificateExpiringSoon` alert; `curl -I` check in §11                        |

## Operations

| Control                                     | Kind | Evidence                                                                         |
| ------------------------------------------- | ---- | -------------------------------------------------------------------------------- |
| Boot refuses weak/missing production config | A    | HARDEN-01…10                                                                     |
| Non-root, read-only, dropped capabilities   | M    | `docker-compose.prod.yml` review; `docker inspect` per deploy                    |
| Least-privilege DB roles                    | M    | `deploy/postgres/initdb/01-roles.sh`; verified by running `\du` after first boot |
| Encrypted off-site backup                   | A    | CI job `backup · restore drill`                                                  |
| Restore drill compares every table          | A    | same job                                                                         |
| Tampered backup refused                     | A    | same job (`A tampered backup must be refused`)                                   |
| Alert routing and runbooks                  | M    | `docs/oncall.md`; drill once per quarter                                         |
| Audit chain intact                          | M    | weekly `GET /admin/audit/verify` (`docs/oncall.md#audit-chain`)                  |

## Known manual-only controls (the honest list)

These are **not** automated and are recorded as launch blockers or review items:

1. External penetration test (`docs/launch-blockers.md`).
2. DAST baseline: workflow exists, results reviewed by a human (`docs/dast.md`).
3. Load test on production-sized data (`docs/performance.md`).
4. TLS/certificate and edge-header verification on the real domain.
5. Cloudflare WAF tuning window.
6. Backup keys held offline, and the first production restore drill.
7. Router/VLAN configuration and staff-device lockdown (`docs/captive-portal.md`).
