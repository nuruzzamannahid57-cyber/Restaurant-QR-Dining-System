# Test case: venue traffic must never be blocked as a whole (D-25)

**Requirement.** With `venueIpRanges` configured, fifty distinct tables on one venue address can all request seating, while a single spamming device is blocked — and only that device. Off-site requests keep strict per-IP rules and are ranked below on-site requests.

**Runs in:** `apps/api/test/venue-traffic.spec.ts` (Step 3 scaffold; Jest + Supertest against a disposable Postgres, `X-Forwarded-For` driven through a trusted-proxy peer).
**Blocks CI:** yes — tagged `@security`, part of the suite that fails the build (`security.md` §14, checklist 1.13).
**Tickets:** D-24 (budget), D-25 (keying), D-26 (proxy trust).

---

## 1. Fixtures

| Fixture | Value |
|---|---|
| `venueIpRanges` | `["10.20.0.0/16"]` — the guest WiFi |
| Trusted proxy peer | `10.0.0.5` (test `TRUSTED_PROXY_CIDRS=10.0.0.0/24`), so `X-Forwarded-For` is honoured |
| Untrusted peer | `203.0.113.9` (direct internet client) |
| Tables | 50 rows, tokens seeded, all `FREE`, none activated |
| Device ids | `dev-table-A`, `dev-table-B`, … one per table; plus `dev-spammer` |
| `seatingRequestCooldownSeconds` | `0` for the burst test (cooldown itself is asserted separately) |
| `seatingRequestIpStrikeLimit` | `3` |
| `seatingRequestIpBlockMinutes` | `60` |

## 2. Cases

### V1 — 50 tables on the venue IP all get through

For each of the 50 tables, `POST /t/{token}/seating-request` with:

```
X-Forwarded-For: 10.20.7.42          # same address for every request
X-Device-Id:     dev-table-{n}
```

Assertions:

- **50 × 201**, zero `429`, zero `SEATING_IP_BLOCKED` — the venue address as a whole was never throttled.
- Every body has `source: "VENUE"` and `standing.keyType: "DEVICE_TABLE"`.
- `seating_request_budgets` contains **50 `DEVICE_TABLE` rows and 0 `IP_ADDRESS` rows** — no IP budget was ever created for `10.20.7.42`.
- `GET /staff/seating-requests` returns 50 rows, all `source: VENUE`, ordered by `createdAt` ascending.
- The waiter console payload carries `venueTrafficConfigured: true`.

### V2 — one spamming device on that same venue IP is blocked, others are not

Four requests in sequence from table 7 with `X-Device-Id: dev-spammer`, each one **declined** by staff (a decline is what earns a strike):

```
for i in 1..4:
  r = POST /t/table-07/seating-request  (X-Device-Id: dev-spammer)
  201 → POST /staff/seating-requests/{r.id}/decline
```

Assertions:

- Attempts 1–3 create requests; attempt 4 returns **429 `SEATING_IP_BLOCKED`**.
- `seating_request_budgets` has exactly one blocked row: `keyType DEVICE_TABLE`, `tableId = table-07`, `declinedCount = 3`, `blockedUntil > now`, `blockReason = "STRIKE_LIMIT"`.
- **The other 49 tables are untouched:** a fresh request from `dev-table-08` (or any non-spamming device) on the **same** `10.20.7.42` returns **201**.
- **No `IP_ADDRESS` budget exists** for `10.20.7.42`, blocked or otherwise.
- `seating.standing_changed` was emitted once, for the device key only.
- Clearing it (`DELETE /staff/seating-budgets/{fingerprint}?keyType=DEVICE_TABLE`) lets `dev-spammer` request again; the counter resets and the clear is audited.

### V3 — off-site traffic keeps the strict per-IP rule

Four requests from `203.0.113.9` with **four different** `X-Device-Id` values (i.e. trying to dodge the device key), each declined:

- First three → `201` with `source: "OFF_SITE"`, `standing.keyType: "IP_ADDRESS"`.
- Fourth → **429 `SEATING_IP_BLOCKED`**, even though the device id changed — the key is the address, as designed.
- One `IP_ADDRESS` budget row exists, `blockedUntil > now`; **no** `DEVICE_TABLE` rows were created for these requests.
- A venue address (`10.20.7.42`) is **unaffected** by this block.

### V4 — ranking and labelling in the waiter console

Seed: one off-site request created first, then one venue request.

- `GET /staff/seating-requests` returns the **venue** request **before** the older off-site one (on-site first, then oldest).
- The off-site row is labelled `source: OFF_SITE` so the console can render the "off-site" badge.
- `blockedKeyCount` counts both key types.

### V5 — `X-Forwarded-For` spoofing cannot buy venue treatment (D-26)

| Peer | Header | Expected |
|---|---|---|
| Untrusted `203.0.113.9` | `X-Forwarded-For: 10.20.0.1` | Classified **OFF_SITE** (header ignored; peer used) |
| Trusted `10.0.0.5` | `X-Forwarded-For: 198.51.100.7, 10.0.0.5` | **OFF_SITE** (rightmost untrusted hop = `198.51.100.7`) |
| Trusted `10.0.0.5` | `X-Forwarded-For: 10.20.4.4` | **VENUE** |
| Trusted `10.0.0.5` | `X-Forwarded-For: <garbage>` | **OFF_SITE**, peer address used, no 500 |
| Trusted `10.0.0.5` | absent header | Peer address used; classified by peer |

Assertions: a spoofed venue claim from an untrusted peer never yields `DEVICE_TABLE` keying, never relaxes a limit, and logs `traffic.classification_mismatch` for alerting.

### V6 — activation lockout follows the same rule

- 6 wrong PINs from 6 **different** devices on the venue IP against table 12: the table may lock (short, per D-08) but **no `IP_ADDRESS` budget or throttle** applies to `10.20.7.42`; table 13 on the same address still activates normally.
- 6 wrong PINs from one device at table 12: that device+table key carries the backoff; table 12's other devices are unaffected until the table lock trips.
- From an off-site address: per-IP counter and exponential backoff apply, and the venue is unaffected.

### V7 — throttle bypass is only for venue traffic

- 200 `GET /t/{token}` from the venue IP with distinct `X-Device-Id`s → no `429` (venue scope `table`).
- 200 `GET /t/{token}` from `203.0.113.9` → `429` after the configured 30/min, `Retry-After` present.

---

## 3. Reference implementation sketch

```ts
// apps/api/test/venue-traffic.spec.ts  (@security)
describe('venue traffic keying (D-25/D-26)', () => {
  const VENUE_IP = '10.20.7.42';
  const PROXY = '10.0.0.5';

  const asVenue = (table: number, device: string) =>
    request(app.getHttpServer())
      .post(`/t/${tokens[table]}/seating-request`)
      .set('X-Forwarded-For', VENUE_IP)
      .set('X-Device-Id', device)
      .set('X-Forwarded-Proto', 'https');

  it('V1: 50 tables on one venue IP all succeed, with zero IP budgets', async () => {
    for (let t = 1; t <= 50; t++) {
      const res = await asVenue(t, `dev-table-${t}`);
      expect(res.status).toBe(201);
      expect(res.body.source).toBe('VENUE');
      expect(res.body.standing.keyType).toBe('DEVICE_TABLE');
    }
    expect(await db.seatingRequestBudget.count({ where: { keyType: 'IP_ADDRESS' } })).toBe(0);
    expect(await db.seatingRequestBudget.count({ where: { keyType: 'DEVICE_TABLE' } })).toBe(50);

    const queue = await staffGet('/staff/seating-requests');
    expect(queue.body.data).toHaveLength(50);
    expect(queue.body.venueTrafficConfigured).toBe(true);
  });

  it('V2: a spamming device is blocked; the other 49 tables are not', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await asVenue(7, 'dev-spammer');
      expect(r.status).toBe(201);
      await staffPost(`/staff/seating-requests/${r.body.id}/decline`);
    }
    expect((await asVenue(7, 'dev-spammer')).status).toBe(429);

    const blocked = await db.seatingRequestBudget.findMany({ where: { blockedUntil: { not: null } } });
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ keyType: 'DEVICE_TABLE', tableId: tableIds[7], declinedCount: 3 });

    // same venue IP, different table → still fine
    expect((await asVenue(8, 'dev-table-8')).status).toBe(201);
    expect(await db.seatingRequestBudget.count({ where: { keyType: 'IP_ADDRESS' } })).toBe(0);
  });

  it('V3: off-site stays per-IP and cannot dodge by changing device id', async () => { /* … */ });
  it('V4: venue requests rank above older off-site ones', async () => { /* … */ });
  it('V5: a forged X-Forwarded-For from an untrusted peer is ignored', async () => { /* … */ });
});
```

## 4. Why this test exists

The failure it prevents is subtle and expensive: with naive per-IP keying, the venue's own network becomes a single rate-limit subject, so one fumbling guest or one abusive device degrades service for every table — and the bug would only appear under real weekend load, in a restaurant, during service. Asserting "50 tables, one address, zero IP budgets" makes the invariant executable rather than a paragraph in a design doc.
