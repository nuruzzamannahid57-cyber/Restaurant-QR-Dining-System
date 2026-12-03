# Restaurant QR Dining System

A production-ready, mobile-first QR dining platform for a single restaurant: guests scan a table QR, browse a bilingual (English / বাংলা) menu, order in multiple rounds, track cooking live, call a waiter, play a table-vs-table game, split and pay the bill (bKash / Nagad / Rocket, card or bank via SSLCommerz or aamarPay, or cash), and leave a moderated review. Staff get a kitchen display, waiter console, cashier console and an admin back office.

Currency: **BDT (৳)** · Languages: **English + বাংলা** · Status: **Step 2 (REST + WebSocket API specification) — awaiting approval**

## Docs

| Document | Contents |
|---|---|
| [docs/architecture.md](docs/architecture.md) | System diagram, repo layout, session & table-token model, realtime design, order state machine, ETA algorithm, billing/payments, games, security, deployment topology, build order |
| [docs/erd.md](docs/erd.md) | ER diagrams per domain (identity/floor, menu/ordering, billing/reviews, games) plus snapshot, uniqueness and index notes |
| [docs/security.md](docs/security.md) | STRIDE threat model, per-threat controls, OWASP Top 10 + ASVS L2 mapping, data classification, residual risks |
| [docs/security-checklist.md](docs/security-checklist.md) | Pre-launch and recurring security gates, go-live blockers, vulnerability SLA |
| [docs/deployment.md](docs/deployment.md) | Container hardening, secrets, DB roles, RPO/RTO backups, TLS/WAF, **venue network (guest WiFi VLAN split)**, retention jobs |
| [docs/openapi.yaml](docs/openapi.yaml) | OpenAPI 3.1 — every REST endpoint with role, validation, rate limit, idempotency, audit and emitted events; validates clean with Redocly |
| [docs/websocket-events.md](docs/websocket-events.md) | Socket.IO contract — auth handshake, rooms and join rules, event catalog, payloads, limits, recovery |
| [docs/decisions.md](docs/decisions.md) | ADR log D-01…D-26 — activation model, lockout, MFA, payment integrity, uploads, audit chain, supply chain, privacy, seating abuse budgets, venue traffic classification, trusted proxies |
| [docs/test-cases/venue-traffic.md](docs/test-cases/venue-traffic.md) | Executable spec for venue-traffic keying — 50 tables on one address all seat, one blocked device, proxy spoofing cases |
| [apps/api/prisma/schema.prisma](apps/api/prisma/schema.prisma) | Prisma schema — 36 models, 28 enums, validated with the Prisma 6.19 schema validator |

## Stack

- **Web:** Next.js (App Router) + React + Tailwind CSS, PWA (installable, offline menu/cart), `next-intl` for en/bn
- **API:** NestJS + TypeScript, REST for mutations, Socket.IO for realtime
- **Data:** PostgreSQL 16 + Prisma (migrations as a release step)
- **Auth:** argon2id + TOTP MFA (mandatory for **all** staff roles, with a 72 h first-enrolment grace; step-up on sensitive actions), pinned-algorithm JWT (10 min) + rotating refresh with reuse detection, `__Host-` cookies, CSRF double-submit, per-account/per-IP login throttling; RBAC `ADMIN`, `CASHIER`, `WAITER`, `KITCHEN`. Guests browse via the QR token, then a **staff-opened table** (including one-tap approval of the guest's "I'm seated" request) or a **6-digit per-seating code** (never printed) activates the session; carried by cookie *or* a hashed URL token
- **Payments:** one aggregator (SSLCommerz *or* aamarPay) for card, bank and bKash/Nagad/Rocket — hosted checkout only (PCI **SAQ A**, no card data ever touches us); server-computed amounts, replay-proof webhooks, nightly reconciliation, MFA + dual control on refunds; cash with timeout + cashier confirm; mock adapter for local/test
- **Email:** Nodemailer (SMTP / Resend) with PDF bills
- **Deploy:** Docker Compose; Render / Railway / VPS behind HTTPS

## Repository layout (planned)

```
apps/web        Next.js PWA — customer, kitchen, waiter, cashier, admin route groups
apps/api        NestJS API + Socket.IO gateway, prisma/ (schema, migrations, seed)
packages/shared Shared TS types, zod schemas, socket event contracts, i18n keys
docs            Architecture, ERD, API spec, deployment, QR printing, WiFi captive portal
```

Only `apps/api/prisma/schema.prisma` and `docs/` exist so far; application code follows module-by-module approval.

## Security

The design targets **OWASP ASVS Level 2** with a full OWASP Top 10 mapping ([security.md](docs/security.md)): deny-by-default RBAC with a CI authorization matrix, nonce-based CSP + Trusted Types, hash-chained audit log, magic-byte + ClamAV upload pipeline, replay-proof payment webhooks, and an isolated guest WiFi VLAN that cannot reach staff apps, POS or printers. Because the guest WiFi puts a whole restaurant behind one address, every IP-keyed control is replaced by a table/device key for addresses inside `venueIpRanges` — a venue network is never blocked as a whole ([D-25](docs/decisions.md)). Go-live requires an independent penetration test — see [security-checklist.md](docs/security-checklist.md).

## Build order

1. ✅ Architecture + ERD + Prisma schema + security design (approved)
2. ✅ REST + WebSocket API specification ← **current gate**
3. Backend foundation (monorepo, config, Prisma, auth/RBAC, users, settings, audit)
4. Backend modules: tables/QR → menu → sessions/orders/ETA → waiter calls → billing/payments → reviews → games → analytics
5. Customer PWA
6. Kitchen / waiter / cashier screens
7. Admin screens
8. Seed data (10 tables, 30 items, analytics orders) + tests
9. Docker, deployment guide, QR printing, captive-portal WiFi setup

## Local development (once step 3 lands)

```bash
cp .env.example .env          # DATABASE_URL, JWT secrets, gateway keys, mail config
npm install                   # npm workspaces
npm run db:migrate            # prisma migrate dev
npm run db:seed               # 10 tables, 30 menu items, sample orders
npm run dev                   # web :3000, api :4000
```

Payment gateways run in **mock mode** until merchant credentials are supplied, so the full order → kitchen → pay → review flow is testable end-to-end without going live.
