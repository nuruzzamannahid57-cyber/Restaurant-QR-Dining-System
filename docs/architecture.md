# Restaurant QR Dining System — Architecture

Status: **Draft for approval** · Branch: `arena/114f6c63-restaurant-qr-dining-system`

## 1. Locked decisions

| Area | Decision |
|---|---|
| Backend | **NestJS** (TypeScript), REST + Socket.IO gateway |
| Repo | **npm workspaces monorepo** — `apps/web`, `apps/api`, `packages/shared` |
| Menu i18n | **Bilingual content in DB** — `name_en`/`name_bn`, `description_en`/`description_bn`; UI chrome also translated |
| Payments | **Gateway adapter interface** with SSLCommerz + aamarPay adapters, MFS (bKash/Nagad/Rocket) and Cash flows, and a **Mock gateway** for dev/test. Live credentials are env-configured later. |
| Database | PostgreSQL + Prisma |
| Realtime | Socket.IO (Redis adapter optional, off by default) |
| PDF | `pdfkit` (QR sheets + e-bills) — no headless Chromium, keeps images small |
| Email | Nodemailer transport; Resend via SMTP/API in production, JSON transport in dev |
| Auth | Staff: JWT access (15 min) + rotating refresh (7 days), httpOnly cookies. Guests: no login — signed table-token + short-lived session cookie |
| Money | `DECIMAL(12,2)`, currency code `BDT`, symbol `৳` rendered client-side |

## 2. High-level architecture

```mermaid
flowchart TB
    subgraph Guests["Guests (mobile)"]
        PWA[Customer PWA<br/>menu · cart · tracker · games · pay · review]
    end
    subgraph Staff["Staff devices"]
        KDS[Kitchen Display]
        WTR[Waiter console]
        CSH[Cashier console]
        ADM[Admin back office]
    end

    subgraph Edge["Edge"]
        RP[HTTPS reverse proxy<br/>Render / Railway / Nginx]
    end

    subgraph Web["apps/web — Next.js"]
        NEXT[App Router + Tailwind<br/>next-intl · PWA service worker]
    end

    subgraph API["apps/api — NestJS"]
        REST[REST controllers<br/>validation · RBAC · rate limits]
        WS[Socket.IO gateway<br/>rooms + event fan-out]
        SVC[Domain services<br/>orders · ETA · billing · games]
        JOBS[Scheduler<br/>booking auto-release · session expiry · ETA recompute]
        PAYADP[Payment adapters<br/>SSLCommerz · aamarPay · Mock · Cash]
        MAILER[Mailer + PDF<br/>bills · QR sheets]
    end

    DB[(PostgreSQL)]
    REDIS[(Redis — optional<br/>Socket.IO scale-out)]
    PG[SSLCommerz / aamarPay<br/>hosted checkout + IPN/webhook]
    MAIL[Resend / SMTP]
    RTR[MikroTik / UniFi / OpenWrt<br/>captive portal → table URL]

    PWA -->|HTTPS + WSS| RP
    KDS & WTR & CSH & ADM --> RP
    RP --> NEXT
    RP --> REST
    RP --> WS
    NEXT -->|server-side fetch / BFF| REST
    REST --> SVC
    WS --> SVC
    SVC --> DB
    JOBS --> DB
    SVC -. optional .-> REDIS
    WS -. optional .-> REDIS
    PAYADP -->|redirect + signed callback| PG
    MAILER --> MAIL
    RTR -. redirects after WiFi join .-> PWA
```

### Why this shape

- **One Next.js app serves all surfaces** (customer PWA + staff/admin consoles) with role-guarded route groups. One deployable frontend, one design system, shared i18n. Staff routes are code-split so the customer bundle stays small.
- **NestJS is a separate API** because Socket.IO, webhooks, schedulers and PDF generation need a long-lived Node process — not serverless route handlers. The same API serves REST and realtime.
- **PostgreSQL is the single source of truth.** Socket.IO is a notification layer only; every event is derived from a committed DB transaction, so a reconnecting client can always re-sync via REST.
- **No Redis required** for a single-instance restaurant deployment. The Socket.IO Redis adapter and a shared rate-limit store are enabled by env when scaling horizontally.

## 3. Repository layout

```
├── apps/
│   ├── web/                  # Next.js PWA (customer + staff + admin)
│   │   ├── app/[locale]/     # next-intl locale segment (en, bn)
│   │   │   ├── (customer)/   # t/[token], menu, cart, track, games, pay, review
│   │   │   ├── (kitchen)/    # KDS queue
│   │   │   ├── (waiter)/     # calls, cash alerts, tables
│   │   │   ├── (cashier)/    # floor, payments
│   │   │   └── (admin)/      # dashboard, menu, tables/QR, users, settings
│   │   └── lib/              # api client, socket client, offline cart (IndexedDB)
│   └── api/                  # NestJS
│       ├── prisma/           # schema.prisma, migrations, seed.ts
│       └── src/
│           ├── modules/
│           │   ├── auth/         # staff JWT, refresh rotation, RBAC guards
│           │   ├── users/        # staff CRUD, roles
│           │   ├── settings/     # restaurant, VAT, WiFi, games flags
│           │   ├── tables/       # tables, token issue/revoke, QR PDF
│           │   ├── sessions/     # guest sessions, token binding, expiry
│           │   ├── menu/         # categories, items, add-ons, spicy options
│           │   ├── orders/       # rounds, status machine, ETA
│           │   ├── kitchen/      # KDS queue, item status, ETA adjust
│           │   ├── waiter-calls/ # call/ack/done + rate limit
│           │   ├── billing/      # bill build, VAT/service/discount, split
│           │   ├── payments/     # adapters, webhooks, idempotency, cash
│           │   ├── reviews/      # dish/restaurant/staff, moderation
│           │   ├── games/        # rooms, moves, leaderboard, prizes
│           │   ├── analytics/    # DoD/MoM/YoY, exports
│           │   ├── audit/        # audit log interceptor + viewer
│           │   ├── mail/         # Nodemailer/Resend + PDF bills
│           │   └── realtime/     # Socket.IO gateway, rooms, emitters
│           └── common/       # decorators, filters, pipes, throttles
├── packages/shared/          # TS types, socket event names/payloads, zod schemas, i18n keys
├── docs/                     # architecture, ERD, API spec, deployment, QR/WiFi guides
└── docker-compose.yml
```

## 4. Identity, sessions and table tokens

### Table token
- `tables.token` = 128-bit random, base64url (`crypto.randomBytes(16)`), unique. URL: `https://domain/t/{token}`.
- Admin can **regenerate** (new token, old links die) or **revoke** (`token_revoked_at`). Regenerating also invalidates the previous token.
- The token is a bearer capability, not a password: it is stored as-is so admins can re-download the same QR PDF, and it is never logged.

### Guest session
1. `GET /t/{token}` → API validates token (exists, active, not revoked) and creates/loads a `table_session`.
2. Response sets two httpOnly cookies:
   - `qr_session` — signed session id (HMAC), `SameSite=Lax`, TTL = `session_ttl_minutes` (default 4 h, sliding on activity).
   - `qr_table` — table id + token fingerprint, so a session cannot be replayed against a different table.
3. Every guest mutation requires: valid session cookie **and** session bound to the table in the URL **and** table token still valid. Revoking a token kills all its sessions on next request.
4. Session closes on full payment, cashier force-close, or expiry. Closed sessions are read-only (bill/review links remain valid via a separate signed receipt token).

### Staff auth
- Email + password (bcrypt/argon2), JWT access token (15 min) + rotating refresh token (7 days, hashed in `refresh_tokens`, reuse detection revokes the family).
- RBAC guard on every staff route: `ADMIN`, `CASHIER`, `WAITER`, `KITCHEN`. Admin-only: users, settings, menu writes, analytics, moderation.

## 5. Realtime design (Socket.IO)

### Rooms
| Room | Members | Purpose |
|---|---|---|
| `session:{id}` | guest devices at one table | order status, ETA, waiter-call status, bill/payment status, menu availability |
| `table:{id}` | guest + staff watching a table | table status changes |
| `kitchen` | KITCHEN, ADMIN | new orders, item status, queue/ETA recompute |
| `waiters` | WAITER, ADMIN | waiter calls, cash alerts |
| `cashier` | CASHIER, ADMIN | bill requests, cash alerts, payment confirmations |
| `floor` | CASHIER, WAITER, ADMIN | floor-map status deltas |
| `game:{roomId}` | the two tables in a room | moves, presence, result |
| `games:lobby` | all guests | open-room list, leaderboard updates |

### Event catalog (server → client)
| Event | Payload (summary) | Trigger |
|---|---|---|
| `order.placed` | order + items | guest places a round |
| `order.status_changed` | orderId, from, to | kitchen/waiter transition |
| `order.item_status_changed` | orderItemId, status, eta | per-item KDS action |
| `order.eta_updated` | orderId, estimatedMinutes, estimatedReadyAt | ETA recompute / kitchen adjust |
| `menu.availability_changed` | item/add-on id, isAvailable | admin toggle (broadcast to all guests) |
| `waiter_call.created` / `.updated` | call + table number + elapsed | guest call, ack, done |
| `bill.requested` / `bill.updated` | bill summary | request bill, discount, split |
| `payment.updated` | paymentId, status, method | gateway callback, cashier confirm |
| `table.status_changed` | tableId, status | floor view |
| `game.room_updated` / `game.move` / `game.finished` | room state | gameplay |
| `leaderboard.updated` | top N | game result |

Client → server events are limited and validated: `game.move`, `game.join`, `game.leave`, `presence.ping`. All ordering/payment mutations go through REST (auditable, idempotent); sockets only carry server-authored facts.

### Consistency rules
- Emit **after** the DB transaction commits (outbox-style: services return events, gateway flushes post-commit).
- Every payload includes `version`/`updatedAt`; clients treat socket events as hints and re-fetch on mismatch or reconnect.

## 6. Ordering and ETA

### Order state machine
`PLACED → ACCEPTED → COOKING → READY → SERVED`, plus `CANCELLED` (allowed from PLACED/ACCEPTED; kitchen or admin only after COOKING). Each transition writes `order_status_events` and emits realtime events. Item-level status mirrors the same enum so one round can be partially ready.

### Rounds and combined bill
- Each "Place order" creates one `Order` (round N) under the active `table_session`.
- The session has exactly one open `Bill`; rounds roll into it. Bill closes when fully paid.

### ETA algorithm (v1, deterministic and explainable)
```
on new/updated order:
  queue = count of order_items in PLACED/ACCEPTED/COOKING ahead of this order (FIFO by placed_at)
  parallel_slots = settings.kitchen_parallel_slots (default 3)
  for each item:
      own = item.prep_time_minutes (snapshot at order time)
      wait = ceil(queue_ahead / parallel_slots) * avg_prep_minutes(queue_ahead)
      item.eta = own + wait
  order.eta = max(item.eta)
  estimated_ready_at = now + order.eta
```
- Recomputed on: order placed, any item status change, kitchen manual ETA override, cancellation.
- Kitchen can set an explicit ETA per order/item (`estimated_minutes` override); overrides win over the computed value until the next manual change.
- Broadcast `order.eta_updated` to the session room on every change. The customer tracker shows per-item progress + a live countdown.

## 7. Billing and payments

### Bill build
`subtotal = Σ(item unit price × qty + add-ons)` across all non-cancelled rounds. `vat = subtotal × settings.vat_percent`, `service_charge = subtotal × settings.service_charge_percent`, `total = subtotal + vat + service_charge − discount`. Rates are **snapshotted on the bill** so later settings changes don't rewrite open bills.

### Split bill
- **Equal:** N shares → N `Payment` rows with `split_type=EQUAL`, `split_share_index/count`.
- **By items:** `payment_items` allocates order items (or quantities) to a payment; the UI prevents allocating more than remains unpaid.
- Bill becomes `PAID` when `amount_paid >= total`; table returns to `FREE` and session closes.

### Online (SSLCommerz / aamarPay / MFS)
1. `POST /payments/initiate` with `Idempotency-Key` → creates `Payment(INITIATED)` and returns the gateway hosted-checkout URL.
2. Customer pays on the gateway page (we never see card data).
3. Gateway redirects back **and** calls the IPN/webhook. We verify the signature/hash, re-query the gateway's validation API where supported, and match `gateway_transaction_id` + amount + currency.
4. Transition is idempotent: `UPDATE ... WHERE status <> 'SUCCESS'`; duplicate webhooks are no-ops. Success → `payment.updated` to session/cashier rooms, bill recompute, e-bill email.

### Cash
`POST /payments/cash` → `Payment(PENDING, CASH)` + realtime alert to `waiters` and `cashier` with table number and amount → cashier `POST /payments/:id/confirm` → `SUCCESS`, bill closes, table `FREE`.

### Mock gateway (dev/test)
A `MockAdapter` simulates the redirect/callback with a configurable success/failure/delay, so the full order→pay→review flow is testable without credentials.

## 8. Games

- Pluggable `Game` catalog (`TICTACTOE`, `TRIVIA`, `RPS`, `MEMORY`) with per-game `min/max players` and an `is_active` kill-switch (admin setting + per-game).
- `game_rooms` hold authoritative `state` JSON; the server validates every move (turn order, legal move, win detection). Clients never send state, only intents.
- No free-text chat. Only a fixed preset-emoji reaction event (rate-limited).
- Leaving: `left_at` set, room closes or forfeits; opponent is notified. Stale rooms are swept by the scheduler.
- Leaderboard: daily points from `game_players.result/score`; optional `coupons` issued by admin as prizes.

## 9. Security and non-functional

- **Validation:** `class-validator` DTOs on every REST input; zod schemas shared with the web app; Prisma parameterized queries.
- **Rate limits:** global IP throttle + per-session limits (waiter calls: 1 per 60 s per reason, max 3 open; orders: 10 rounds/session/hour; game reactions: 1/2 s).
- **Webhooks:** signature verification, timestamp tolerance, idempotency keys, raw-body capture; no card data stored or logged.
- **Headers/CORS:** Helmet, strict CORS to the web origin, HTTPS-only cookies in production.
- **Audit:** interceptor logs menu/price/availability changes, settings, payment transitions, table token regeneration — with actor, entity, before/after JSON, IP.
- **Offline/PWA:** app-shell precache, stale-while-revalidate menu, cart persisted in IndexedDB; mutations are blocked with a clear "you're offline" state (no fake queued orders). Target <2 s on 4G via route-level code splitting and image optimization.
- **Accessibility:** semantic landmarks, focus management, `aria-live` for order/call status, 44 px touch targets, AA contrast, full keyboard support on staff screens.

## 10. Deployment topology

- **Docker:** `web` (Next.js standalone), `api` (NestJS), `postgres:16`. Optional `redis` profile for scale-out.
- **Render/Railway:** managed Postgres + two services; `render.yaml`/Railway config included. Webhook URLs must be publicly reachable.
- **VPS:** `docker compose up -d` behind Nginx/Caddy with Let's Encrypt.
- Migrations run as a release step (`prisma migrate deploy`); seed is opt-in (`SEED=true`).

## 11. Testing strategy (detail in test plan)

- **API unit/integration:** Jest + Supertest against a disposable Postgres (order state machine, ETA, bill math, split allocation, webhook idempotency/signature, RBAC matrix, rate limits).
- **Web:** React Testing Library for cart/tracker/i18n; Playwright e2e for the critical path: scan → order → KDS accept/cook/ready → request bill → mock pay → review → admin moderation.
- **Realtime:** socket.io-client integration tests asserting room fan-out for orders, calls and games.

## 12. Proposed build order (approval gates)

1. ✅ Architecture + ERD + Prisma schema (this document)
2. Backend foundation: monorepo scaffold, config, Prisma, auth/RBAC, users, settings, audit
3. Backend feature modules: tables/QR → menu → sessions/orders/ETA → waiter calls → billing/payments → reviews → games → analytics
4. Customer PWA
5. Kitchen / waiter / cashier screens
6. Admin screens
7. Seed script + tests
8. Docker + deployment guide + README (QR printing, captive portal, payment setup)

Each step is reviewed before the next begins.