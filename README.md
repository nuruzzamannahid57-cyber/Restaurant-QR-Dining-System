# Restaurant QR Dining System

A production-ready, mobile-first QR dining platform for a single restaurant: guests scan a table QR, browse a bilingual
(English / বাংলা) menu, order in multiple rounds, track cooking live, call a waiter, play a table-vs-table game, split
and pay the bill (bKash / Nagad / Rocket, card or bank via SSLCommerz or aamarPay, or cash), and leave a moderated
review. Staff get a kitchen display, waiter console, cashier console and an admin back office.

Currency: **BDT (৳)** · Languages: **English + বাংলা** · Status: **Step 7 (web apps) — awaiting approval**

## What exists right now

| Built                                                                                                                                                                                                          | Not built yet (later steps)                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Monorepo (npm workspaces: `apps/api`, `apps/web`, `packages/shared`)                                                                                                                                           | Menu, tables/QR, sessions, orders, kitchen, billing, payments, reviews, games, analytics |
| Validated config (fails fast on a missing/weak/reused secret)                                                                                                                                                  | Customer PWA, staff consoles (step 5–7)                                                  |
| Prisma schema (36 models, 28 enums) + hand-written initial migration, executed against PostgreSQL 16 in CI                                                                                                     | Seed of 10 tables / 30 dishes / sample orders (needs the menu modules)                   |
| Auth: argon2id, mandatory TOTP for **every** staff role with an enrolment grace window, pinned-alg JWT (10 min), rotating refresh with reuse detection, `__Host-` cookies, CSRF double-submit, step-up re-auth | Email (Nodemailer/Resend), PDF bills                                                     |
| RBAC with a CI-enforced authorization matrix, staff administration, restaurant settings, hash-chained audit log                                                                                                | Socket.IO gateway                                                                        |
| Venue-aware rate limiting (a restaurant is never blocked as a whole), structured logs with scrubbing, security headers                                                                                         | Customer PWA, kitchen/waiter/cashier/admin screens (steps 7–9)                           |
| Games (4 server-authoritative engines, preset reactions only, daily leaderboard) and ADMIN analytics (DoD/MoM/YoY in integer paisa, peak hours, turnover, ratings, CSV/XLSX export)                            | UI for either                                                                            |
| Prize coupons hardened before launch: visit-bound, device-checked, hard-capped in paisa, daily count/value budget with an 80 % alert, reversed by refund (D-44)                                                | Prizes stay switched off until their UI ships                                            |
| CI (lint, typecheck, unit + e2e, migrations on real Postgres, CodeQL, Semgrep, gitleaks, npm audit, Trivy, SBOM), Dockerfile, seed script                                                                      |                                                                                          |

396 tests: 376 in 44 API suites (2 skipped locally — the ClamAV and PostgreSQL-only ones — with 7
tests skipped) and 20 web tests across 6 Vitest files. Playwright E2E specs ship with the app and run
with `npm run test:e2e:web`.

The API now covers the whole guest and staff backend: floor/sessions, bilingual menu, multi-round
ordering with ETA, kitchen display, billing and payments (cash, bKash/Nagad/Rocket via SSLCommerz or
aamarPay, refunds, e-bill by email), reviews, **table-vs-table games** and **admin analytics with
formula-injection-safe exports**. Prize coupons are built but switched off: they pay out only to a
visit that ordered, from a player on a different device, inside a daily count-and-value budget, and
are capped in paisa. See [docs/decisions.md](docs/decisions.md) D-36…D-44 for the reasoning behind
the last steps.

## Docs

| Document                                                             | Contents                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [docs/architecture.md](docs/architecture.md)                         | System diagram, repo layout, session & table-token model, realtime design, order state machine, ETA algorithm, billing/payments, games, security, deployment topology, build order                                                            |
| [docs/erd.md](docs/erd.md)                                           | ER diagrams per domain (identity/floor, menu/ordering, billing/reviews, games) plus snapshot, uniqueness and index notes                                                                                                                      |
| [docs/security.md](docs/security.md)                                 | STRIDE threat model, per-threat controls, OWASP Top 10 + ASVS L2 mapping, **§16 the file that enforces each control**, data classification, residual risks                                                                                    |
| [docs/security-checklist.md](docs/security-checklist.md)             | Pre-launch and recurring security gates, go-live blockers, vulnerability SLA                                                                                                                                                                  |
| [docs/deployment.md](docs/deployment.md)                             | Container hardening, secrets, DB roles, RPO/RTO backups, TLS/WAF, venue network (guest WiFi VLAN split), retention jobs, release process                                                                                                      |
| [docs/openapi.yaml](docs/openapi.yaml)                               | OpenAPI 3.1 — every REST endpoint with role, validation, rate limit, idempotency, audit and emitted events; validates clean with Redocly                                                                                                      |
| [docs/websocket-events.md](docs/websocket-events.md)                 | Socket.IO contract — auth handshake, rooms and join rules, event catalog, payloads, limits, recovery                                                                                                                                          |
| [docs/decisions.md](docs/decisions.md)                               | ADR log D-01…D-28 — activation model, lockout, MFA, payment integrity, uploads, audit chain, supply chain, privacy, seating abuse budgets, venue traffic classification, trusted proxies, step-up vs the TOTP window, hand-written migrations |
| [docs/dependencies.md](docs/dependencies.md)                         | Every pinned dependency and why it is on the list — including what was deliberately _not_ installed                                                                                                                                           |
| [docs/test-cases/foundation.md](docs/test-cases/foundation.md)       | The step-3 test plan: 9 modules, 100+ IDs, each mapped to its suite and to the acceptance criteria                                                                                                                                            |
| [docs/test-cases/venue-traffic.md](docs/test-cases/venue-traffic.md) | Executable spec for venue-traffic keying — 50 tables on one address all seat, one blocked device, proxy spoofing cases                                                                                                                        |

## Stack

- **Web:** Next.js (App Router) + React + Tailwind CSS, PWA (installable, offline menu/cart), `next-intl` for en/bn
- **API:** NestJS 11 + TypeScript, REST for mutations, Socket.IO for realtime
- **Data:** PostgreSQL 16 + Prisma 6 (migrations as a release step)
- **Auth:** argon2id + TOTP MFA (mandatory for **all** staff roles, with a 72 h first-enrolment grace; step-up on sensitive actions), pinned-algorithm JWT (10 min) + rotating refresh with reuse detection, `__Host-` cookies, CSRF double-submit, per-account/per-IP login throttling; RBAC `ADMIN`, `CASHIER`, `WAITER`, `KITCHEN`. Guests browse via the QR token, then a **staff-opened table** (including one-tap approval of the guest's "I'm seated" request) or a **6-digit per-seating code** (never printed) activates the session; carried by cookie _or_ a hashed URL token
- **Payments:** one aggregator (SSLCommerz _or_ aamarPay) for card, bank and bKash/Nagad/Rocket — hosted checkout only (PCI **SAQ A**, no card data ever touches us); server-computed amounts, replay-proof webhooks, nightly reconciliation, MFA + dual control on refunds; cash with timeout + cashier confirm; mock adapter for local/test
- **Email:** Nodemailer (SMTP / Resend) with PDF bills
- **Deploy:** Docker Compose; Render / Railway / VPS behind HTTPS

## Repository layout

```
apps/api              NestJS API
  src/config          zod-validated environment → frozen typed config
  src/common          problem+json error contract, request context, cookies, pagination
  src/database        Db port + Prisma and in-memory drivers (no ORM calls outside this folder)
  src/auth            login, TOTP, recovery codes, JWT, refresh rotation, lockout, password policy
  src/security        guards (JWT → CSRF → step-up → roles), headers, CORS, authz matrix
  src/rate-limit      venue/off-site aware limiter (in-memory or Redis-ready store)
  src/traffic         client-IP resolution behind trusted proxies, CIDR classification
  src/users           staff administration
  src/settings        restaurant settings singleton
  src/audit           hash-chained, append-only audit log
  src/logging         pino + redaction/scrubbing
  prisma              schema, migrations, seed
  test                e2e suites (supertest against the real Nest app)
apps/web              Next.js PWA — scaffolded in step 5, placeholder until then
packages/shared       typed contracts shared by both (roles, error codes, money, pagination)
docs                  architecture, ERD, API spec, security, deployment, ADRs, test plans
```

## Local development

Requires Node 22.11 (`.nvmrc`) and, for the `prisma` driver, PostgreSQL 16.

```bash
npm ci --ignore-scripts            # no install hooks run, by policy
cp .env.example .env               # then fill JWT_SECRET and MFA_ENCRYPTION_KEY (openssl rand -base64 32)

npm run build -w @qrdining/shared  # types the API imports
npm run db:generate                # prisma client (needs the Prisma engine download)
npm run db:migrate                 # prisma migrate deploy → prisma/migrations/0001_init
npm run db:seed                    # settings + one account per role, passwords printed once

npm run dev -w @qrdining/api       # http://localhost:3000
```

Without PostgreSQL you can run the entire suite (and the API) against the in-memory
driver, which is refused in production:

```bash
PERSISTENCE=memory npm run dev -w @qrdining/api
```

Docker (PostgreSQL 16 + migrations + API, read-only root filesystem):

```bash
docker compose up --build          # API on :3000, database on :5432
```

### Scripts

| Command                                          | What it does                                                  |
| ------------------------------------------------ | ------------------------------------------------------------- |
| `npm run verify`                                 | lint + typecheck + tests (the gate CI enforces)               |
| `npm test`                                       | all unit and e2e suites                                       |
| `npm run test:e2e`                               | e2e only                                                      |
| `npm run lint`                                   | ESLint 9 (bans raw SQL, `eval`, `child_process`, inline HTML) |
| `npm run typecheck`                              | `tsc --noEmit` for shared + api                               |
| `npm run db:migrate` / `db:seed` / `db:generate` | Prisma lifecycle                                              |
| `npm run format`                                 | Prettier                                                      |

### First sign-in

Every staff account must enrol TOTP. The seed prints a password per role; the first
login returns a `challengeId` plus `mfaEnrolmentRequired: true`, and `POST /auth/mfa/enroll`
returns an `otpauth://` URI to scan. After `POST /auth/mfa/confirm` (which returns ten
single-use recovery codes) the account is bound to the authenticator. The grace window is
72 hours by default (`RestaurantSettings.mfaEnrolmentGraceHours`); after it closes a password
alone cannot open a session.

## Security

The design targets **OWASP ASVS Level 2** with a full OWASP Top 10 mapping
([security.md](docs/security.md)): deny-by-default RBAC with a CI authorization matrix,
nonce-based CSP + Trusted Types, hash-chained audit log, magic-byte + ClamAV upload
pipeline, replay-proof payment webhooks, and an isolated guest WiFi VLAN that cannot reach
staff apps, POS or printers. Because the guest WiFi puts a whole restaurant behind one
address, every IP-keyed control is replaced by a table/device key for addresses inside
`venueIpRanges` — a venue network is never blocked as a whole ([D-25](docs/decisions.md)).
Go-live requires an independent penetration test — see
[security-checklist.md](docs/security-checklist.md).

## The web apps (step 7)

`apps/web` is a Next.js 15 App Router application in two halves, served from one origin:

| Half      | Routes                                                                                    | What it does                                                                                                                                                                                 |
| --------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guest PWA | `/t/{token}` → `menu`, `cart`, `orders`, `bill`, `pay`, `review`, `games`, `games/{code}` | Scan → seating PIN → bilingual menu with spice levels and add-ons → cart (offline-tolerant) → live order tracking with waiting time → waiter call → bill with prize code → payment → review. |
| Staff     | `/staff/login`, `/staff/kitchen`, `/staff/waiter`, `/staff/cashier`                       | Kitchen queue (big targets, ticket age, one-tap advance), floor calls and seating requests, cashier floor grid with the bill and cash confirmation under a step-up token.                    |
| Admin     | `/admin`, `/admin/menu`, `/admin/users`, `/admin/settings`, `/admin/reviews`              | Revenue and AOV with day-over-day change, prize-budget meter, menu availability toggles, staff list, prize/VAT settings behind a step-up, review moderation.                                 |

Run it locally:

```bash
npm ci
npm run build -w @qrdining/shared
npm run db:seed            # or PERSISTENCE=memory for a throwaway instance
npm run dev:web            # http://localhost:3000, proxying /api to API_ORIGIN (default :3001)
```

Security properties the app is built to (and the Playwright suite asserts): nonce-based CSP without
`script-src 'unsafe-inline'`, no `dangerouslySetInnerHTML` anywhere, all user text rendered as text,
CSRF token on every mutation, no tokens in `localStorage`, no secrets in the client bundle, the
session token moved out of the address bar on first paint with `Referer` suppressed, and the verified
restaurant name + table number shown above the payment buttons. Details in
[docs/decisions.md](docs/decisions.md) D-45.

## Build order

1. ✅ Architecture + ERD + Prisma schema + security design (approved)
2. ✅ REST + WebSocket API specification (approved)
3. ✅ Backend foundation: monorepo, config, Prisma, auth/RBAC, users, settings, audit, rate limiting, CI, Docker ← **current gate**
4. ✅ Backend modules: tables/QR → menu → sessions/orders/ETA → waiter calls → billing/payments → reviews → games → analytics
5. ✅ Prize hardening: visit-bound, capped, budgeted, reversible coupons (D-44)
6. ✅ Web apps: guest PWA, kitchen / waiter / cashier consoles, admin back office ← **current gate**
7. ⏸️ Deployment hardening, pen-test preparation, launch checklist (awaiting approval)
8. Seed data (10 tables, 30 items, analytics orders) + end-to-end tests
9. Deployment runbook, QR printing, captive-portal WiFi setup

Payment gateways run in **mock mode** until merchant credentials are supplied, so the full
order → kitchen → pay → review flow is testable end-to-end without going live.

## Steps 8–10: deployment, verification and launch

| Area                                             | Where to start                                                                                                                                                   |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production stack (compose, images, roles, proxy) | [docs/deployment.md](docs/deployment.md), `docker-compose.prod.yml`, `deploy/`                                                                                   |
| Backups and the nightly restore drill            | [deploy/backup/README.md](deploy/backup/README.md)                                                                                                               |
| Alert rules and runbooks                         | `deploy/observability/`, [docs/oncall.md](docs/oncall.md)                                                                                                        |
| Threat model and control traceability            | [docs/threat-model.md](docs/threat-model.md), [docs/traceability.md](docs/traceability.md)                                                                       |
| Penetration-test pack                            | [docs/pen-test-pack.md](docs/pen-test-pack.md), [docs/pen-test-findings.csv](docs/pen-test-findings.csv)                                                         |
| Failure drills and load tests                    | [docs/failure-drills.md](docs/failure-drills.md), [docs/performance.md](docs/performance.md), `loadtest/`                                                        |
| Staff guides                                     | [docs/staff-guide-en.md](docs/staff-guide-en.md), [docs/staff-guide-bn.md](docs/staff-guide-bn.md), [docs/admin-guide.md](docs/admin-guide.md)                   |
| Table cards and venue network                    | [docs/table-cards.md](docs/table-cards.md), [docs/captive-portal.md](docs/captive-portal.md)                                                                     |
| Launch sequence                                  | [docs/go-live.md](docs/go-live.md), [docs/uat-checklist.md](docs/uat-checklist.md), [docs/rollback.md](docs/rollback.md)                                         |
| Security operations                              | [docs/security-operations.md](docs/security-operations.md), [docs/incident-response.md](docs/incident-response.md), [docs/key-rotation.md](docs/key-rotation.md) |
| What code cannot do                              | **[docs/launch-blockers.md](docs/launch-blockers.md)**                                                                                                           |

Browser end-to-end tests run with `npm run test:e2e:web` (they start both servers
themselves); they are not a CI job yet — see `docs/launch-blockers.md` item 16.

Generate the printable QR cards with `node tools/qr-cards/generate.mjs` (see
[docs/table-cards.md](docs/table-cards.md)); a sample PDF is committed.
