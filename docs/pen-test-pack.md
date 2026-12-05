# Penetration-test pack (external tester)

Hand this file to the tester. It is the whole briefing: scope, access, what we
already know, and how findings are tracked.

## 1. Engagement

| Item                | Value                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Target              | staging only: `https://staging.<domain>` (never production)                                                                                |
| Window              | agreed in writing; no active testing during service hours                                                                                  |
| Contact             | technical owner (`docs/launch-blockers.md`) — 15-minute response during the window                                                         |
| Authorisation       | signed scope letter required before any active scan; production is **out of scope**                                                        |
| Rules of engagement | no DoS beyond the load profiles in `loadtest/`, no social engineering of staff, no data exfiltration beyond proof (screenshot + record ID) |

## 2. Architecture in one page

```
browser (guest PWA / staff consoles, Next.js 15)
   │  HTTPS, nonce CSP, CSRF double-submit
   ▼
Caddy (TLS 1.2+, HSTS, body/time limits)  ──▶  Cloudflare WAF in front
   │ /api/*  and  /*  (same origin proxy)
   ▼
NestJS API :4000  ── PostgreSQL 16 (private network, least-privilege roles)
                  ── ClamAV (uploads fail closed)
                  ── SSLCommerz (hosted checkout + signed webhook)
                  ── SMTP (e-bill)
```

Full details: `docs/architecture.md`, `docs/threat-model.md`, `docs/deployment.md`.

## 3. Accounts and fixtures

| Role                               | How to get one                                                              | MFA                                                                 |
| ---------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Guest                              | open `/t/<token>`; tokens for 3 seeded tables are in the engagement sheet   | PIN `246810` on staging                                             |
| WAITER / KITCHEN / CASHIER / ADMIN | staging seed, one account per role                                          | TOTP; the tester enrols their own device during the onboarding call |
| Payment                            | SSLCommerz **sandbox** credentials; the mock gateway is disabled on staging | —                                                                   |

Staging data is seeded and contains no real guest PII. Test payments are sandbox
only.

## 4. Endpoint inventory

`docs/openapi.yaml` (94 paths) is the authoritative list; every route is also listed
in `apps/api/src/security/authz-matrix.ts` with the roles allowed to reach it. The
matrix is worth reading first — a route reachable by a role it excludes is the
highest-value finding you can report.

Suggested priority order:

1. Authorization: cross-table access, role boundaries, step-up bypass.
2. Payments: idempotency, webhook forgery/replay, refund and coupon abuse.
3. Session handling: refresh reuse, CSRF, token lifetimes, logout propagation.
4. Input handling: menu fields, review text, e-bill address, upload pipeline.
5. Upload pipeline: type confusion, polyglots, archive bombs, oversized images.
6. Games: win-trading, seat identity, prize budget exhaustion.
7. Rate limiting and enumeration: table tokens, PINs, (410)-style differences.

## 5. Known residual risks — please try to break these

We would rather you spend the budget here than rediscover what is documented.

| Area                             | What we know                                                   | What we want tested                                        |
| -------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------- |
| Table token as a physical secret | a photographed QR code works off-site until rotated            | how much can be done with a token alone; rotation UX       |
| Prize coupons                    | bound to session + bill, one use, budget counted at worst case | race the budget across two tables                          |
| Staff device left open           | access token is memory-only; 10-minute TTL                     | session fixation, tab duplication                          |
| E-bill                           | no user markup in the template                                 | header injection, template injection, SSRF via attachments |
| Realtime                         | per-socket budget, no guest-controlled payloads                | socket flooding, event abuse                               |
| Rate limits                      | per IP and per traffic class                                   | distributing across venue vs off-site addresses            |

## 6. Findings: how they are tracked and fixed

One row per finding, in `docs/pen-test-findings.csv` (template ships with columns:
id, title, severity, area, endpoint, repro, evidence, owner, SLA due, status,
fix commit, retest date).

| Severity            | Fix SLA (from the report)                         | Retest                    |
| ------------------- | ------------------------------------------------- | ------------------------- |
| Critical            | 24 hours, or the venue goes cash-only until fixed | by the tester             |
| High                | 5 working days                                    | by the tester             |
| Medium              | 30 days                                           | self-retest with evidence |
| Low / informational | next scheduled release                            | none                      |

A finding is not closed by a fix alone: the retest result and the commit that fixed
it go in the same row. Findings that are accepted rather than fixed are recorded in
`docs/traceability.md` with an owner and a compensating control.
