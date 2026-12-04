# Socket.IO event catalog

Companion to [openapi.yaml](openapi.yaml). REST owns every state change; sockets carry **server-authored facts after a commit**. A client can always rebuild its view from REST, so a dropped socket is a latency problem, never a correctness one.

Socket.IO v4, default path `/socket.io`, one namespace (`/`). Version `1.0` of this contract; breaking payload changes bump it.

---

## 1. Connection & authentication

```ts
// Staff
io('https://qr.bhojondine.com', {
  path: '/socket.io',
  transports: ['websocket'],
  auth: { token: accessToken }, // same JWT as REST, verified on connect
});

// Guest
io('https://qr.bhojondine.com', {
  path: '/socket.io',
  transports: ['websocket'],
  auth: { sessionToken: st }, // ?st= value; cookie is used when present
  withCredentials: true,
});
```

| Control            | Behaviour                                                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication     | Staff: access token verified on connect (algorithm pinned, `exp` checked). Guest: session cookie or `st` token; the session must be `ACTIVE`. Unauthenticated sockets connect but may only receive `menu.availability_changed`. |
| Expiry             | A staff socket is disconnected when its access token expires (≤ 10 min) unless refreshed via `auth.refresh` before expiry; a guest socket dies with its session.                                                                |
| Origin             | `Origin` allowlist checked in `allowRequest`; mismatches are rejected before the handshake completes.                                                                                                                           |
| Payload cap        | `maxHttpBufferSize: 16 KiB`. Oversized frames disconnect the socket.                                                                                                                                                            |
| Payload validation | Every inbound event is parsed with zod; unknown fields are rejected (`additionalProperties: false`). Invalid payloads emit `error` and are counted; repeated offenders are disconnected.                                        |
| Room authorization | Server-side on every `join`, never trusted from the client. See §3.                                                                                                                                                             |
| Rate limits        | Per socket, sliding window, see §5. Exceeding → `error` then disconnect on repeat.                                                                                                                                              |
| Heartbeat          | `pingInterval 20 s`, `pingTimeout 20 s`; server disconnects silent sockets and drops their room membership.                                                                                                                     |
| Abuse              | A socket that trips 3 rate limits or 5 invalid payloads in 10 minutes is disconnected and its IP throttled for 10 minutes.                                                                                                      |

`connect_error` reasons: `UNAUTHENTICATED`, `SESSION_INACTIVE`, `ORIGIN_NOT_ALLOWED`, `TOO_MANY_CONNECTIONS` (max 2 sockets per session, 5 per staff account), `RATE_LIMITED`.

---

## 2. Envelope

Every server→client event uses one envelope so clients can order and dedupe:

```jsonc
{
  "eventId": "b0f2c1d4-9a3e-4a5f-8d0e-6c1b2a3d4e5f", // unique per emit
  "type": "order.status_changed",
  "version": 2, // monotonic per aggregate (order/bill/session/table/room)
  "emittedAt": "2026-12-03T12:31:04.512Z",
  "room": "session:5f0c…",
  "data": {/* event-specific, below */},
}
```

Client rules:

- Treat `version` as the authority for ordering; ignore an envelope whose `version` is ≤ the last applied for that aggregate.
- Dedupe on `eventId` (at-least-once delivery).
- On `reconnect`, do **not** trust cached state: re-fetch the relevant REST snapshot (`GET /sessions/current`, `GET /orders/{id}`, `GET /staff/floor`, `GET /bills/current`), then resume applying events.

---

## 3. Rooms and who may join

| Room                  | Join authorization                                                      | Receives                                                                    |
| --------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `session:{sessionId}` | Guest: the session in their cookie/`st`. Staff: any (role-gated).       | Order, bill, payment, waiter-call and session events for that table session |
| `table:{tableId}`     | Guest: their own table. Staff: any.                                     | Table status changes (floor tile updates)                                   |
| `kitchen`             | `KITCHEN`, `ADMIN` only                                                 | New orders, item transitions, ETA, queue updates                            |
| `waiters`             | `WAITER`, `ADMIN`                                                       | Waiter calls, cash confirmations, seating requests                          |
| `cashier`             | `CASHIER`, `ADMIN`                                                      | Bill requests, payments, cash confirmations, reconciliation alerts          |
| `floor`               | `WAITER`, `CASHIER`, `ADMIN`                                            | Table status deltas for the floor map                                       |
| `game:{roomId}`       | Guests seated in that room (as `game_players`); staff observers by role | Moves, state, result                                                        |
| `games:lobby`         | Any active guest session                                                | Open-room list and leaderboard                                              |
| `user:{userId}`       | The account itself                                                      | Its own device/session revocation notices                                   |

A join attempt for a room the caller doesn't own fails with `error { code: "FORBIDDEN_ROOM" }` and increments `socket.join_denied` (alerted at volume).

---

## 4. Server → client events

### 4.1 Orders

| Event                       | Room(s)                            | Payload `data`                                                                                                                                                                                                      |
| --------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `order.placed`              | `session:{id}`, `kitchen`, `floor` | `{ orderId, orderNumber, tableNumber, roundNumber, status: "PLACED", items: [{ orderItemId, name: {en,bn}, quantity, station, spicyLabel, specialNote }], subtotal, estimatedMinutes, estimatedReadyAt, placedAt }` |
| `order.status_changed`      | `session:{id}`, `kitchen`, `floor` | `{ orderId, orderNumber, from, to, changedBy: { id, role }, changedAt }`                                                                                                                                            |
| `order.item_status_changed` | `session:{id}`, `kitchen`          | `{ orderId, orderItemId, name, from, to, estimatedReadyAt }`                                                                                                                                                        |
| `order.eta_updated`         | `session:{id}`, `kitchen`          | `{ orderId, estimatedMinutes, estimatedReadyAt, source: "COMPUTED" \| "KITCHEN_OVERRIDE", items: [{ orderItemId, estimatedReadyAt }] }`                                                                             |
| `kitchen.queue_updated`     | `kitchen`                          | `{ station, activeCount, oldestPlacedAt, depthByStation: { MAIN, GRILL, FRYER, DRINKS, DESSERT } }` — debounced to 1/s                                                                                              |

### 4.2 Menu

| Event                       | Room(s)                                        | Payload `data`                                                                                                                                                 |
| --------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `menu.availability_changed` | broadcast (all sockets, incl. unauthenticated) | `{ menuItemId, isAvailable, until: string \| null, changedAt }` or `{ addOnId, isAvailable }`. Clients patch their local menu; a full refetch is not required. |

### 4.3 Waiter calls

| Event                 | Room(s)                            | Payload `data`                                                                                                                |
| --------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `waiter_call.created` | `waiters`, `floor`, `session:{id}` | `{ callId, tableNumber, sessionId, reason, note, createdAt, ageSeconds: 0 }`                                                  |
| `waiter_call.updated` | `waiters`, `floor`, `session:{id}` | `{ callId, tableNumber, status, acknowledgedBy?: { id, name }, doneBy?: { id, name }, acknowledgedAt?, doneAt?, ageSeconds }` |

### 4.4 Seating (including per-IP standing)

| Event                      | Room(s)                                          | Payload `data`                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `seating.requested`        | `waiters`, `floor`                               | `{ requestId, tableId, tableNumber, partySize, note, source: "VENUE"\|"OFF_SITE", createdAt, expiresAt, standing: { keyType: "IP_ADDRESS"\|"DEVICE_TABLE", fingerprint, declinedCount, expiredCount, approvedCount, blockedUntil }, queuePosition }` — `source` drives the "off-site" badge and the on-site-first ordering; the standing shows "3 declined, 4 expired" for the key in question |
| `seating.approved`         | `waiters`, `floor`, `table:{id}`, `session:{id}` | `{ requestId, tableId, tableNumber, sessionId, resolvedBy: { id, name }, resolvedAt }`                                                                                                                                                                                                                                                                                                         |
| `seating.declined`         | `waiters`, `floor`, `table:{id}`                 | `{ requestId, tableId, tableNumber, resolvedBy, resolvedAt, standing: { keyType, fingerprint, declinedCount, expiredCount, blockedUntil } }`                                                                                                                                                                                                                                                   |
| `seating.expired`          | `waiters`, `floor`, `table:{id}`                 | `{ requestId, tableId, tableNumber, expiredAt, standing: { keyType, fingerprint, expiredCount, blockedUntil } }`                                                                                                                                                                                                                                                                               |
| `seating.standing_changed` | `waiters`, `floor`                               | `{ keyType: "IP_ADDRESS"\|"DEVICE_TABLE", fingerprint, declinedCount, expiredCount, approvedCount, blockedUntil, blockReason }` — emitted when a key is blocked or cleared, so the console can grey out a serial requester without re-listing                                                                                                                                                  |

### 4.5 Sessions, tables, activation

| Event                    | Room(s)                            | Payload `data`                                                                                                                                   |
| ------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `session.activated`      | `session:{id}`, `floor`            | `{ sessionId, tableId, tableNumber, origin: "STAFF_OPEN"\|"GUEST_PIN", activatedAt }`                                                            |
| `session.closed`         | `session:{id}`, `floor`, `cashier` | `{ sessionId, tableId, tableNumber, reason: "PAID"\|"STAFF_CLOSED"\|"EXPIRED", closedAt }`                                                       |
| `session.pin_issued`     | `waiters`, `floor`                 | `{ tableId, tableNumber, expiresAt, issuedBy }` — **never the PIN itself**; the code is returned only in the REST response to the issuing device |
| `table.status_changed`   | `table:{id}`, `floor`              | `{ tableId, tableNumber, from, to, since }`                                                                                                      |
| `table.pin_locked`       | `waiters`, `floor`                 | `{ tableId, tableNumber, lockedUntil, failCount }`                                                                                               |
| `table.pin_lock_cleared` | `waiters`, `floor`                 | `{ tableId, tableNumber, clearedBy: { id, name }, pinIssued: boolean }`                                                                          |

### 4.6 Billing & payments

| Event                         | Room(s)                                       | Payload `data`                                                                                             |
| ----------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `bill.requested`              | `cashier`, `waiters`, `floor`, `session:{id}` | `{ billId, tableNumber, total, requestedAt }`                                                              |
| `bill.updated`                | `session:{id}`, `cashier`                     | `{ billId, status, subtotal, vatAmount, serviceChargeAmount, discountAmount, total, amountPaid, version }` |
| `payment.updated`             | `session:{id}`, `cashier`, `waiters`          | `{ paymentId, billId, method, gateway, status, amount, paidAt?, failureReason? }`                          |
| `payment.expired`             | `session:{id}`, `cashier`, `waiters`          | `{ paymentId, billId, tableNumber, reason: "TIMEOUT"\|"GUEST_CANCELLED", cancelledAt }`                    |
| `cash.confirmation_requested` | `waiters`, `cashier`                          | `{ paymentId, billId, tableNumber, amount, expiresAt, attemptNumber }`                                     |

### 4.7 Games

| Event                 | Room(s)                                           | Payload `data`                                                                                            |
| --------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `game.room_updated`   | `game:{roomId}`, `games:lobby` (open/closed only) | `{ roomId, code, gameCode, status, players: [{ playerId, tableNumber, score, result }], state, version }` |
| `game.move`           | `game:{roomId}`                                   | `{ roomId, moveNumber, playerId, tableNumber, moveType, payload, stateVersion }`                          |
| `game.finished`       | `game:{roomId}`, `games:lobby`                    | `{ roomId, code, winnerTableNumber, players, finishedAt }`                                                |
| `leaderboard.updated` | `games:lobby`                                     | `{ date, top: [{ rank, tableNumber, points }] }`                                                          |

### 4.8 Administrative

| Event                   | Room(s)                            | Payload `data`                                                                                                                             |
| ----------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `security.alert`        | `user:{adminId}` for ADMIN sockets | `{ severity: "INFO"\|"HIGH"\|"CRITICAL", kind, message, at }` — e.g. audit chain break, reconciliation mismatch, webhook signature failure |
| `staff.session_revoked` | `user:{userId}`                    | `{ sessionId, reason }` — client must log out immediately                                                                                  |

---

## 5. Client → server events

Only four; everything else is REST.

| Event           | Payload                                                                                                                   | Ack                                  | Authorization                   | Limit                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------- | ----------------------- |
| `room.join`     | `{ room: "session"\|"table"\|"kitchen"\|"waiters"\|"cashier"\|"floor"\|"games:lobby"\|"game:{code}", targetId?: string }` | `{ ok }` / `{ error }`               | Server-side per §3              | 10 / minute             |
| `room.leave`    | `{ room, targetId? }`                                                                                                     | `{ ok }`                             | Own membership only             | 10 / minute             |
| `game.move`     | `{ roomCode, moveType, payload }` (same schema as `POST /games/moves`)                                                    | `{ ok, stateVersion }` / `{ error }` | Player in that room, their turn | 1 / 500 ms, 60 / minute |
| `presence.ping` | `{}`                                                                                                                      | `{ ok, serverTime }`                 | Any authenticated socket        | 1 / 10 s                |

**Not provided on purpose:** no chat, no free-text messages, no client-authored state, no custom broadcast. Game reactions are a fixed emoji set delivered through `game.move` with `moveType: "REACTION"` — there is no arbitrary string channel (ADR D-16).

Rejected events respond through the ack (`{ ok: false, error: { code, message } }`) and, for protocol-level problems, a separate `error` event:

```jsonc
{
  "type": "error",
  "data": { "code": "RATE_LIMITED", "message": "Slow down", "retryAfterMs": 1500 },
}
```

Codes: `FORBIDDEN_ROOM`, `UNKNOWN_ROOM`, `INVALID_PAYLOAD`, `NOT_YOUR_TURN`, `ILLEGAL_MOVE`, `ROOM_FULL`, `RATE_LIMITED`, `SESSION_INACTIVE`.

---

## 6. Delivery guarantees & recovery

| Property          | Guarantee                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| Ordering          | Per aggregate via `version`; global ordering is **not** guaranteed.                                         |
| Delivery          | At-least-once; dedupe on `eventId`.                                                                         |
| Emission point    | After the DB transaction commits (events are flushed post-commit, not inside it). A rollback emits nothing. |
| Loss on reconnect | Expected. Clients refetch REST snapshots listed in §2, then resume.                                         |
| Fan-out           | Per-room; a guest never receives another table's events, including at the envelope level.                   |
| Multi-instance    | Optional Redis adapter; without it, a single API instance serves all sockets (default for one venue).       |
| Backpressure      | Slow consumers are dropped after 30 s of unflushed buffering rather than growing memory.                    |

---

## 7. Security mapping

| Threat                                                      | Control here                                                                                                                                             |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seat-of-pants rate limiting by IP on a shared venue network | Seating standing travels with its `keyType`, so the console shows device+table budgets for venue traffic and IP budgets only for off-site traffic (D-25) |
| Eavesdropping on other tables (BOLA)                        | Room authorization server-side; sockets are scoped to the authenticated session/table                                                                    |
| Cross-site socket hijack (CSWSH)                            | `Origin` allowlist in `allowRequest`; `st`/token in `auth` payload, not cookies-only                                                                     |
| Forged game results                                         | Server-authoritative state; every move validated; clients never send state                                                                               |
| Replay/flood                                                | Per-event limits, payload caps, disconnect + IP throttle on repeat                                                                                       |
| Token leakage in logs                                       | Socket ids and room names are logged; tokens are not. `session.pin_issued` never carries the PIN                                                         |
| Data minimisation                                           | Guest sockets learn their own table number and menu; no other guest identities are broadcast                                                             |
