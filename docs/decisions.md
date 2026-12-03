# Design decisions & review resolutions

Short ADR log. Each entry: the concern, the decision, and where it lives in the schema/docs.

## D-01 — Table activation requires a PIN, not just the QR

**Concern:** the QR token is static and printed, so a photo of a table card lets someone order from home.

**Decision:** the QR only unlocks **browsing**. Ordering, waiter calls, bill requests and payments require an activated session, and activation needs the **4-digit PIN printed on the same card**.

- `dining_tables.pin_hash` (argon2id) + `pin_rotated_at`; plaintext exists only on the card and in the admin's one-time generate/rotate response.
- `pin_fail_count` / `pin_locked_until` give a per-card lockout (`pin_max_attempts`, default 5; `pin_lock_minutes`, default 10). Because the counter lives on the table, not the session, clearing cookies doesn't reset it. Locks raise `table.pin_locked` to the waiter console.
- Fallbacks: staff can open the table (`session.origin = STAFF_OPEN`, gated by `allow_staff_open_table`), and an admin can switch PINs off entirely (`require_table_pin = false`).
- Rejected: an IP allowlist (breaks on mobile data and shared NAT). Not rejected forever — a restaurant-network CIDR check could be added as a *third* activation path without schema change.

**Where:** `docs/architecture.md` §4, `apps/api/prisma/schema.prisma` (`DiningTable`, `SessionOrigin`).

## D-02 — Session reachable from the URL, cart survives the cookie jar

**Concern:** captive-portal mini-browsers on phones often don't share cookies with the real browser, so the guest loses the cart on handoff.

**Decision:** every activated session also gets a **256-bit bearer token**, stored only as `table_sessions.client_token_hash`, exposed as `?st=` in the session URL and in `localStorage`.

- Cookie and URL token are interchangeable; the URL token has its own `client_token_expires_at`.
- The client rewrites the URL to carry `st` on first load so copy/paste or an "open in browser" handoff keeps the same session.
- Cart and notes live in `localStorage` keyed by table session, not in React state.
- Token is cleared on session close, never logged, `Referrer-Policy: same-origin`, and guest routes are `noindex`.

**Where:** `docs/architecture.md` §4/§9, `TableSession.clientTokenHash`.

## D-03 — Cash payments expire, cancel and de-duplicate

**Concern:** a guest taps "Pay Cash" and nobody confirms; the table is stranded in PAYING.

**Decision:** `payments.expires_at = now + cash_timeout_minutes` (default 10).

- A scheduler sweeps expired `PENDING` cash rows to `CANCELLED (TIMEOUT)`, drops the bill back to `OPEN`/`REQUESTED`, and releases the table from `PAYING`, emitting `payment.expired`.
- Guest can cancel an unconfirmed cash request (`cancelled_at`, `cancel_reason`); cashier can confirm as before.
- Repeat taps reuse the pending row under `SELECT … FOR UPDATE` (no duplicate rows) and are rate-limited to 3 per 10 min per session.
- Guarded in the service layer rather than with a `(bill_id, method, status)` unique index, because split-by-equal legitimately creates several CASH/PENDING rows for one bill.

**Where:** `docs/architecture.md` §7, `Payment.expiresAt/cancelledAt/cancelReason`, `RestaurantSettings.cashTimeoutMinutes`.

## D-04 — Settlement through an aggregator, not direct MFS APIs

**Concern:** bKash/Nagad/Rocket direct merchant APIs each need a separate provider agreement; the design implied they were just integrations to build.

**Decision:** **one agreement with SSLCommerz _or_ aamarPay**, whose hosted checkout carries card, bank and the three wallets. No direct provider integration.

- `payments.gateway` records the aggregator; `payments.method` records the guest's choice. The provider's reported brand wins on the receipt and mismatches are logged.
- One live aggregator per deployment (`PAYMENT_PROVIDER` env).
- The `PaymentAdapter` interface keeps a direct provider or second aggregator as a drop-in later — no API or table change.
- Refunds are manual in v1; the app records `REFUNDED` plus an audit note.

**Where:** `docs/architecture.md` §1/§7.

## D-05 — CSRF is enforced, not assumed from SameSite

**Concern:** `SameSite=Lax` is insufficient protection for cookie-authenticated staff mutations.

**Decision:** double-submit CSRF on every cookie-authenticated unsafe request: random value in a readable `csrf` cookie + `X-CSRF-Token` header, constant-time compare, bound to the refresh-token family; `SameSite=Strict` for staff cookies as defence in depth; `Origin`/`Referer` checks on all unsafe methods. Bearer `?st=` requests are exempt because they don't ride cookies.

**Where:** `docs/architecture.md` §4 (staff auth) and §9.

## D-06 — ETA is per station and based on measured times

**Concern:** `avg_prep_minutes(queue_ahead)` was vague, and one kitchen-wide "parallel slots" number ignores stations.

**Decision:** each menu item carries `station` (MAIN/GRILL/FRYER/DRINKS/DESSERT). The estimator uses the **median measured** `cooking_at → ready_at` per item over `prep_window_days` (falling back to `prep_time_minutes` under 5 samples), divides queued work by `station_capacity[station]`, takes the slowest station as the order ETA, and still lets a kitchen override win (`order_items.estimated_minutes`).

Displayed with a range, not false precision. Out of scope for v1: per-cook routing, dish dependencies, ML.

**Where:** `docs/architecture.md` §6, `MenuItem.station`, `RestaurantSettings.stationCapacity/prepWindowDays`.

## Open item — review point 7

The seventh point was cut off in the review message (it ended at "7."). Waiting on that text before treating this round as closed.
