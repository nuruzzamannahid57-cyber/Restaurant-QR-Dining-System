# Restaurant QR Dining System

A production-ready, mobile-first QR dining platform for a single restaurant: guests scan a table QR, browse a bilingual (English / বাংলা) menu, order in multiple rounds, track cooking live, call a waiter, play a table-vs-table game, split and pay the bill (bKash / Nagad / Rocket, card or bank via SSLCommerz or aamarPay, or cash), and leave a moderated review. Staff get a kitchen display, waiter console, cashier console and an admin back office.

Currency: **BDT (৳)** · Languages: **English + বাংলা** · Status: **Step 1 (architecture, ERD, schema) — review round 1 applied, awaiting approval**

## Docs

| Document | Contents |
|---|---|
| [docs/architecture.md](docs/architecture.md) | System diagram, repo layout, session & table-token model, realtime design, order state machine, ETA algorithm, billing/payments, games, security, deployment topology, build order |
| [docs/erd.md](docs/erd.md) | ER diagrams per domain (identity/floor, menu/ordering, billing/reviews, games) plus snapshot, uniqueness and index notes |
| [docs/decisions.md](docs/decisions.md) | ADR log — table-activation PIN, URL session token, cash timeout, aggregator settlement, CSRF, per-station ETA |
| [apps/api/prisma/schema.prisma](apps/api/prisma/schema.prisma) | Prisma schema — 28 models, 20 enums, validated with the Prisma 6.19 schema validator |

## Stack

- **Web:** Next.js (App Router) + React + Tailwind CSS, PWA (installable, offline menu/cart), `next-intl` for en/bn
- **API:** NestJS + TypeScript, REST for mutations, Socket.IO for realtime
- **Data:** PostgreSQL 16 + Prisma (migrations as a release step)
- **Auth:** JWT access + rotating refresh tokens, RBAC — `ADMIN`, `CASHIER`, `WAITER`, `KITCHEN`, with double-submit CSRF on cookie mutations; guests browse via the QR token then activate with the **4-digit PIN on the table card**, and carry the session by cookie *or* a hashed URL token
- **Payments:** one aggregator (SSLCommerz *or* aamarPay) for card, bank and bKash/Nagad/Rocket, cash with timeout + cashier confirm, and a mock adapter for local/test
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

## Build order

1. Architecture + ERD + Prisma schema ← **current gate**
2. REST + WebSocket API specification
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
