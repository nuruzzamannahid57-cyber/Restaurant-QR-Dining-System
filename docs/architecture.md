# Restaurant QR Dining System — Architecture

Status: **Draft for approval** · Branch: `arena/114f6c63-restaurant-qr-dining-system`

## 1. Locked decisions

| Area              | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend           | **NestJS** (TypeScript), REST + Socket.IO gateway                                                                                                                                                                                                                                                                                                                                                                                                   |
| Repo              | **npm workspaces monorepo** — `apps/web`, `apps/api`, `packages/shared`                                                                                                                                                                                                                                                                                                                                                                             |
| Menu i18n         | **Bilingual content in DB** — `name_en`/`name_bn`, `description_en`/`description_bn`; UI chrome also translated                                                                                                                                                                                                                                                                                                                                     |
| Payments          | **Aggregator-only settlement** — one agreement with SSLCommerz _or_ aamarPay carries card, bank and bKash/Nagad/Rocket; no direct provider APIs. Adapter interface (`PaymentAdapter`) keeps a direct provider or a second aggregator as a drop-in later, plus a **Mock adapter** for dev/test. Refunds are manual in v1.                                                                                                                            |
| Database          | PostgreSQL + Prisma                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Realtime          | Socket.IO (Redis adapter optional, off by default)                                                                                                                                                                                                                                                                                                                                                                                                  |
| PDF               | `pdfkit` (QR sheets + e-bills) — no headless Chromium, keeps images small                                                                                                                                                                                                                                                                                                                                                                           |
| Email             | Nodemailer transport; Resend via SMTP/API in production, JSON transport in dev                                                                                                                                                                                                                                                                                                                                                                      |
| Auth              | Staff: argon2id + **mandatory TOTP MFA for every staff role** (configurable first-enrolment grace) + step-up MFA on sensitive actions; pinned-algorithm JWT (10 min) + rotating refresh with reuse detection, `__Host-` httpOnly cookies, CSRF double-submit, per-account/per-IP login throttling. Guests: no login — QR token for **browsing only**, staff-open or per-seating PIN activates; session carried by cookie **and** a hashed URL token |
| Money             | `DECIMAL(12,2)`, currency code `BDT`, symbol `৳` rendered client-side                                                                                                                                                                                                                                                                                                                                                                               |
| Table activation  | **Staff-open by default**; optional **6-digit per-seating PIN** (argon2id, single-use, 15-min TTL, shown only on the staff console, never printed). Per-IP + per-table lockout, one-tap clear/re-issue                                                                                                                                                                                                                                              |
| Kitchen ETA       | Per-station queue (MAIN/GRILL/FRYER/DRINKS/DESSERT) over **measured** cooking times, capacity factors, kitchen override wins                                                                                                                                                                                                                                                                                                                        |
| Security baseline | **OWASP ASVS L2** target, full Top-10 mapping in [security.md](security.md); CSP + Trusted Types, hash-chained audit log, hosted-checkout-only payments (SAQ A), ClamAV-gated uploads                                                                                                                                                                                                                                                               |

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
│           │   ├── analytics/    # DoD/MoM/YoY, exports (formula-escaped)
│           │   ├── audit/        # hash-chained audit interceptor + verifier
│           │   ├── uploads/      # magic-byte check, re-encode, ClamAV, quarantine
│           │   ├── mail/         # Nodemailer/Resend + PDF bills (header-safe)
│           │   ├── realtime/     # Socket.IO gateway, room authz, emitters
│           │   └── security/     # CSP/headers, CSRF, log scrubber, MFA guards
│           └── common/       # decorators, filters, pipes, throttles, zod schemas
├── packages/shared/          # TS types, socket event names/payloads, zod schemas, i18n keys
├── docs/                     # architecture, ERD, security, checklist, deployment, decisions
└── docker-compose.yml
```

## 4. Identity, sessions and table tokens

### Table token

- `tables.token` = 128-bit random, base64url (`crypto.randomBytes(16)`), unique. URL: `https://domain/t/{token}`.
- Admin can **regenerate** (new token, old links die) or **revoke** (`token_revoked_at`). Regenerating also invalidates the previous token.
- The token is a bearer capability, not a password: it is stored as-is so admins can re-download the same QR PDF, and it is never logged.

### Why the token alone is not enough

A printed token is static and photographable, so possession of the QR proves nothing about presence. The token therefore only unlocks **browsing**: menu, games spectator view, restaurant info. Ordering, waiter calls, bill requests and payments all require an **activated session**, and activation requires a second factor that a photo doesn't carry.

### Table activation — staff-open by default, per-seating PIN as fallback

An earlier draft printed a 4-digit PIN **on the same card as the QR**, which made the card self-defeating: one photo captured both secrets, and a PIN that never changed was valid indefinitely. Both faults are fixed.

**Default path — staff opens the table.** When a party is seated, the waiter or cashier taps **Open table** in the console. That creates the `table_session` with `origin = STAFF_OPEN` and returns the guest-facing session URL (encoded in a short link/QR the guest can scan from the staff tab if needed). Nothing is printed, nothing is reused, and a photo of the wall card grants browsing only.

**Guest-initiated — "I'm seated" (D-23).** A guest can ask for attention instead of flagging someone down: while the table has no active session, the guest page shows an **I'm seated** button.

- `POST /t/{token}/seating-request` → `seating_requests` row (`PENDING`, `expires_at = now + seating_request_ttl_minutes`, default 10) and a `seating.requested` event to the `waiters`/`floor` rooms.
- The waiter console shows **"Table N — ready to be seated"** with the request age and an optional party size, ordered oldest-first. **Approve** is one tap → creates the `STAFF_OPEN` session, marks the request `APPROVED` (`resolved_by_id`, `resolved_at`), emits `seating.approved`, and hands the guest straight into the menu. **Decline** marks it `DECLINED` and returns the guest to the menu-only view.
- **Rate limit:** one request per **2 minutes per table** (`seating_request_cooldown_seconds`, 120). A second tap inside the window returns the existing pending request instead of creating a new one, so double-tapping or two guests at the table can't spam the console.
- **Auto-expiry:** a sweep marks `PENDING` rows past `expires_at` as `EXPIRED` and emits `seating.expired`; the guest sees "no one has come yet — call a waiter" and the button reappears. Stale requests never accumulate in the queue.
- **Abuse budget (D-24, keyed by traffic class in D-25):** every request records its `source` (`VENUE` / `OFF_SITE`) and the HMAC'd budget key it counts against (`seating_request_budgets`).
  - **Off-site** → keyed **per IP**. Declines and expiries add strikes; at the configured limit (default 3) that address is blocked for the configured window (default 60 min) and gets a generic 429.
  - **Venue** (source inside `venueIpRanges`) → keyed **per device + table** (`X-Device-Id`, falling back to the table). A venue address is **never** blocked as a whole: fifty tables on the guest WiFi each keep their own budget, and only the device that keeps spamming stops — IP-keying the venue would let one guest degrade service for the entire restaurant.
  - Blocks never touch the table or other keys, and a manager can lift one. The console shows the standing per row ("3 declined · 4 expired", fingerprint prefix) and ranks **on-site requests above off-site ones**, labelling the latter "off-site" rather than hiding it.
- **Audited:** approvals record the resolving staff user (`seating.approved` in the audit chain, action `session.opened_from_request`), so "who seated this table" is answerable.
- If a table already has an active session, the request is rejected (`TABLE_ALREADY_OCCUPIED`) — the guest should just reload the page.

**Fallback path — per-seating PIN.** If staff are busy, the console can issue a code for that seating:

- **6 digits**, generated with `crypto.randomInt` from a 1,000,000 space, stored as an **argon2id** hash in `table_sessions.activation_pin_hash`.
- **Single-use** (`activation_pin_used_at`), **15-minute TTL** (`activation_pin_expires_at`, `pin_ttl_minutes`), bound to the seating — not to the table and not to the card.
- Shown **only on the waiter/cashier console** (`activation_pin_issued_by_id` records who issued it); given verbally or written on a slip. It is never part of the printed QR card, and regenerating a seating's PIN invalidates the previous one.
- Flow: `POST /t/{token}/activate { pin }` → constant-time verify against the _current_ seating's PIN → success sets `activated_at`, `activation_pin_used_at`, `origin = GUEST_PIN`, table `OCCUPIED`.
- Because the code is per-seating and short-lived, a photographed card is worthless and a PIN overheard at one seating cannot be replayed at the next.

**Lockout that can't be weaponised (ADR D-08/D-25).** The key follows the traffic class: venue failures count per device+table, off-site failures per IP. Three counters, three different jobs:

| Counter                                                           | Scope                  | Purpose                                                                                                                                |
| ----------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `activation_attempts (table_id, created_at)`                      | per table              | history & waiter visibility                                                                                                            |
| `activation_attempts (ip_hash, created_at)`                       | per IP (HMAC, not raw) | off-site only — venue traffic is keyed by `budget_key_hash` (device+table) instead                                                     |
| `dining_tables.activation_fail_count` / `activation_locked_until` | per table              | **only raised by venue traffic or by an IP already associated with that table**, capped at `activation_table_lock_minutes` (default 5) |

A remote attacker spraying codes from elsewhere hits the per-IP ceiling (`activation_max_attempts_per_ip`, default 10/hour) and backoff, and **cannot** drive the table into a locked state — so the guests physically at table 7 never get locked out by someone at home. Exponential backoff (`activation_backoff_base_seconds`, doubling per failure, capped at 60 s) is applied before the comparison and returned as `Retry-After`; there is no CAPTCHA, since a proof-of-work challenge on a 1-in-10⁶ guess adds no security over the attempt ceiling and hurts a hungry guest on 3G.

- **Waiter console action:** one tap — **Clear lock / re-issue PIN** — resets the table counters, drops the table lock and mints a fresh seating PIN. Audited (`auth.pin_reissued`, `auth.lock_cleared`) with actor and table.
- Every attempt writes an `ActivationAttempt` row (`SUCCESS`, `WRONG_PIN`, `EXPIRED_PIN`, `ALREADY_USED`, `LOCKED`, `RATE_LIMITED`) so spikes raise the alert in `docs/security.md` §13.
- Network-IP allowlisting remains rejected as an _activation_ gate (mobile data, shared NAT) — it is used only as an optional **admin console** allowlist.

### Guest session

1. `GET /t/{token}` validates the token (exists, active, not revoked) and renders the menu in **unactivated** mode.
2. `POST /t/{token}/activate` creates the session and returns:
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

| Room            | Members                        | Purpose                                                                       |
| --------------- | ------------------------------ | ----------------------------------------------------------------------------- |
| `session:{id}`  | guest devices at one table     | order status, ETA, waiter-call status, bill/payment status, menu availability |
| `table:{id}`    | guest + staff watching a table | table status changes                                                          |
| `kitchen`       | KITCHEN, ADMIN                 | new orders, item status, queue/ETA recompute                                  |
| `waiters`       | WAITER, ADMIN                  | waiter calls, cash alerts                                                     |
| `cashier`       | CASHIER, ADMIN                 | bill requests, cash alerts, payment confirmations                             |
| `floor`         | CASHIER, WAITER, ADMIN         | floor-map status deltas                                                       |
| `game:{roomId}` | the two tables in a room       | moves, presence, result                                                       |
| `games:lobby`   | all guests                     | open-room list, leaderboard updates                                           |

### Event catalog (server → client)

| Event                                               | Payload (summary)                                                     | Trigger                                     |
| --------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------- |
| `order.placed`                                      | order + items                                                         | guest places a round                        |
| `order.status_changed`                              | orderId, from, to                                                     | kitchen/waiter transition                   |
| `order.item_status_changed`                         | orderItemId, status, eta                                              | per-item KDS action                         |
| `order.eta_updated`                                 | orderId, estimatedMinutes, estimatedReadyAt                           | ETA recompute / kitchen adjust              |
| `menu.availability_changed`                         | item/add-on id, isAvailable                                           | admin toggle (broadcast to all guests)      |
| `waiter_call.created` / `.updated`                  | call + table number + elapsed                                         | guest call, ack, done                       |
| `bill.requested` / `bill.updated`                   | bill summary                                                          | request bill, discount, split               |
| `payment.updated`                                   | paymentId, status, method                                             | gateway callback, cashier confirm           |
| `payment.expired`                                   | paymentId, billId, reason                                             | cash timeout sweeper, guest cancel          |
| `session.activated`                                 | sessionId, tableNumber, origin                                        | PIN or staff activation                     |
| `session.closed`                                    | sessionId, reason                                                     | bill paid, staff close, expiry              |
| `table.pin_locked`                                  | tableId, lockedUntil                                                  | too many failed activation attempts         |
| `seating.requested`                                 | requestId, tableId, tableNumber, partySize, createdAt                 | guest taps "I'm seated"                     |
| `seating.approved` / `seating.declined`             | requestId, tableId, sessionId, resolvedBy                             | waiter one-tap approve/decline              |
| `seating.expired`                                   | requestId, tableId                                                    | 10-minute expiry sweep                      |
| `seating.standing_changed`                          | keyType (IP_ADDRESS\|DEVICE_TABLE), fingerprint, counts, blockedUntil | a budget key blocked or cleared (D-24/D-25) |
| `table.status_changed`                              | tableId, status                                                       | floor view                                  |
| `game.room_updated` / `game.move` / `game.finished` | room state                                                            | gameplay                                    |
| `leaderboard.updated`                               | top N                                                                 | game result                                 |

Client → server events are limited and validated: `game.move`, `game.join`, `game.leave`, `presence.ping`. All ordering/payment mutations go through REST (auditable, idempotent); sockets only carry server-authored facts.

### Socket security

- **Authenticate on connect:** staff sockets present the access token (verified, algorithm pinned); guest sockets present the signed session cookie or `?st=` token. Unauthenticated sockets may receive nothing but `menu.availability_changed`.
- **Authorize every room join server-side:** a guest may join only `session:{their sessionId}`, `table:{their tableId}` and `game:{roomId}` where they are a player; staff joins are gated by role. A join request with a foreign id is rejected and counted (`socket.join_denied`).
- **Hardening:** strict origin check, `maxHttpBufferSize` capped (encrypted/per-message size limits), per-socket event rate limits (moves, reactions), every inbound payload schema-validated with zod, abuse → disconnect + temporary ban. No client-supplied state is trusted in games; the server validates turn order, legality and win conditions.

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

**Client-supplied money is ignored.** `POST /payments/initiate` accepts an amount only so the client can display it; the value that is charged is always recomputed from `order_items` inside the transaction. If the request amount differs from the server total, the request is rejected with `AMOUNT_MISMATCH` and logged as an anomaly — no partial charge, no "fix it later". The same rule applies to tips, discounts and split shares: all derived server-side.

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

### Concurrency and reconciliation

- **Row locks:** every bill mutation runs in a transaction that takes `SELECT … FOR UPDATE` on the `bills` row (and on `payments` rows it touches), with `SERIALIZABLE` retry for the split-allocation path. Two waiters confirming cash for the same bill, or a webhook racing a cashier, cannot both succeed: the second sees the already-paid state and returns the final result idempotently.
- **Replay store:** `processed_webhook_events` has a unique `(provider, external_event_id)`; the insert happens before any state change, so a replayed (even re-signed) IPN is a no-op.
- **Nightly reconciliation:** at 02:00 a job pulls the aggregator's settlement report per business date, writes a `reconciliation_runs` row with expected vs settled totals, mismatch count and detail JSON, and alerts on any difference. `MATCHED` is recorded too — silence only means something if a clean run is also visible.
- **Refunds/voids/discounts:** admin-only, reason required, MFA step-up, and a second approver above `dual_control_refund_threshold` / for large discounts (`refunds`, `bills.discount_approved_by_id`, `bills.discount_second_approver_id`). Every state change writes a hash-chained audit entry.
- **Fraud limits:** `max_payment_attempts_per_session` caps retries, velocity is checked per card-less method and per IP, and repeated `AMOUNT_MISMATCH`/failed attempts raise an alert rather than silently retrying.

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

Full threat model, per-threat controls and the OWASP Top 10 / ASVS L2 mapping live in **[security.md](security.md)**; the pre-launch gates live in **[security-checklist.md](security-checklist.md)**; infrastructure and venue-network hardening in **[deployment.md](deployment.md)**. Summary of what this architecture relies on:

| Layer    | Control (detail in security.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input    | zod/`class-validator` with `forbidNonWhitelisted` on every DTO; UUID/range/length checks; Prisma parameterized queries only (`$queryRawUnsafe`/`$executeRawUnsafe` banned by ESLint); no `exec`/`eval`/dynamic `require`                                                                                                                                                                                                                                                                                   |
| Output   | Nonce-based CSP without `unsafe-inline`, Trusted Types, `nosniff`, `frame-ancestors 'none'`, `Referrer-Policy: same-origin`; user text rendered as text, never `dangerouslySetInnerHTML`                                                                                                                                                                                                                                                                                                                   |
| Access   | Deny-by-default RBAC guard + policy layer; every guest query scoped by server-side `session_id`+`table_id`; CI authorization matrix fails on any unguarded route; optional Postgres RLS as layer 2                                                                                                                                                                                                                                                                                                         |
| Identity | argon2id (tuned), 12-char minimum, breached-password check; TOTP MFA mandatory for **all four staff roles** with a bounded first-enrolment grace (`mfaEnrolmentGraceHours`, default 72 h) + step-up on price/refund/user/PIN changes; pinned-algorithm JWT (10 min) + rotating refresh with reuse detection; `__Host-` cookies; login throttled by **account+IP pair** with a class-aware per-IP ceiling (20/min venue, 10/5 min off-site) and per-account lockout with backoff as the main defence (D-11) |
| Money    | Hosted checkout only (SAQ A); amounts always recomputed server-side and compared to the gateway's; webhook signature + re-query + event-id replay store; row locks/serializable bill transactions; idempotency keys; nightly reconciliation; MFA + dual control on refunds/discounts                                                                                                                                                                                                                       |
| Files    | Magic-byte allowlist, size cap, server-side re-encode, random names, no SVG, ClamAV quarantine, served from object storage on a separate cookieless host                                                                                                                                                                                                                                                                                                                                                   |
| Realtime | Auth on connect, server-side room authorization, origin check, payload caps, per-event rate limits, schema-validated events, server-authoritative game state                                                                                                                                                                                                                                                                                                                                               |
| Audit    | Hash-chained append-only `audit_logs` (actor, before/after, request id) for money, menu, user and settings changes; tamper evidence via chain verification                                                                                                                                                                                                                                                                                                                                                 |
| Privacy  | Minimal collection (email only for e-bill), configurable retention (`session_retention_days`, `bill_email_retention_days`), anonymisation job, export/delete on request                                                                                                                                                                                                                                                                                                                                    |

- **Offline/PWA:** app-shell precache, stale-while-revalidate menu, cart persisted in `localStorage` keyed by table session (survives the cookie-jar switch); mutations are blocked with a clear "you're offline" state (no fake queued orders). Target <2 s on 4G via route-level code splitting and image optimization. Ordering and payment keep working if games/analytics are down (see §13).
- **Accessibility:** semantic landmarks, focus management, `aria-live` for order/call status, 44 px touch targets, AA contrast, full keyboard support on staff screens.

## 10. Availability, degradation and observability

- **Rate limits, three tiers:** edge (WAF/CDN), API (per IP / per session / per account / per device), and per feature — orders 10 rounds/hour/session, waiter calls 1/60 s per reason and 3 open, payments `max_payment_attempts_per_session` (5), activation backoff plus a per-key ceiling, reviews 1 per item per session, game rooms 3 concurrent per table.
- **Venue traffic is never IP-keyed (D-25).** For requests whose resolved address is inside `RestaurantSettings.venueIpRanges`, every IP-keyed limit and strike is replaced by `tableId` + device (or session) keys. A venue address can front an entire restaurant, so an IP-keyed budget there converts one guest's abuse into an outage for everyone. The client address is resolved only through trusted proxies — `X-Forwarded-For` is read from the right, and only when the peer is in `TRUSTED_PROXY_CIDRS` (D-26).
- **Hard caps:** request body limits (1 MB JSON, 5 MB image), 10 s upstream timeouts, pagination capped at 100 rows, analytics queries bounded by date range and cost limits (no unbounded aggregates).
- **Graceful degradation:** games and analytics are isolated modules — if the games gateway or the reporting queries fail, ordering, kitchen, payment and review paths keep serving. Menu reads come from a cached snapshot so a DB hiccup doesn't take down browsing.
- **Observability:** structured JSON logs with `request_id` propagated to the client error page; metrics for order latency, payment success rate, webhook failures, activation failures; alerts listed in security.md §13.

## 11. Deployment topology

- **Docker:** `web` (Next.js standalone), `api` (NestJS), `postgres:16`. Optional `redis` profile for scale-out.
- **Render/Railway:** managed Postgres + two services; `render.yaml`/Railway config included. Webhook URLs must be publicly reachable.
- **VPS:** `docker compose up -d` behind Nginx/Caddy with Let's Encrypt.
- Migrations run as a release step (`prisma migrate deploy`); seed is opt-in (`SEED=true`).

## 12. Testing strategy (detail in test plan)

- **API unit/integration:** Jest + Supertest against a disposable Postgres (order state machine, ETA, bill math, split allocation, webhook idempotency/signature, RBAC matrix, rate limits).
- **Web:** React Testing Library for cart/tracker/i18n; Playwright e2e for the critical path: scan → order → KDS accept/cook/ready → request bill → mock pay → review → admin moderation.
- **Realtime:** socket.io-client integration tests asserting room fan-out for orders, calls and games, plus **negative** cases — a guest socket cannot join another table's session room, and a WAITER socket cannot join `cashier`.
- **Security suites (blocking CI):** authorization matrix (role × endpoint × ownership, fails if a route has no policy), IDOR probes on every id-bearing route, SQLi/XSS payload corpus, CSRF forgery, activation lockout-not-wearable regression (D-08), **venue-traffic invariants** (50 tables on one venue address all seat, one spamming device is blocked and the others are not — [test-cases/venue-traffic.md](test-cases/venue-traffic.md)), webhook forgery/replay/amount-tamper, concurrent double-pay race, EICAR upload quarantine, log-scrub (no POW/token/PIN in logs). Details in [security.md](security.md) §14.

## 13. Proposed build order (approval gates)

1. ✅ Architecture + ERD + Prisma schema (this document)
2. Backend foundation: monorepo scaffold, config, Prisma, auth/RBAC, users, settings, audit
3. Backend feature modules: tables/QR → menu → sessions/orders/ETA → waiter calls → billing/payments → reviews → games → analytics
4. Customer PWA
5. Kitchen / waiter / cashier screens
6. Admin screens
7. Seed script + tests
8. Docker + deployment guide + README (QR printing, captive portal, payment setup)

Each step is reviewed before the next begins.
