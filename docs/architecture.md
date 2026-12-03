# Restaurant QR Dining System — Architecture

Status: **Draft for approval** · Branch: `arena/114f6c63-restaurant-qr-dining-system`

## 1. Locked decisions

| Area | Decision |
|---|---|
| Backend | **NestJS** (TypeScript), REST + Socket.IO gateway |
| Repo | **npm workspaces monorepo** — `apps/web`, `apps/api`, `packages/shared` |
| Menu i18n | **Bilingual content in DB** — `name_en`/`name_bn`, `description_en`/`description_bn`; UI chrome also translated |
| Payments | **Aggregator-only settlement** — one agreement with SSLCommerz *or* aamarPay carries card, bank and bKash/Nagad/Rocket; no direct provider APIs. Adapter interface (`PaymentAdapter`) keeps a direct provider or a second aggregator as a drop-in later, plus a **Mock adapter** for dev/test. Refunds are manual in v1. |
| Database | PostgreSQL + Prisma |
| Realtime | Socket.IO (Redis adapter optional, off by default) |
| PDF | `pdfkit` (QR sheets + e-bills) — no headless Chromium, keeps images small |
| Email | Nodemailer transport; Resend via SMTP/API in production, JSON transport in dev |
| Auth | Staff: JWT access (15 min) + rotating refresh (7 days), httpOnly cookies + CSRF double-submit. Guests: no login — static per-table QR token for **browsing only**, then a 4-digit card PIN activates a session; session carried by cookie **and** a hashed URL token |
| Money | `DECIMAL(12,2)`, currency code `BDT`, symbol `৳` rendered client-side |
| Table activation | **4-digit PIN printed on the table card** (argon2id hash + per-table lockout), with staff-open as a fallback and an admin kill-switch |
| Kitchen ETA | Per-station queue (MAIN/GRILL/FRYER/DRINKS/DESSERT) over **measured** cooking times, capacity factors, kitchen override wins |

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

### Why the token alone is not enough
A printed token is static and photographable, so possession of the QR proves nothing about presence. The token therefore only unlocks **browsing**: menu, games spectator view, restaurant info. Ordering, waiter calls, bill requests and payments all require an **activated session**, and activation requires a second factor that a photo doesn't carry.

### Table activation (PIN on the card)
- Each table card prints the QR **and** a 4-digit activation PIN (e.g. `Table 7 · PIN 4921`). `tables.pin_hash` holds an argon2id hash; the plaintext exists only on the printed card and in the one-time response when an admin generates or rotates it.
- Flow: `POST /sessions/activate { pin }` with the token cookie/param → rate-limited, constant-time hash compare → on success create `table_session(origin=GUEST_PIN)`, set `tables.status = OCCUPIED`, reset `pin_fail_count`.
- **Brute-force guard:** 4 digits is only 10,000 combinations, so `pin_fail_count` increments per table and `pin_locked_until` locks activation for `pin_lock_minutes` after `pin_max_attempts`. Locks are surfaced to the waiter console ("Table 7 locked — verify guest"). The waiter/cashier can clear the lock.
- **Fallback:** if a guest can't read the PIN, a waiter can activate the session from their console (`origin=STAFF_OPEN`), controlled by `allow_staff_open_table`.
- Admin can disable PINs entirely (`require_table_pin = false`) for venues that prefer staff-opened tables; the session model is identical either way.
- Rotating the PIN invalidates the old card; rotation is audited. Table status resets the PIN only on regeneration, not on session close, so a card stays valid all day.
- A network-IP allowlist was considered and rejected: it breaks for guests on mobile data and for venues behind shared NAT.

### Guest session
1. `GET /t/{token}` validates the token (exists, active, not revoked) and renders the menu in **unactivated** mode.
2. `POST /sessions/activate` creates the session and returns:
   - `qr_session` — httpOnly, signed session id, `SameSite=Lax`, TTL = `session_ttl_minutes` (default 4 h, sliding on activity).
   - `qr_table` — table id + token fingerprint, so a session cannot be replayed against a different table.
   - `clientToken` — a 256-bit random bearer, stored **hashed** in `table_sessions.client_token_hash`, also embedded in the session URL (`/t/{token}/menu?st={clientToken}`) and in `localStorage`.
3. **URL fallback (cookies are unreliable in this environment).** Captive-portal mini-browsers on Android/iOS frequently keep a separate cookie jar from the real browser, so a guest can lose their session when the page opens in Safari/Chrome. Any request presenting `?st=` (or `X-Session-Token`) is accepted if the hash matches and `client_token_expires_at` is in the future — no cookie needed. On first sale of a cookie-based request the client silently rewrites the URL to carry `st`, so a copy/paste or a re-open in another browser still lands on the same table session. Cart and notes stay in `localStorage`, keyed by table session, so a lost cookie never loses the cart.
4. Every guest mutation requires: valid session (cookie **or** client token) **and** session bound to the table in the URL **and** table token still valid and session `ACTIVE`.
5. Revoking a table token kills its sessions on next request. Closing a session clears `client_token_hash` so old links are inert; the receipt/bill/review link uses a separate short-lived signed token.
6. Session closes on full payment, cashier force-close, or expiry. Closed sessions are read-only.

### Staff auth
- Email + password (bcrypt/argon2), JWT access token (15 min) + rotating refresh token (7 days, hashed in `refresh_tokens`, reuse detection revokes the family).
- RBAC guard on every staff route: `ADMIN`, `CASHIER`, `WAITER`, `KITCHEN`. Admin-only: users, settings, menu writes, analytics, moderation.
- **CSRF:** staff cookies are `SameSite=Strict` and every state-changing staff request must carry a double-submit CSRF token — a random value in a non-httpOnly `csrf` cookie plus a matching `X-CSRF-Token` header, compared in constant time and bound to the refresh-token family. `SameSite` is treated as defence in depth, never as the control. Login and refresh are exempt only because they issue a new token; they are still origin-checked. Guest `?st=` tokens are bearer capabilities and are never sent with cookies, so they are not CSRFable; guest cookie mutations still carry the same double-submit token.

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
| `payment.expired` | paymentId, billId, reason | cash timeout sweeper, guest cancel |
| `session.activated` | sessionId, tableNumber, origin | PIN or staff activation |
| `session.closed` | sessionId, reason | bill paid, staff close, expiry |
| `table.pin_locked` | tableId, lockedUntil | too many failed activation attempts |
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

### ETA algorithm (v1 — per-station queue, measured times)
The first draft used one kitchen-wide "parallel slots" number and a hand-wavy `avg_prep_minutes(queue_ahead)`. That ignores stations (a drink doesn't wait for the grill) and used a guess where the system already records the truth. v1 now works per station:

```
measured(item)  = median(cooking_at → ready_at) for that menu_item over the last prep_window_days
                  (falls back to menu_items.prep_time_minutes when n < 5 samples)
capacity(s)     = settings.station_capacity[s] ?? kitchen_parallel_slots
for each station s that has items in this order:
    ahead(s)    = Σ measured(i) for committed items on s placed before this order
    wait(s)     = ahead(s) / capacity(s)
    item.eta    = wait(s) + measured(item)          # time until that dish is ready
order.eta       = max(item.eta across stations)      # order ready when the slowest dish is
estimated_ready_at = placed_at + order.eta
```

- **Committed** means an item in `PLACED`/`ACCEPTED`/`COOKING`; `READY`/`SERVED`/`CANCELLED` leave the queue, so the ETA tightens as the kitchen actually clears work. Division by capacity models cooks working in parallel rather than a strict FIFO sum.
- Recomputed on: order placed, any item status change, a kitchen ETA override, cancellation, and a 60 s scheduler tick while anything is in `COOKING`.
- **Kitchen override wins:** `order_items.estimated_minutes` (and `orders.estimated_minutes`) set by the kitchen take precedence over the computed value until the next manual change or a `READY` transition. Overrides are audited and broadcast like any other change.
- Broadcast `order.eta_updated` to the session room on every change; the tracker shows per-item progress plus a countdown that has a **±** hint ("~12–18 min") rather than false precision when sample counts are low.
- Deliberately out of scope for v1: per-cook routing, order batching/dependency (e.g. bread only after curry), and ML forecasting. The measured-median + capacity model is explainable to staff, and any new station is a `station_capacity` key away.

## 7. Billing and payments

### Bill build
`subtotal = Σ(item unit price × qty + add-ons)` across all non-cancelled rounds. `vat = subtotal × settings.vat_percent`, `service_charge = subtotal × settings.service_charge_percent`, `total = subtotal + vat + service_charge − discount`. Rates are **snapshotted on the bill** so later settings changes don't rewrite open bills.

### Split bill
- **Equal:** N shares → N `Payment` rows with `split_type=EQUAL`, `split_share_index/count`.
- **By items:** `payment_items` allocates order items (or quantities) to a payment; the UI prevents allocating more than remains unpaid.
- Bill becomes `PAID` when `amount_paid >= total`; table returns to `FREE` and session closes.

### Settlement route: aggregator only (decided)
bKash, Nagad and Rocket each require a **separate merchant agreement** with the provider — direct APIs are not something the app can just "support". The decision is therefore:

- **One commercial agreement: an aggregator — SSLCommerz or aamarPay.** Its hosted checkout carries cards, bank, and the MFS options; the aggregator settles with the wallets. To the guest, "bKash" is still a button; behind it we open the aggregator checkout with the wallet pre-selected.
- **No direct bKash/Nagad/Rocket integrations.** The adapter interface stays open (`PaymentAdapter`), so adding a direct provider later is a new adapter plus credentials — the API surface, `payments` rows and webhooks don't change.
- `payments.gateway` records which aggregator handled it (`SSLCOMMERZ` / `AAMARPAY`); `payments.method` records what the guest chose (`BKASH`, `NAGAD`, `ROCKET`, `BANK`, `CARD`). If the aggregator reports a different wallet than requested, the webhook payload's brand wins on the receipt and the mismatch is logged.
- Only **one** aggregator is enabled per deployment (`PAYMENT_PROVIDER` env). Running two live is supported but pointless before merchant onboarding is done for both.
- Consequence to plan for: refunds are manual (aggregator dashboards). v1 records `REFUNDED` status and an audit note; it does not call a refund API.

### Online flow
1. `POST /payments/initiate` with `Idempotency-Key` → creates `Payment(INITIATED)` with `expires_at` and returns the aggregator's hosted-checkout URL.
2. Customer pays on the aggregator page (we never see card or wallet credentials).
3. Aggregator redirects back **and** calls the IPN/webhook. We verify the signed hash, re-query the aggregator's validation API (`validationApi` / transaction status) rather than trusting the callback, and match `gateway_transaction_id` + amount + currency + bill.
4. Transition is idempotent: `UPDATE ... WHERE status <> 'SUCCESS'`; duplicate webhooks are no-ops. Success → `payment.updated` to session/cashier rooms, bill recompute, e-bill email. A late success for an already-expired `INITIATED` row is still honoured (money is money) and reconciles the bill.

### Cash — timeout, cancel and retry rules
`POST /payments/cash` → `Payment(PENDING, CASH, expires_at = now + cash_timeout_minutes)` + realtime alert to `waiters` and `cashier` with table number and amount.
- Cashier `POST /payments/:id/confirm` → `SUCCESS`, bill closes, table `FREE`.
- **Guard against repeat taps:** a second tap while a pending cash payment exists does **not** create a new row — it returns the existing one with its remaining TTL, and the endpoint is rate-limited (3 taps / 10 min per session). The guest UI shows "waiting for staff" instead of a live button.
- **Timeout:** a scheduler job sweeps `PENDING` cash payments past `expires_at` → `CANCELLED` with `cancel_reason = TIMEOUT`, the bill drops back to `OPEN`/`REQUESTED`, the table leaves `PAYING`, and the guest sees "nobody confirmed — tap to retry or call a waiter". Alerts fire to `waiters`/`cashier` so a missed table gets noticed.
- **Guest cancel:** `POST /payments/:id/cancel` is allowed while `PENDING` (guest changed their mind or is paying by card instead) and is idempotent.
- Repeats reuse the bill row under a `SELECT … FOR UPDATE`, so two devices can't both open a live cash request.

### Mock gateway (dev/test)
A `MockAdapter` simulates the redirect, signed callback and validation query with configurable success/failure/delay, so the full order→pay→review flow is testable without credentials. It is enabled by `PAYMENT_PROVIDER=mock` and refused when `NODE_ENV=production`.

## 8. Games

- Pluggable `Game` catalog (`TICTACTOE`, `TRIVIA`, `RPS`, `MEMORY`) with per-game `min/max players` and an `is_active` kill-switch (admin setting + per-game).
- `game_rooms` hold authoritative `state` JSON; the server validates every move (turn order, legal move, win detection). Clients never send state, only intents.
- No free-text chat. Only a fixed preset-emoji reaction event (rate-limited).
- Leaving: `left_at` set, room closes or forfeits; opponent is notified. Stale rooms are swept by the scheduler.
- Leaderboard: daily points from `game_players.result/score`; optional `coupons` issued by admin as prizes.

## 9. Security and non-functional

- **Validation:** `class-validator` DTOs on every REST input; zod schemas shared with the web app; Prisma parameterized queries.
- **Table activation:** argon2id PIN hash, constant-time compare, per-table attempt counter + lockout, locks visible to staff and clearable only by a staff role. Browsing is public; only activation unlocks mutations.
- **CSRF:** double-submit token on all cookie-authenticated mutations (staff and guest); `SameSite=Strict` for staff cookies, `Lax` for guest; constant-time compare; token bound to the refresh family. Bearer `?st=` requests are exempt because they never ride cookies, and cross-origin `Origin`/`Referer` checks run on every unsafe method.
- **Session-token hygiene:** the URL session token is 256-bit, stored hashed, expires independently of the cookie, is cleared on session close, and is never written to logs, analytics, or `Referer`-leaking third-party requests (`Referrer-Policy: same-origin`). URLs carrying `st` are excluded from link previews (`X-Robots-Tag: noindex`).
- **Rate limits:** global IP throttle + per-session limits (waiter calls: 1 per 60 s per reason, max 3 open; orders: 10 rounds/session/hour; activation: 5 PIN attempts then lock; cash taps: 3 / 10 min; game reactions: 1/2 s).
- **Webhooks:** signature verification, timestamp tolerance, idempotency keys, raw-body capture, server-side re-validation with the aggregator; no card or wallet credentials stored or logged.
- **Headers/CORS:** Helmet, strict CORS to the web origin, HTTPS-only cookies in production, `Referrer-Policy: same-origin`, `X-Robots-Tag: noindex` on guest routes.
- **Audit:** interceptor logs menu/price/availability changes, settings, payment transitions, table token **and PIN** regeneration, PIN lockouts cleared, ETA overrides — with actor, entity, before/after JSON, IP.
- **Offline/PWA:** app-shell precache, stale-while-revalidate menu, cart persisted in `localStorage` keyed by table session (survives the cookie-jar switch); mutations are blocked with a clear "you're offline" state (no fake queued orders). Target <2 s on 4G via route-level code splitting and image optimization.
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