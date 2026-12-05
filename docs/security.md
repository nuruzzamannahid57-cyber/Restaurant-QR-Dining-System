# Security design — threat model, controls, OWASP/ASVS mapping

Target: **OWASP ASVS Level 2**, **OWASP Top 10 (2021)** fully mapped, PCI DSS scope reduced to **SAQ A**.
Status: design for approval · applies to `apps/api`, `apps/web`, `packages/shared`, deployment and venue operations.
Companion docs: [architecture.md](architecture.md) · [decisions.md](decisions.md) (D-01…D-26) · [security-checklist.md](security-checklist.md) · [deployment.md](deployment.md).

Nothing in this document is "planned for later" unless it says so explicitly in §15.

---

## 1. Assets

| #   | Asset                                                 | Where it lives                                                     | Why it matters                                |
| --- | ----------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------- |
| A1  | Guest session bearer (cookie + `?st=` URL token)      | browser, `table_sessions.client_token_hash`                        | grants ordering and payment on an open bill   |
| A2  | Table QR token & seating PIN                          | printed card, `tables.token`, `table_sessions.activation_pin_hash` | gates presence; PIN is single-use per seating |
| A3  | Staff credentials, TOTP seeds, recovery codes         | `users`, `mfa_recovery_codes`                                      | full operational control if compromised       |
| A4  | Staff access/refresh tokens                           | memory + `__Host-` cookies, `refresh_tokens`                       | session hijack → policy bypass                |
| A5  | Bill and payment records                              | `bills`, `payments`, `payment_items`, `refunds`                    | direct financial loss and dispute evidence    |
| A6  | Aggregator credentials (`store_passwd`, signing keys) | platform secret store only                                         | full payment takeover                         |
| A7  | Menu, prices, availability                            | `menu_items`, `categories`, `add_ons`                              | price tampering / revenue loss                |
| A8  | Guest PII — bill email, optional name, review text    | `bill_emails`, `reviews`, `table_sessions`                         | privacy duty, spam vector                     |
| A9  | Uploaded menu images                                  | object storage + `uploads`                                         | malware delivery, defacement                  |
| A10 | Audit trail                                           | `audit_logs` (hash-chained)                                        | non-repudiation for money/menu/user changes   |
| A11 | Game rooms / leaderboard                              | `game_rooms`, `game_players`, `game_moves`                         | fairness, abuse, DoS surface                  |
| A12 | Backups, DB dumps                                     | encrypted off-site storage                                         | total disclosure if leaked                    |
| A13 | Kitchen/waiter/cashier devices                        | venue network                                                      | POS-adjacent fraud                            |

## 2. Trust boundaries

```
B0 browser/device ──TLS──> B1 edge (CDN/WAF, TLS termination)
B1 ──> B2 Next.js (apps/web)        ── server-side fetch ──> B3 NestJS API
B3 ──> B4 PostgreSQL (private net, TLS, least-priv role)
B3 ──> B5 object storage (separate cookieless host)
B3 ──> B6 aggregator (hosted checkout + IPN/webhook)
B3 ──> B7 mail provider (SMTP/Resend)
B1/B3 ──> B8 Socket.IO namespace (same process, separate authz path)
guest WiFi VLAN ──isolated──> B9 staff devices (kiosk)  [no route between the two]
CI/CD ── signed, SHA-pinned actions ──> B10 registry → production images
```

Every boundary crossing is authenticated, authorized and validated; the guest WiFi VLAN has **no** route to B3 admin routes or staff devices (see [deployment.md](deployment.md) §2).

### 2a. B1 → B3 on Cloudflare: the edge assertion

On the compose path, B2→B3 is a trusted proxy hop: the API reads `X-Forwarded-For` only from
`TRUSTED_PROXY_CIDRS` and walks it right-to-left (D-26). On Cloudflare the peer is always a
Worker, so that rule cannot see the guest — and a header the guest can write is not an
identity.

The boundary is therefore an HMAC over the address Cloudflare reported:

```
x-qrdining-edge: v1.<unix-seconds>.<ip>.<hex hmac-sha256 of "v1.<unix-seconds>.<ip>">
```

| Control                                                                      | Implementation                                                                                            | Test                                          |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Signed by the tier that knows the address, verified by the tier that uses it | `apps/web/src/lib/edge-assertion.ts` → `apps/api/src/traffic/edge-assertion.ts`                           | pinned HMAC vector asserted in both suites    |
| Both sides agree on the bytes                                                | one payload function per side, same format                                                                | cross-tier vector (`8f2031…c491`)             |
| Forgery and replay are refused                                               | `timingSafeEqual`, 90 s window, `bad-signature` / `stale`                                                 | `edge-assertion.spec.ts`                      |
| No request is served without one                                             | `EDGE_TRUST_MODE=required` → `403 UNTRUSTED_EDGE` before any handler                                      | `edge-trust.middleware.spec.ts`               |
| Client-supplied forwarding headers never survive                             | deleted in the middleware in every mode; `x-forwarded-for` deleted unless `off`                           | same file                                     |
| The verified address is the one the app uses                                 | `resolveClientIp({assertedIp})` → `source: 'edge'`, `TrafficService.classify`                             | last block of `edge-trust.middleware.spec.ts` |
| The secret cannot be confused with a token secret                            | boot refuses `EDGE_ASSERTION_SECRET` equal to `JWT_SECRET`/`MFA_ENCRYPTION_KEY`, or shorter than 32 chars | `env.schema.ts` validation                    |

What this does **not** do: it does not authenticate Cloudflare. It authenticates _our own
web tier_. The reason a direct request to the API cannot arrive at all is that the API Worker
has no public hostname (`workers_only` bindings — [cloudflare-architecture.md](cloudflare-architecture.md)
ADR CF-2). The assertion is the second lock, not the door.

## 3. Attackers

| ID  | Attacker                | Capability                                                     | Primary goals                                                               |
| --- | ----------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------- |
| T1  | Guest (honest)          | physical presence, own device                                  | — (baseline for usability trade-offs)                                       |
| T2  | Malicious guest         | QR photo from home, scripted requests, own session             | free food, fake orders, DoS the kitchen, scrape menu, forge payment success |
| T3  | Rogue/compromised staff | valid low-privilege login, physical access to a kiosk          | skim cash, void/refund to self, alter prices, exfiltrate guest emails       |
| T4  | Remote attacker         | internet, no credentials                                       | account takeover, payment fraud, ransomware, defacement                     |
| T5  | Supply chain            | compromised npm package, Action, or base image                 | code execution in CI or prod, credential theft                              |
| T6  | Physical/venue          | sticker swap on the table card, shoulder-surfing, device theft | phishing payments, PIN capture, session theft                               |

## 4. STRIDE threat model

Severity: **C**ritical / **H**igh / **M**edium. "Control" points at the enforcing module.

### 4.1 Spoofing

| ID  | Threat                                                            | Sev | Control                                                                                                                                                                    |
| --- | ----------------------------------------------------------------- | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Remote attacker orders using a photographed QR                    | H   | QR = browsing only; `sessions` requires STAFF_OPEN or per-seating PIN (A1/A2)                                                                                              |
| S2  | Replay of a seating PIN at a later seating                        | H   | PIN is single-use + 15-min TTL + bound to `table_session`, never printed (`sessions.service`)                                                                              |
| S3  | Credential stuffing on staff login                                | H   | argon2id, breached-password check, per-account + per-IP throttle, generic errors, MFA (`auth.service`)                                                                     |
| S4  | Session hijack via stolen refresh cookie                          | H   | `__Host-` httpOnly Secure cookie, pinned-alg JWT, rotation + reuse detection revoking the family (`auth.tokens`)                                                           |
| S5  | Forged guest session (`?st=` guessed)                             | H   | 256-bit token, stored hashed, compared in constant time, expires independently (`sessions.guard`)                                                                          |
| S6  | Impersonating an aggregator callback                              | C   | Signature verify + server-side re-query + event-id replay store (`payments.webhooks`)                                                                                      |
| S7  | Staff sharing one login (no accountability)                       | M   | Per-user accounts, MFA, device list, audit actor recorded (`auth`, `audit`)                                                                                                |
| S8  | Phishing page cloning the menu ("scan here to pay")               | H   | Verified-name header before payment, own-domain-only payment, look-alike domain watch (`web/verified-header`)                                                              |
| S9  | Forged client address (`X-Forwarded-For`) to earn venue treatment | H   | Header honoured only from `TRUSTED_PROXY_CIDRS`, walked from the right, `trustedProxyHops` bounded; spoofing only demotes a request to the stricter off-site branch (D-26) |

### 4.2 Tampering

| ID   | Threat                                         | Sev | Control                                                                                                |
| ---- | ---------------------------------------------- | --- | ------------------------------------------------------------------------------------------------------ |
| T-1  | Client sends its own price/amount/total        | C   | Server recomputes from `order_items`; mismatch → `AMOUNT_MISMATCH` + anomaly log (`billing.service`)   |
| T-2  | Guest edits bill, split shares, or tips        | H   | All derived server-side from DB within `SERIALIZABLE`/`FOR UPDATE` transaction (`billing`, `payments`) |
| T-3  | Mass-assignment to escalate `role`/`is_active` | H   | DTO whitelists with `forbidNonWhitelisted`; explicit field mapping (`common/zod`, DTOs)                |
| T-4  | Price/availability change in transit (MITM)    | H   | HSTS + TLS 1.2+ only, no mixed content (CSP)                                                           |
| T-5  | SQL/NoSQL injection                            | C   | Prisma parameterized only; raw SQL banned and allowlisted (`common/db-raw`, ESLint rule)               |
| T-6  | Stored XSS via review/name/note                | H   | Text-only rendering, CSP nonce, Trusted Types, no `dangerouslySetInnerHTML` (`web/`, CSP layer)        |
| T-7  | CSV/Excel formula injection in exports         | M   | Cells starting `= + - @ \t \r` prefixed with `'` (`analytics/export`)                                  |
| T-8  | Email header injection via name/email          | M   | CR/LF stripped and length-capped on every header field (`mail/transport`)                              |
| T-9  | Malicious image (polyglot/EXIF payload)        | H   | Magic-byte allowlist, re-encode, strip EXIF, random name, no SVG, ClamAV (`uploads`)                   |
| T-10 | Tampering with audit history to hide fraud     | H   | Hash chain (`prev_hash` + ordered `seq`), verifier endpoint, append-only grant for app role (`audit`)  |
| T-11 | Game move forgery / client-authoritative state | M   | Server validates every move against room `state`; moves stored (`games.engine`)                        |
| T-12 | Sticker swap on table card (phishing QR)       | H   | Full domain + restaurant name printed, verified header, instant token revoke, void stickers (D-14)     |
| T-13 | Double-pay / partial-split abuse               | C   | Row locks, idempotency keys, `amount_paid >= total` close condition (`payments`)                       |

### 4.3 Repudiation

| ID  | Threat                               | Sev | Control                                                                                                 |
| --- | ------------------------------------ | --- | ------------------------------------------------------------------------------------------------------- |
| R1  | Staff denies a cash confirmation     | H   | `payments.confirmed_by_id` + step-up flag + hash-chained audit with actor/IP (`payments.cash`, `audit`) |
| R2  | Staff denies a discount/void/refund  | H   | Reason required, second approver above threshold, audit before/after (`billing.discounts`, `refunds`)   |
| R3  | Guest denies ordering (dispute)      | M   | `order_status_events` + session/table binding + timestamps                                              |
| R4  | Admin denies a settings/price change | M   | Audit entry with actor, before/after, request id                                                        |

### 4.4 Information disclosure

| ID  | Threat                                                    | Sev | Control                                                                                                               |
| --- | --------------------------------------------------------- | --- | --------------------------------------------------------------------------------------------------------------------- |
| I1  | IDOR: read another session's bill/order by guessing an id | C   | Every guest query scoped by server-side `session_id`+`table_id`; ids never trusted from client (`common/scope.guard`) |
| I2  | Staff of one role reading another role's data             | H   | RBAC + policy layer, deny by default; analytics/moderation/staff-ratings admin-only                                   |
| I3  | Card/wallet data leaking into logs or error trackers      | C   | Hosted checkout only (no card data exists); log scrubber + PAN-pattern test (`security/log-scrubber`)                 |
| I4  | Tokens/PINs/emails in logs                                | H   | Structured logger redaction allowlist; tests assert absence (`security/logger`)                                       |
| I5  | Error stack traces in production                          | M   | Generic error envelope + `request_id`; details only server-side                                                       |
| I6  | Menu scraping / competitive intel                         | L   | Rate limits; accepted residual risk (§15)                                                                             |
| I7  | Backup theft                                              | C   | Encrypted at rest, KMS-managed keys, access-logged                                                                    |
| I8  | `?st=` token leaking via Referer                          | M   | `Referrer-Policy: same-origin`, no third-party embeds on guest routes, `noindex`                                      |
| I9  | Guest PII over-retention                                  | M   | `session_retention_days` / `bill_email_retention_days` + anonymisation job (D-17)                                     |

### 4.5 Denial of service

| ID  | Threat                                                               | Sev | Control                                                                                                                                                                                                                             |
| --- | -------------------------------------------------------------------- | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Order/waiter-call flooding                                           | H   | Per-session and per-IP limits, max 3 open calls, one call per reason per 60 s                                                                                                                                                       |
| D2  | Activation brute force + lockout abuse against real guests           | H   | Per-IP ceiling + backoff; table lock only from an associated IP, capped at 5 min, one-tap clear (D-08)                                                                                                                              |
| D3  | Payment retry storm                                                  | M   | `max_payment_attempts_per_session`, velocity limits, TTL sweeper                                                                                                                                                                    |
| D4  | Unbounded analytics query                                            | M   | Date-range cap, pagination cap, query cost limit, admin-only                                                                                                                                                                        |
| D5  | Socket flood / oversized payload                                     | M   | `maxHttpBufferSize`, per-socket event budgets, disconnect on abuse                                                                                                                                                                  |
| D6  | L7 DDoS                                                              | H   | CDN/WAF in front, bot protection, per-IP edge limits (`deployment.md`)                                                                                                                                                              |
| D7  | Kitchen DoS via a single huge order                                  | M   | Max items per order, rounds/hour cap, KDS is server-paced                                                                                                                                                                           |
| D8  | Games abuse (room spam)                                              | L   | 3 rooms/table, idle sweep, per-socket move limits                                                                                                                                                                                   |
| D9  | Seating-request spam / fake "I'm seated" alerts                      | M   | One request per 2 min per table, 10-min auto-expiry, configurable strike budget (D-24), standing visible to staff, approvals staff-audited (D-23); blocks never affect other guests at the table                                    |
| D10 | One abusive device on the venue WiFi throttling the whole restaurant | H   | Venue traffic is never IP-keyed: seating budgets, activation lockout and IP throttles are keyed by `tableId` + device/session for addresses inside `venueIpRanges` (D-25). Regression test: 50 tables, one address, zero IP budgets |

### 4.6 Elevation of privilege

| ID  | Threat                                                | Sev | Control                                                                                   |
| --- | ----------------------------------------------------- | --- | ----------------------------------------------------------------------------------------- |
| E1  | Missing guard on a new route                          | C   | Deny-by-default global guard; CI authorization matrix fails on any unguarded route (D-19) |
| E2  | WAITER performing CASHIER/ADMIN actions               | H   | Explicit `@Roles` + policy checks per action; negative tests in the matrix                |
| E3  | Guest calling staff-only endpoints (realtime or REST) | H   | Separate authz path for guest vs staff; room join authorization server-side               |
| E4  | Privilege escalation via user CRUD (set own role)     | C   | Role changes admin-only + MFA step-up + audit + self-demotion guard                       |
| E5  | Compromised dependency executing in CI                | C   | npm ci, `--ignore-scripts`, pinned SHAs, provenance, SBOM, secrets scoped per-job (D-18)  |
| E6  | Container escape / root in container                  | H   | Non-root, read-only FS, dropped caps, no docker socket (D-20)                             |
| E7  | DB superuser misuse from the app                      | H   | Separate app/migration roles; no DDL at runtime; RLS as layer 2                           |

## 5. OWASP Top 10 (2021) mapping

| OWASP                                  | Risk                                              | Controls                                                                                                                                                                                                                                                                                                                                                                                      | Enforced in                                                                                                                       |
| -------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **A01** Broken Access Control          | IDOR, privilege escalation, missing guards        | Deny-by-default guard + policy layer; guest queries scoped by server-side session; role matrix tested in CI; admin IP allowlist option; optional Postgres RLS                                                                                                                                                                                                                                 | `common/guards/rbac.guard.ts`, `common/policy/*`, `apps/api/test/authz-matrix.spec.ts`, `apps/web/middleware.ts`                  |
| **A02** Cryptographic Failures         | weak passwords, plaintext secrets, weak TLS       | argon2id (m=64MiB, t=3, p=1) for passwords/PINs/recovery codes; TOTP seeds envelope-encrypted; hashed session/refresh tokens (SHA-256, token is high-entropy); TLS 1.2+; HSTS preload; DB TLS                                                                                                                                                                                                 | `auth/password.service.ts`, `security/crypto.ts`, `deployment/nginx.conf`                                                         |
| **A03** Injection                      | SQLi, XSS, command, template, CSV, header         | Prisma parameterized only + banned raw helpers; zod/class-validator whitelists; no `exec`/`eval`/dynamic `require`; React text rendering + CSP nonce + Trusted Types; CSV escaping; CR/LF stripping                                                                                                                                                                                           | `common/validation`, `.eslintrc` (`no-restricted-syntax`), `web/components/*`, `analytics/export.service.ts`, `mail/transport.ts` |
| **A04** Insecure Design                | weak flows, no limits, trust in client            | Server-authoritative money & game state; per-seating single-use PIN; cash TTL; split allocation locks; abuse budgets; this threat model reviewed per release                                                                                                                                                                                                                                  | `billing/`, `payments/`, `games/`, `sessions/`                                                                                    |
| **A05** Security Misconfiguration      | permissive CORS, verbose errors, default creds    | Helmet + explicit CSP; strict CORS allowlist; generic errors with `request_id`; no default accounts (seed requires explicit env); `frame-ancestors 'none'`; `nosniff`; read-only container FS                                                                                                                                                                                                 | `main.ts`, `security/headers.ts`, `Dockerfile`, `seed.ts`                                                                         |
| **A06** Vulnerable Components          | outdated deps, typosquats                         | Lockfile + `npm ci`; exact pins; `npm audit` + OSV-Scanner blocking high/critical; Dependabot with review; SBOM (CycloneDX); minimal dependency policy                                                                                                                                                                                                                                        | CI `security.yml`, `docs/security.md` §11                                                                                         |
| **A07** Identification & Auth Failures | brute force, no MFA, fixation                     | Login throttling keyed on **account+IP pair** (one account's failures can't throttle a colleague), class-aware per-IP ceiling, per-account lockout with exponential backoff; TOTP MFA for **every** staff role with a bounded first-enrolment grace; step-up for sensitive actions; rotating refresh with reuse detection; revoke-all on password change; generic errors; no user enumeration | `auth/*`, `auth/throttle.ts`, `security/mfa.guard.ts`                                                                             |
| **A08** Software & Data Integrity      | supply chain, unsigned artifacts, webhook forgery | Signed commits, protected `main`, SHA-pinned Actions, provenance check, SBOM; webhook signature + re-query + replay store; images scanned (Trivy)                                                                                                                                                                                                                                             | `.github/workflows/*`, `payments/webhook.verifier.ts`                                                                             |
| **A09** Logging & Monitoring Failures  | no trail, noisy secrets                           | Hash-chained audit log; structured logs with `request_id`; scrubber; alerts for the events in §13; incident runbook                                                                                                                                                                                                                                                                           | `audit/`, `security/logger.ts`, `docs/security.md` §13                                                                            |
| **A10** SSRF                           | server-side fetch to attacker URLs                | No user-supplied URLs are fetched. Image ingestion reads only uploaded bytes; webhook validation calls a **fixed, allowlisted** aggregator host from config, never from the request; redirect targets are an allowlist                                                                                                                                                                        | `payments/adapters/*`, `uploads/image.processor.ts`                                                                               |

## 6. ASVS Level 2 mapping (chapter level)

| ASVS chapter                | Requirement summary                                 | Status | Enforced in / note                                                                            |
| --------------------------- | --------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------- |
| V1 Architecture             | threat model, secure defaults, segmentation         | ✅     | this doc; `deployment.md` VLAN split                                                          |
| V2 Authentication           | password policy, MFA, anti-brute-force              | ✅     | argon2id, 12-char min, breach check, TOTP MFA, throttling                                     |
| V3 Session Management       | secure cookies, rotation, timeout, logout-all       | ✅     | `__Host-` cookies, 10-min access, rotating refresh + reuse detection, device list, revoke-all |
| V4 Access Control           | deny by default, least privilege, no IDOR           | ✅     | RBAC guard + policy layer + CI matrix + optional RLS                                          |
| V5 Validation & Encoding    | input validation, output encoding, injection        | ✅     | zod/class-validator, Prisma, CSP/Trusted Types, React escaping                                |
| V6 Cryptography             | approved algorithms, key management                 | ✅     | argon2id, SHA-256 for tokens, AES-GCM envelope for TOTP seeds, KMS-managed keys               |
| V7 Error Handling & Logging | no leakage, audit, integrity                        | ✅     | generic envelopes, scrubber, hash-chained audit, alerts                                       |
| V8 Data Protection          | sensitivity classification, retention, minimisation | ✅     | PII inventory (§7), retention settings, anonymisation job                                     |
| V9 Communication            | TLS everywhere, HSTS                                | ✅     | TLS 1.2+, HSTS preload, DB TLS, internal TLS                                                  |
| V10 Malicious Code          | integrity, no backdoors, uploads                    | ✅     | SBOM, signed commits, SHA-pinned actions, ClamAV quarantine                                   |
| V11 Business Logic          | anti-automation, correct flows, limits              | ✅     | amount recompute, TTLs, attempt caps, high-value flows (§8)                                   |
| V12 Files & Resources       | upload limits, no path traversal                    | ✅     | magic bytes, size caps, re-encode, random keys, object storage                                |
| V13 API & Web Service       | REST authz, method allowlist, schema validation     | ✅     | per-route guards, 405 on unexpected verbs, zod-validated bodies                               |
| V14 Configuration           | hardened defaults, dependency hygiene               | ✅     | Docker hardening, Trivy, secret scanning                                                      |

**Deviations from L2 (explicit, with reason):**

| Item                                | Deviation                                             | Reason                                                                                                                       |
| ----------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| V2.2 (password reset via email)     | not implemented — admin-initiated reset only          | No guest accounts; staff count is small, an email reset loop adds a phishing surface for little gain                         |
| V2.8 / V3.7 (CAPTCHA)               | replaced by per-IP attempt caps + exponential backoff | A proof-of-work/CAPTCHA on a 1-in-10⁶, single-use, 15-minute PIN adds no realistic protection and hurts a seated guest on 3G |
| V6.4 (HSM)                          | KMS-managed keys, no dedicated HSM                    | Proportional for a single-venue deployment                                                                                   |
| V10.3 (malware scan of all uploads) | images only, which is the only upload type            | No document uploads exist                                                                                                    |

## 7. Data classification & retention

| Class       | Data                                                   | Storage                                        | Retention                                                        | Protection                                        |
| ----------- | ------------------------------------------------------ | ---------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------- |
| Secret      | password/TOTP seeds, aggregator keys, JWT signing keys | env/secret store, `users.mfa_secret_encrypted` | until rotation                                                   | AES-GCM envelope, never logged, rotation runbook  |
| Sensitive   | session tokens, PIN hashes, refresh tokens             | hashed only                                    | TTL-bound                                                        | argon2id / SHA-256, single use                    |
| Personal    | bill email, guest name, review text, staff phone       | DB                                             | `bill_email_retention_days` (365), `session_retention_days` (90) | minimised, anonymisable, export/delete on request |
| Financial   | bills, payments, refunds, reconciliation               | DB                                             | 7 years (accounting)                                             | audit trail, no card data                         |
| Operational | order/table logs, activation attempts (hashed IP)      | DB                                             | 90 days                                                          | HMAC'd IPs, no raw IPs in analytics               |
| Public      | menu content, published reviews                        | DB + CDN                                       | indefinite                                                       | moderated                                         |

## 8. High-value flows (business-logic controls)

**Payment:** session-scoped authorization → server-computed amount → idempotency key → `Payment(INITIATED)` with TTL → hosted checkout on our domain redirect → signed webhook + re-query + replay store + amount/currency/bill match → `FOR UPDATE` bill transaction → `amount_paid >= total` → close session, release table. Attempts capped, mismatches alerted.

**Discount/void/refund:** admin role → MFA step-up → reason required → dual control above `dual_control_refund_threshold` → hash-chained audit → nightly reconciliation picks up any drift.

**Sensitive admin actions requiring step-up MFA:** price and menu changes, refunds/voids/discounts, user creation/role change/deactivation, table token or PIN regeneration, settings changes (VAT/service charge, WiFi credentials), audit-log export.

**Cash:** guest initiates (TTL 10 min, 3 taps/10 min) → waiter/cashier alerted → **authenticated staff** confirms (audited, `confirmed_by_id`) → above `large_cash_mfa_threshold` requires step-up MFA → timeout cancels and releases the table.

## 9. Privacy

- **Minimisation:** no guest account, no phone requirement, email only captured when the guest asks for an e-bill, name optional.
- **Consent:** the e-bill form states what the email is used for and stores `bill_emails.consent_at`; no marketing reuse, ever.
- **Rights:** export/delete endpoint for a given email or session (admin + guest-initiated link); anonymisation job nulls `reviews.comment/customer_name`, `bill_emails.email`, `table_sessions.device_fingerprint`, sets `anonymized_at`.
- **Local law:** the deployment targets Bangladesh (DSA 2023 / SPDI norms as applicable). Retention and disclosure policy written per venue; the operator is the data controller, and breach notification follows §13.
- **Analytics:** aggregated only; no cross-session visitor identifiers; hashed IPs retained ≤ 90 days.

## 10. Realtime (Socket.IO)

Covered as threats E3/D5/T-11. Implementation rules: auth on connect, server-side room authorization, strict origin, payload cap, per-event limits, zod-validated payloads, no client-trusted game state, disconnect-and-ban on abuse.

## 11. Supply chain

- Lockfile committed; **`npm ci` only** in CI and images; `--ignore-scripts` unless a package is reviewed and allowlisted; exact version pinning; each dependency justified in `docs/dependencies.md`.
- CI blocks on **high/critical** from `npm audit` + OSV-Scanner; **Trivy** for images; **CodeQL** + Semgrep SAST; **gitleaks** secret scan (also as a pre-commit hook); **CycloneDX** SBOM per release; provenance verification for packages that publish attestations.
- Repo: signed commits required, protected `main`, mandatory review, 2FA for maintainers, SHA-pinned Actions, least-privilege `GITHUB_TOKEN` (contents: read by default), no long-lived cloud keys (OIDC where available).

## 12. QR tampering (sticker swap)

- Printed card shows the **full short domain** (e.g. `qr.bhojondine.com`) and the restaurant name in plain text, not just a QR.
- The guest page header renders a **verified** restaurant name, logo and table number before any payment step, sourced server-side.
- Payment happens only on our domain; redirects restricted to `allowed_payment_hosts`; **no redirect URL from the client is ever accepted** (open-redirect protection).
- Cards are laminated/void-stickered; the opening checklist includes a QR inspection; `tables.token` can be revoked/regenerated instantly, invalidating every printed copy.
- HSTS preload, `CAA` record for the domain, look-alike-domain watch, and a `security.txt` contact for reporting clones.

## 13. Logging, monitoring, incident response

**Logs:** structured JSON, `request_id` on every line, propagated into the client error envelope. Redaction allowlist: passwords, PINs, `?st=`, cookies, `Authorization`, TOTP codes, emails (hashed), aggregator secrets, card-like digit runs. A **scrubber test** fails CI if a PAN-like pattern, token or PIN appears in log output.

**Alerts (page or ticket):**

| Alert                                | Trigger                                         | Severity |
| ------------------------------------ | ----------------------------------------------- | -------- |
| Failed-login spike                   | >10/5 min per account or >50/5 min per IP       | High     |
| Activation lockout / PIN brute force | >20 `WRONG_PIN`/hour per IP, any table lock     | High     |
| Webhook signature failure            | any `INVALID_SIGNATURE`                         | Critical |
| Replayed webhook                     | duplicate `(provider, event_id)`                | Medium   |
| Reconciliation mismatch              | any `mismatch_count > 0`                        | Critical |
| New admin / role change              | any `user.role_changed`, `user.created` (ADMIN) | High     |
| Price/discount anomaly               | price delta > 20%, discount > threshold         | High     |
| Audit chain break                    | verifier mismatch                               | Critical |
| Payment failure rate                 | >20% over 15 min                                | High     |
| Upload quarantine hit                | any `QUARANTINED`                               | High     |

**Runbooks (to be written in `docs/runbooks/`, tracked in the checklist):** incident response (detect → contain → eradicate → recover → post-mortem), key rotation (JWT signing, aggregator keys, DB creds, TOTP seeds), breach notification (72-hour regulator/affected-party obligations, data-minimised messaging), ransomware/backup-restore.

**Disclosure policy:** `/.well-known/security.txt` with contact and SLA; researchers get a stated response window; no legal action for good-faith research.

## 14. Security testing

Automated in CI: SAST (CodeQL/Semgrep), secret scan (gitleaks), dependency scan (npm audit + OSV), container scan (Trivy), DAST baseline (OWASP ZAP) against the staging deployment, and the authorization-matrix test that **fails the build** if any route lacks a guard.

Required test suites: authorization matrix (role × endpoint × ownership), IDOR probes on every id-bearing route, SQLi/XSS payload corpus against every input, CSRF, rate-limit and lockout behaviour, webhook forgery/replay/amount-tamper, race-condition double-pay, EICAR upload, log-scrub. Details and exit criteria in [security-checklist.md](security-checklist.md).

**Venue-traffic invariants (blocking, `@security`).** Specified in [test-cases/venue-traffic.md](test-cases/venue-traffic.md) and required before launch:

| ID  | Assertion                                                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1  | 50 distinct tables on one venue address all create seating requests — **zero** `IP_ADDRESS` budget rows exist                                                                             |
| V2  | A device that burns its strikes at one table is blocked; the other 49 tables on the same address are unaffected                                                                           |
| V3  | Off-site requests keep per-IP keying and cannot dodge a block by rotating `X-Device-Id`                                                                                                   |
| V4  | Venue requests rank above older off-site ones and off-site rows are labelled                                                                                                              |
| V5  | A forged `X-Forwarded-For` from an untrusted peer is ignored and never yields venue treatment                                                                                             |
| V6  | Activation lockout follows the same keying rules (device+table in-venue, per-IP off-site)                                                                                                 |
| V7  | Throttle bypass applies only to venue traffic; off-site still hits 429 with `Retry-After`                                                                                                 |
| V8  | Eight staff sign in from one venue address; six bad passwords lock **one** account, whose lock still applies from another IP                                                              |
| V9  | TOTP mandatory for all four roles: password-only login returns a challenge, not a token; grace window bounded and fails closed at 403 `MFA_ENROLMENT_REQUIRED`; TOTP step replay rejected |

## 15. Residual risks (cannot be fully closed)

1. **QR sticker swap / phishing clone.** The full domain on the card, a verified-name header and look-alike monitoring reduce it, but a determined attacker who physically replaces a sticker can still send a guest to a convincing clone. Only guest vigilance and swift token revocation help; there is no technical way to authenticate a printed sticker.
2. **PIN read aloud or written on a slip.** A 6-digit code shown on a staff screen can be overheard and used within its 15-minute window by someone else. Bounded by single-use + TTL + session binding; the exposure is one seating.
3. **Malicious guest with physical presence.** An honest-looking guest can open a session, order and walk out. This is a commercial risk (cash-in-hand trade), not a technical one; velocity limits and floor monitoring are the mitigations.
4. **Rogue cashier colluding with a guest.** Cash voids and fake discounts are invisible to the system once cash leaves the drawer; dual control and reconciliation catch duplications, not collusion.
5. **Staff device compromise.** A keylogger or a stolen unlocked kiosk defeats MFA. MDM/kiosk mode, screen lock and EDR reduce it; nothing removes it.
6. **Aggregator-side fraud/chargebacks.** We verify callbacks, but a dispute can still be raised; refunds are manual (v1), so disputes are handled operationally.
7. **Supply-chain zero-days.** Scanning, pinning and SBOMs reduce exposure; a compromised transitive dependency with no advisory yet cannot be detected pre-emptively.
8. **Email deliverability and spoofing of our domain.** SPF/DKIM/DMARC are configured, but guest inboxes may still misclassify or an attacker may use a look-alike sender domain.
9. **Logs on a compromised host.** Hash-chained audit protects _integrity of the chain_; an attacker with root can delete the whole file. Off-host shipping (append-only) is required in deployment and is the mitigation, not a guarantee.
10. **Denial of service below the WAF.** Origin-level floods that resemble legitimate traffic can still degrade the service; the WAF/CDN and per-IP limits raise the cost, they don't eliminate it.
11. **`?st=` token in a shared URL.** A guest forwarding their session link lets someone else order on their bill; cleared on close, and the exposure is one open tab.
12. **Uploaded media on Cloudflare.** A container's writable disk is ephemeral, so a scan
    stored on the filesystem outlives neither a deploy nor a sleep while its database row
    survives. Launch blocker #17 names the fix (object storage or the database); until then
    the compose path's named volume is the only durable location for a photo.
13. **One container, one availability domain (Cloudflare).** Socket.IO holds rooms in
    process memory, so a second instance would split the realtime layer; the deployment runs
    exactly one and accepts that a container crash is a short outage
    ([cloudflare-architecture.md](cloudflare-architecture.md) ADR CF-8).
14. **In-memory rate limits reset on restart (Cloudflare).** A deploy, an OOM or a sleep
    clears the counters (D-38). Cloudflare's own rate-limit rules cover the flood case and do
    not reset; a targeted per-account attempt gets a fresh window after a restart.
15. **Insider abuse of read access.** Waiters can see table history by design; the audit trail records access to sensitive admin views, but broad read access to non-financial data is accepted for operations.

## 16. Where each control lands (implementation map)

The right-hand column is the file that _enforces_ the control today, so a reviewer can go from
"B4 says argon2id" to the line that runs it. Everything listed as **step 3** exists and is
covered by a test; later steps are marked with their build step.

| Requirement                                                                                    | Enforced in                                                                                                                                                                            | Test that proves it                                                            |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **B1** parameterized queries only, no raw SQL escape hatch                                     | `database/db.port.ts` (the only persistence surface), `database/prisma.db.ts`; `eslint.config.mjs` bans `$queryRawUnsafe`/`$executeRawUnsafe`, `eval`, `new Function`, `child_process` | `eslint .` in CI; `prisma.db.ts` has no query-string API                       |
| **B1** unknown-key rejection                                                                   | `common/zod.pipe.ts` (`ZodBody`, strict schemas), `config/env.schema.ts`                                                                                                               | `admin.e2e-spec.ts` ADMIN-12, `env.schema.spec.ts`                             |
| **B2** CSP, `frame-ancestors 'none'`, no inline HTML                                           | `security/headers.middleware.ts` (helmet), ESLint ban on `dangerouslySetInnerHTML`                                                                                                     | `http-surface.e2e-spec.ts` HTTP-02                                             |
| **B2** HSTS                                                                                    | `security/headers.middleware.ts` + `HSTS_ENABLED`                                                                                                                                      | `http-surface.e2e-spec.ts` HTTP-02 (off in dev), production env test           |
| **B3** deny-by-default RBAC + route×role matrix                                                | `security/jwt-auth.guard.ts`, `security/roles.guard.ts`, `security/authz-matrix.ts`                                                                                                    | `rbac.e2e-spec.ts` RBAC-01…09 (fails the build when a route has no matrix row) |
| **B3** server-side scoping (no client-supplied owner filter)                                   | `auth/auth.service.ts → listSessions/revokeSession`, `users/users.service.ts`                                                                                                          | `auth-session.e2e-spec.ts` SESSION-12/13                                       |
| **B4** argon2id with tuned parameters                                                          | `auth/password.service.ts` (`ARGON2_*` env, OWASP floor enforced in production)                                                                                                        | `env.schema.spec.ts`, `auth-login` AUTH-*                                      |
| **B4** password policy + breach check + no reuse                                               | `auth/password.service.ts`, `auth/breach-check.service.ts`                                                                                                                             | `auth-session.e2e-spec.ts` SESSION-05/06                                       |
| **B4** mandatory TOTP for every role, ±1 step, replay guard                                    | `auth/mfa.service.ts`, `auth/totp.ts`                                                                                                                                                  | `auth-login.e2e-spec.ts` AUTH-03/05/09, `totp.spec.ts`                         |
| **B4** step-up on sensitive actions                                                            | `security/step-up.guard.ts`, `auth/token.service.ts` (purpose-bound 300 s token)                                                                                                       | `auth-session` SESSION-08/09, `admin.e2e-spec.ts` ADMIN-02                     |
| **B4** pinned-alg JWT, rotating refresh, reuse detection, revoke-all                           | `auth/jwt.ts` (HS256 only, `typ` claim), `auth/token.service.ts`, `auth/auth.service.ts`                                                                                               | `jwt.spec.ts`, `auth-session` SESSION-01/02/05/12                              |
| **B4** `__Host-` cookies, refresh token scoped to `/auth`                                      | `auth/auth.constants.ts`, `auth/auth.controller.ts`                                                                                                                                    | `auth-session` SESSION-02/12 (cookie names and path in responses)              |
| **B4** CSRF double submit                                                                      | `security/csrf.service.ts`, `security/csrf.guard.ts`                                                                                                                                   | `auth-session` SESSION-03, `rbac` RBAC-09                                      |
| **B8** exact pins, `npm ci --ignore-scripts`, blocking audit, SBOM, Dependabot                 | `package.json` ×3, `.github/workflows/security.yml`, `.github/dependabot.yml`, `docs/dependencies.md`                                                                                  | Security workflow                                                              |
| **B9** non-root, read-only FS, dropped caps, no secrets in the image                           | `Dockerfile`, `docker-compose.yml` (`read_only`, `cap_drop: ALL`, `no-new-privileges`)                                                                                                 | Trivy job; compose up                                                          |
| **B11** rate limits at API and feature level                                                   | `rate-limit/rate-limit.guard.ts` + `rate-limit.service.ts`, `x-rate-limit` on every route (asserted)                                                                                   | `rate-limit.e2e-spec.ts` RATE-01…06, `rbac` RBAC-06                            |
| **B13** structured logs, request id, no secrets                                                | `logging/request-logging.middleware.ts`, `logging/scrubber.ts`, `common/problem.filter.ts`                                                                                             | `scrubber.spec.ts`, `http-surface` HTTP-04, `audit` AUDIT-06                   |
| **B13** hash-chained audit log + verification                                                  | `audit/audit.service.ts`, `audit/canonical-json.ts`                                                                                                                                    | `audit.e2e-spec.ts` AUDIT-01…07                                                |
| **B13** alerts on login spikes, lockouts, reconciliation mismatch                              | _step 7 (alert rules)_ — events already recorded                                                                                                                                       | —                                                                              |
| **B5** payment integrity (hosted checkout, webhook verification, replay store, reconciliation) | _step 4_ `payments/`                                                                                                                                                                   | spec `openapi.yaml → /webhooks/payments/{provider}`                            |
| **B6** verified domain, allowlisted redirect hosts, instant QR revoke                          | _step 4_ `tables/`, `payments/`                                                                                                                                                        | `docs/test-cases/venue-traffic.md`                                             |
| **B7** upload pipeline (magic bytes, re-encode, ClamAV, quarantine)                            | _step 4_ `uploads/`                                                                                                                                                                    | —                                                                              |
| **B10** socket auth + room authorization                                                       | _step 4_ `realtime/`                                                                                                                                                                   | `docs/websocket-events.md`                                                     |
| **B12** guest WiFi VLAN, kiosk                                                                 | `docs/deployment.md` §2–3 (operational, not code)                                                                                                                                      | checklist §7                                                                   |
| **B14** retention, export/delete                                                               | _step 4+_ `maintenance/maintenance.service.ts` (sweep stub present)                                                                                                                    | —                                                                              |
| **B15** CI SAST/scans, negative test suite, `security.txt`, pen test                           | `.github/workflows/security.yml`, `test/` suites, `docs/security-checklist.md`                                                                                                         | Security workflow                                                              |

### Rate limits as implemented

| Surface                                                       | Primary key  | Window      | Venue ceiling      | Off-site ceiling  |
| ------------------------------------------------------------- | ------------ | ----------- | ------------------ | ----------------- |
| `POST /auth/login`                                            | account + IP | 5 / 5 min   | 20 / 1 min per IP  | 10 / 5 min per IP |
| `POST /auth/mfa/verify`                                       | account + IP | 5 / 5 min   | 20 / 1 min per IP  | 10 / 5 min per IP |
| `POST /auth/refresh`                                          | session + IP | 30 / 1 min  | 120 / 1 min per IP | 30 / 1 min per IP |
| `POST /auth/step-up`                                          | account      | 10 / 5 min  | —                  | —                 |
| `POST /admin/users`, `PATCH /admin/settings` (step-up routes) | account      | 10 / 10 min | —                  | —                 |
| `GET /admin/*` reads                                          | account      | 30–60 / min | —                  | —                 |

A venue address never produces an `IP_ADDRESS` budget row, so a whole restaurant cannot be locked out;
`X-Forwarded-For` is honoured only from `TRUSTED_PROXY_CIDRS` (D-26).

---

## 14. Verification since step 7 (steps 8–9)

This document describes controls. **Which control is proven, and how, lives in
[traceability.md](traceability.md)** — every row is an automated test or a named
manual check, and the manual-only items are listed explicitly at the end of it.

Added in steps 8–9:

| Area            | Control                                                           | Evidence                                                     |
| --------------- | ----------------------------------------------------------------- | ------------------------------------------------------------ |
| Boot            | production refuses weak, missing, placeholder or test values      | `production-hardening.spec.ts` HARDEN-01…10                  |
| Edge            | TLS 1.2+, HSTS, body/time limits, health-gated upstreams          | `deploy/caddy/Caddyfile`, `docs/deployment.md §6`            |
| Trust           | `X-Forwarded-For` accepted only from the edge CIDR                | `TRUSTED_PROXY_CIDRS` requirement (HARDEN-04) + manual check |
| Data            | least-privilege roles; app role cannot alter or delete audit rows | `deploy/postgres/initdb/01-roles.sh`                         |
| Backups         | encrypted, versioned, off-site, **restored nightly in CI**        | `deploy/backup/`, CI job `backup · restore drill`            |
| Detection       | alert rules over the audit log, e-bill queue, reconciliation      | `deploy/observability/alerts.yml`, `docs/oncall.md`          |
| Abuse           | IDOR/CSRF sweep over every route; injection corpora               | `abuse-sweep.e2e-spec.ts`                                    |
| Resilience      | races on pay/coupon, socket storm, DB down, ClamAV down           | `resilience.e2e-spec.ts`                                     |
| Supply chain    | SHA-pinned actions, cosign-signed digests, SBOM per release       | `.github/workflows/release.yml`                              |
| Runtime testing | ZAP baseline in CI with a reviewed gate                           | `.github/workflows/dast.yml`, `docs/dast.md`                 |

Nothing in the older sections of this document should be read as verified unless it
appears in the traceability table. Where a control is described here but is only
checked by a human, the table says **M** and names the check.
