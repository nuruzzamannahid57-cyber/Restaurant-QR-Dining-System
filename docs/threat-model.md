# Threat model

The system is a QR dining product: guests' phones on venue Wi-Fi, staff consoles on
the same network, a public API, a payment aggregator, and a restaurant owner who is
not a security engineer. The model is written from _their_ side of the counter.

## Assets

| Asset                          | Why it matters                      | Where it lives                                                  |
| ------------------------------ | ----------------------------------- | --------------------------------------------------------------- |
| Guest session tokens           | access to a table's orders and bill | URL once, `sessionStorage` after; hashed in the database        |
| Staff credentials + TOTP seeds | full console access, money movement | Argon2id hashes; TOTP seeds encrypted with `MFA_ENCRYPTION_KEY` |
| Payment references             | money                               | gateway, `payments` table, settlement reports                   |
| Prize coupons                  | discount budget                     | `coupons`, bound to a session and a bill                        |
| Audit log                      | who did what, tamper-evident        | `AuditLog`, hash-chained                                        |
| Menu images                    | stored files served to guests       | object storage / `uploads`, only after a clean scan             |

## Trust boundaries

1. **Guest phone ⇄ edge** — untrusted device, captive-portal network, TLS only.
2. **Edge ⇄ API** — the only place `X-Forwarded-For` is trusted, from a fixed CIDR.
3. **API ⇄ PostgreSQL / ClamAV** — private network, no published ports.
4. **API ⇄ gateway / SMTP** — outbound only, signature-verified inbound webhooks.
5. **Staff browser ⇄ API** — authenticated, CSRF-protected, step-up for money.

## Threats and controls

| #   | Threat                                          | Controls                                                                                                       | Verified by                                                             |
| --- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| T1  | Guest guesses another table's token or order id | 128-bit tokens, hashed at rest, session scope on every query, 404 (not 403) for another table's order          | `abuse-sweep.e2e-spec.ts` GDPR-01, `orders.e2e-spec.ts` isolation cases |
| T2  | Staff credential stuffing                       | Argon2id, mandatory TOTP, lockout with backoff, per-IP limits, audit of every failure                          | `auth-login.e2e-spec.ts`, `rate-limit.e2e-spec.ts`, HARDEN-07           |
| T3  | Stolen refresh token replayed                   | rotation on use, family revocation on reuse                                                                    | `auth-session.e2e-spec.ts`, `RefreshTokenReuse` alert                   |
| T4  | CSRF from a hostile page                        | double-submit token on every mutation, `SameSite=Strict`, `__Host-` cookie                                     | `CSRF-01` sweep over every staff mutation                               |
| T5  | Forged payment webhook                          | signature verification over the raw body, replay store, re-query of the gateway before settling                | `AGGR-01`, `payments.e2e-spec.ts`                                       |
| T6  | Card testing / payment velocity abuse           | per-address cap off-site; per-device, per-table and room-level ceilings on the venue network                   | `velocity.e2e-spec.ts` VL-02/VL-03                                      |
| T7  | Coupon abuse and win-trading at games           | coupon bound to session + bill, one use, budget atomically consumed, refund reverses                           | `prizes.e2e-spec.ts` PRIZE-01…07                                        |
| T8  | Malware in a menu image                         | re-encode, scan, quarantine, serve only `CLEAN`; fail closed                                                   | `uploads.e2e-spec.ts`, CI job with a live clamd                         |
| T9  | Injection (SQL, XSS, SSTI)                      | parameterised queries only, React escaping, no `dangerouslySetInnerHTML`, templated e-bill without user markup | `INJ-01…03`, lint bans (`no-eval`, no raw SQL)                          |
| T10 | Admin account compromise                        | step-up token for sensitive actions, optional IP allowlist, audit, session revocation                          | `admin.e2e-spec.ts`, `rbac.e2e-spec.ts`                                 |
| T11 | Log tampering / repudiation                     | hash-chained audit, append-only object-lock log archive                                                        | `audit.e2e-spec.ts`, daily chain check (manual, `docs/oncall.md`)       |
| T12 | Data loss                                       | nightly encrypted off-site backups, restore drill in CI                                                        | `backup · restore drill` job                                            |
| T13 | Denial of service at the edge                   | Caddy limits, Cloudflare WAF/rate limits, body caps                                                            | `FLOOD-01`, `deploy/caddy/Caddyfile` review                             |
| T14 | Misconfiguration on deploy                      | boot-time refusal of weak/absent production values                                                             | HARDEN-01…10                                                            |
| T15 | Insider removes evidence                        | app role has no `DELETE` on the audit table; logs are append-only off-site                                     | grants in `deploy/postgres/initdb/01-roles.sh`, `audit.e2e-spec.ts`     |

## Explicitly out of scope

- Physical security of the restaurant (device theft, shoulder-surfing). Mitigated
  operationally: `docs/captive-portal.md`, device lockdown checklist.
- The payment aggregator's internal security — relied on as a trust boundary, with
  signature verification and daily reconciliation as the compensating checks.
- Guest devices themselves (malware, screen recording).

## Residual risks (accepted, with owners)

| Risk                                                | Why accepted                                                                                            | Mitigation                                                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| A guest photographs the QR code and orders remotely | a table token is a physical secret; the venue network + velocity caps make remote ordering unprofitable | velocity limits, waiter confirmation of unusual orders, `launch-blockers.md` item _table-token rotation policy_ |
| Shared staff tablet leaves a session open           | staff token is memory-only, so a reload logs out                                                        | shift-end checklist, 10-minute access token                                                                     |
| Venue Wi-Fi is open                                 | the product is designed for it                                                                          | TLS only, HSTS, no session in the URL after first paint                                                         |
