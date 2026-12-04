# Test plan — step 3 foundation

Scope: everything the backend foundation ships — configuration, persistence
port + migrations, authentication, MFA, session lifecycle, RBAC, user
administration, settings, audit chain, rate limiting, HTTP surface.

Two rules govern this file:

1. **Every ID below runs in CI.** A row without a passing test is a bug, not a
   plan. Current state: **169 tests across 20 suites (163 running on the memory driver, 6 Prisma-adapter tests that run against PostgreSQL in CI).**
2. **Negative cases are the point.** The happy path is one row per module; the
   rest are the ways the control fails open.

Run them with:

```bash
npm test                               # all unit + e2e (memory driver)
npx jest --config apps/api/jest.config.js --runInBand test/rbac.e2e-spec.ts
```

---

## 1. Configuration and secrets — `src/config/env.schema.spec.ts` (15)

| ID     | Case                                                        | Expected                                                   |
| ------ | ----------------------------------------------------------- | ---------------------------------------------------------- |
| CFG-01 | No `JWT_SECRET`                                             | Startup fails, message names the variable, no value echoed |
| CFG-02 | `JWT_SECRET` shorter than 32 chars                          | Refused                                                    |
| CFG-03 | `JWT_SECRET` = `change-me-…`, `example`, `secret`, `your-…` | Refused as a placeholder                                   |
| CFG-04 | `JWT_SECRET` with < 12 distinct characters                  | Refused as a repeated pattern                              |
| CFG-05 | `MFA_ENCRYPTION_KEY` that is not exactly 32 bytes           | Refused                                                    |
| CFG-06 | `JWT_SECRET` == `MFA_ENCRYPTION_KEY`                        | Refused (key reuse)                                        |
| CFG-07 | `PERSISTENCE=memory` with `NODE_ENV=production`             | Refused (test driver in prod)                              |
| CFG-08 | `PERSISTENCE=prisma` without `DATABASE_URL`                 | Refused                                                    |
| CFG-09 | Production `ARGON2_MEMORY_KIB` below the OWASP floor        | Refused                                                    |
| CFG-10 | Production without `COOKIE_SECURE`                          | Refused (cookies would be sent over HTTP)                  |
| CFG-11 | Production with `CORS_ORIGINS=*`                            | Refused                                                    |
| CFG-12 | `TRUSTED_PROXY_CIDRS` with a malformed CIDR                 | Refused                                                    |
| CFG-13 | Valid environment                                           | Frozen `AppConfig` with typed values                       |
| CFG-14 | Error output                                                | Lists every problem at once, never a secret value          |
| CFG-15 | Argon2i/id floors and parallelism bounds                    | Enforced                                                   |

## 2. Cryptography primitives — `src/auth/{jwt,totp,secret-box}.spec.ts` (13 + 12 + 6)

| ID         | Case                                                                                       | Expected                                            |
| ---------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| JWT-01     | Round-trip HS256                                                                           | Claims preserved                                    |
| JWT-02     | `alg: none` forged token                                                                   | `UNSUPPORTED_ALGORITHM`                             |
| JWT-03     | HS512 signed with the same secret                                                          | `UNSUPPORTED_ALGORITHM` (no algorithm confusion)    |
| JWT-04     | Payload edited after signing                                                               | `BAD_SIGNATURE`                                     |
| JWT-05     | Wrong secret                                                                               | `BAD_SIGNATURE`                                     |
| JWT-06     | Expired / `iat` in the future beyond tolerance                                             | `EXPIRED` / `NOT_YET_VALID`                         |
| JWT-07     | Step-up token presented as a session                                                       | `WRONG_TYPE`                                        |
| JWT-08     | Issuer/audience configured and mismatched                                                  | Refused                                             |
| JWT-09     | Malformed input (`"x"`, `a.b.c`, empty)                                                    | `MALFORMED`                                         |
| JWT-10     | Cross-check against `jsonwebtoken@9`                                                       | Both directions verify (independent implementation) |
| TOTP-01…12 | known-vector generation, ±1 step window, step-2 rejection, base32 edge cases, replay guard | As specified                                        |
| BOX-01…06  | AES-256-GCM envelope: round-trip, tampered ciphertext/tag/AAD, wrong key, nonce uniqueness | Refused on any tamper                               |

## 3. Login and MFA — `test/auth-login.e2e-spec.ts` (12)

| ID      | Case                                                                     | Expected                                                                              |
| ------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| AUTH-01 | Unknown email vs wrong password                                          | Same generic 401 `INVALID_CREDENTIALS`, comparable timing (dummy hash)                |
| AUTH-02 | Correct password, first step                                             | **202** + `challengeId`; no tokens, no cookie                                         |
| AUTH-03 | Valid TOTP for each of the four roles                                    | 200 + access token + refresh/CSRF cookies                                             |
| AUTH-04 | Five wrong codes, then a correct one                                     | Challenge invalidated; 6th attempt is 429 (challenge/IP budget) or 423 (account lock) |
| AUTH-05 | Same TOTP step replayed                                                  | 401 `MFA_CODE_INVALID`                                                                |
| AUTH-06 | Six wrong passwords for one account from the venue IP                    | Only that account locks (423 with `Retry-After`), colleagues unaffected               |
| AUTH-07 | Lockout from a different IP                                              | Still 423 — the lock follows the account                                              |
| AUTH-08 | Wrong/expired/tampered challenge id                                      | 401 `MFA_CHALLENGE_INVALID`                                                           |
| AUTH-09 | Enrolment: `enroll` → `confirm` → next login with the _following_ window | Enrolment code's step is burnt; the immediate login needs a new step                  |
| AUTH-10 | `confirm` with a wrong code                                              | 401, seed not activated                                                               |
| AUTH-11 | Recovery code                                                            | Accepted exactly once, then 401                                                       |
| AUTH-12 | Grace-window account past `mfaGraceEndsAt`                               | 403 `MFA_ENROLMENT_REQUIRED`                                                          |

## 4. Sessions and step-up — `test/auth-session.e2e-spec.ts` (13)

| ID         | Case                                            | Expected                                                                              |
| ---------- | ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| SESSION-01 | Refresh                                         | New access + rotated refresh token, same family                                       |
| SESSION-02 | Replay an already-used refresh token            | 401 `REFRESH_REUSE_DETECTED`, **whole family revoked**                                |
| SESSION-03 | Refresh without the CSRF header                 | 403 `CSRF_TOKEN_INVALID`                                                              |
| SESSION-04 | Refresh without the cookie                      | 401 `REFRESH_TOKEN_INVALID`                                                           |
| SESSION-05 | Password change                                 | Every session revoked; access tokens minted before the change die (ms-precision `sv`) |
| SESSION-06 | Weak or breached new password                   | 422 `PASSWORD_POLICY_VIOLATION`, no partial state                                     |
| SESSION-07 | Logout                                          | Family revoked, cookies cleared                                                       |
| SESSION-08 | Two step-ups in the same TOTP window            | Both succeed, single-purpose, bound to the user (D-27)                                |
| SESSION-09 | Sensitive route without `X-Step-Up-Token`       | 403 `STEP_UP_REQUIRED`; a token for another purpose is refused                        |
| SESSION-10 | Recovery code at the step-up prompt             | Accepted, consumed                                                                    |
| SESSION-11 | Step-up for an account with no TOTP             | 401/403, never a token                                                                |
| SESSION-12 | `GET /auth/sessions` then revoke another device | One `current`; revoking kills that family only, own session survives                  |
| SESSION-13 | Revoke a session belonging to someone else      | 404 `NOT_FOUND` (no existence leak)                                                   |

## 5. Authorization matrix — `test/rbac.e2e-spec.ts` (9)

| ID      | Case                                                 | Expected                                                 |
| ------- | ---------------------------------------------------- | -------------------------------------------------------- |
| RBAC-01 | Registered route count                               | ≥ declared matrix                                        |
| RBAC-02 | Every registered route has a matrix row              | Build fails on a missing row                             |
| RBAC-03 | No stale matrix row                                  | Build fails on a deleted route                           |
| RBAC-04 | Matrix vs `@Roles`/`@Public` decorators              | Exact agreement                                          |
| RBAC-05 | Matrix vs step-up / CSRF / challenge decorators      | Exact agreement                                          |
| RBAC-06 | Every route that accepts input declares a rate limit | Only `GET /auth/me` exempt                               |
| RBAC-07 | Anonymous request to every non-public route          | 401, every one                                           |
| RBAC-08 | WAITER → admin route, CASHIER read vs write          | 403 `FORBIDDEN`; cashier reads settings but cannot write |
| RBAC-09 | Mutating route without CSRF header                   | 403 `CSRF_TOKEN_INVALID`                                 |

## 6. Administration — `test/admin.e2e-spec.ts` (12)

| ID       | Case                                           | Expected                                                                            |
| -------- | ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| ADMIN-01 | Create staff                                   | 201, `mfaGraceEndsAt` ≈ now + 72 h, `mfaRequired: true`, no hash/secret in the body |
| ADMIN-02 | Create without step-up                         | 403 `STEP_UP_REQUIRED`                                                              |
| ADMIN-03 | Duplicate email / weak password                | 409 `EMAIL_ALREADY_EXISTS` / 422 `PASSWORD_POLICY_VIOLATION`                        |
| ADMIN-04 | Audit trail of the creation                    | `user.created` with the acting admin as actor                                       |
| ADMIN-05 | Self-demote, self-deactivate, last admin       | 403 `SELF_ACTION_FORBIDDEN`; `LAST_ADMIN` when the last admin would go              |
| ADMIN-06 | Demote an admin                                | Their live sessions are revoked                                                     |
| ADMIN-07 | MFA reset / password reset for another account | 200 with a fresh grace window / 204; self → 403                                     |
| ADMIN-08 | Unlock                                         | `POST /admin/users/{id}/unlock` → login succeeds without waiting the backoff        |
| ADMIN-09 | List users                                     | Cursor pagination, no overlap between pages, role filter                            |
| ADMIN-10 | Settings validation                            | `0.0.0.0/0`, `not-a-cidr`, out-of-range grace → 422 `SETTINGS_INVALID`              |
| ADMIN-11 | Settings update                                | Applied, bilingual name kept, before/after in the audit row                         |
| ADMIN-12 | Unknown settings key                           | 422 (no mass assignment)                                                            |

## 7. Audit chain — `test/audit.e2e-spec.ts` (7) and `src/audit/canonical-json.spec.ts`

| ID       | Case                             | Expected                                                                 |
| -------- | -------------------------------- | ------------------------------------------------------------------------ |
| AUDIT-01 | Three appends                    | `verify()` ok, `checked = 3`                                             |
| AUDIT-02 | Linkage                          | `prevHash` chains, `hash` is 64 hex chars, first row has null `prevHash` |
| AUDIT-03 | Modify a row in place            | Verification fails, `firstBrokenSeq` names the row                       |
| AUDIT-04 | Delete a row                     | Verification fails (chain no longer links)                               |
| AUDIT-05 | 25 concurrent appends            | Chain intact (serialised tail)                                           |
| AUDIT-06 | Login failure + success recorded | Both present, no password anywhere in the rows                           |
| AUDIT-07 | `GET /admin/audit/verify`        | 200 for ADMIN, 403 for WAITER                                            |

## 8. Rate limiting and venue traffic — `test/rate-limit.e2e-spec.ts` (6)

| ID      | Case                                                                    | Expected                                                                                                |
| ------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| RATE-01 | **Shift change: 8 staff log in from the venue address within a minute** | All 8 succeed (the user's acceptance case)                                                              |
| RATE-02 | 6 wrong passwords for one account from the venue address                | First five 401, sixth 423/429; the lock follows the account to another IP; the other seven still log in |
| RATE-03 | 21st login from the venue address                                       | 20 succeed, the 21st is 429 `RATE_LIMITED` with `Retry-After`                                           |
| RATE-04 | 11th login from an off-site address                                     | 10 succeed, the 11th is 429 (strict ceiling kept)                                                       |
| RATE-05 | Off-site flood, then a venue login                                      | Venue traffic unaffected — one address cannot spend another's budget                                    |
| RATE-06 | Changing `X-Forwarded-For` values from the same trusted peer            | No address is punished; the account budget still applies                                                |

Unit-level: `rate-limit.service.spec.ts` (window arithmetic, key derivation,
venue scoping) and `rate-limit.store.spec.ts` (counter map, expiry, capacity).

## 9. HTTP surface — `test/http-surface.e2e-spec.ts` (8)

| ID         | Case                            | Expected                                                                                                                                         |
| ---------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| HTTP-01    | `/health/live`, `/health/ready` | 200 with driver and database check                                                                                                               |
| HTTP-02    | Hardening headers               | CSP `default-src 'none'` + `frame-ancestors 'none'`, `nosniff`, `no-referrer`, `DENY`, permissions policy, **no** `X-Powered-By`, no HSTS in dev |
| HTTP-03    | Login response                  | `Cache-Control: no-store`                                                                                                                        |
| HTTP-04    | Request id                      | Valid client id echoed, invalid replaced by a UUID                                                                                               |
| HTTP-05    | Unknown route                   | `application/problem+json`, 404 `NOT_FOUND`, request id present                                                                                  |
| HTTP-06    | 2 MB body                       | 413 `PAYLOAD_TOO_LARGE` as a problem document (never a 500)                                                                                      |
| HTTP-07/08 | CORS                            | Unlisted origin gets no header; listed origin echoed, preflight 204                                                                              |

## 10. Database — CI only (`.github/workflows/ci.yml` → `database`)

No PostgreSQL in the step-3 sandbox, so the SQL itself is proven on every push:

| ID    | Case                                     | Expected                                                                    |
| ----- | ---------------------------------------- | --------------------------------------------------------------------------- |
| DB-01 | `prisma migrate deploy` on PostgreSQL 16 | Applies `0001_init` cleanly from empty                                      |
| DB-02 | `npm run db:seed`                        | Settings singleton + 4 staff accounts + `seed.completed`; re-run is a no-op |
| DB-03 | Boot with `PERSISTENCE=prisma`           | `/health/ready` reports `driver: prisma`, `database: true`                  |
| DB-04 | `migrate diff` (advisory)                | Drift report attached to the build                                          |

---

## Coverage against the step-3 acceptance criteria

| Criterion                                                                 | Evidence                                            |
| ------------------------------------------------------------------------- | --------------------------------------------------- |
| Monorepo scaffold (workspaces, `apps/api`, `apps/web`, `packages/shared`) | `package.json`, builds green                        |
| Config with fail-fast env validation                                      | §1                                                  |
| Prisma setup + migrations                                                 | `prisma/schema.prisma`, `migrations/0001_init`, §10 |
| Auth: argon2id, MFA, JWT + rotating refresh, CSRF                         | §2, §3, §4                                          |
| RBAC with deny-by-default matrix test                                     | §5                                                  |
| Users, settings                                                           | §6                                                  |
| Audit log with hash chain                                                 | §7                                                  |
| Security headers                                                          | §9                                                  |
| Rate limiting with venue/off-site classification + trusted proxies        | §8                                                  |
| Structured logging with scrubbing                                         | `scrubber.spec.ts` (no secret/PII patterns survive) |
| CI pipeline (lint, tests, SAST, dependency/secret/container scans)        | `.github/workflows/ci.yml`, `security.yml`          |
| Dockerfile                                                                | `Dockerfile`, Trivy job                             |
| Seed script                                                               | §10 DB-02                                           |
| Exact-pinned deps, each justified                                         | `docs/dependencies.md`                              |

## Not covered here, by design

Menu, tables/QR, sessions/orders, payments, realtime, reviews, games, analytics —
those are step 4 onward. Their test plans live beside their specs
(`docs/test-cases/venue-traffic.md` for the session/QR layer). The step-3 suites
already fix the contracts those modules must satisfy: the authorization matrix
will fail the build if a new route is added without a role decision, and the
audit/rate-limit/step-up primitives are what they will reuse.
