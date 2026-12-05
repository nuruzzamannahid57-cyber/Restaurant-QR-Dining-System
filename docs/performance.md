# Load tests and latency budgets

Scripts live in `loadtest/` (k6). They are configuration-as-code for a claim the
product makes: **the guest menu is interactive in under two seconds on a 4G phone.**
That claim is only credible if something measures the server half of it.

## What is measured

| Script              | Load                                            | Threshold                                    |
| ------------------- | ----------------------------------------------- | -------------------------------------------- |
| `guest-ordering.js` | 100 virtual tables, two rounds each             | p95 < 800 ms, p99 < 1.5 s, < 1 % failures    |
| `payments.js`       | 30 concurrent payment starts for 60 s           | p95 < 2 s (gateway round-trip), **zero 5xx** |
| `kitchen.js`        | 10 kitchen displays polling every 2 s for 2 min | p95 < 800 ms                                 |

## How to run

```bash
# a seeded stack on the memory driver, or staging
npm run start -w @qrdining/api        # API on :3001
k6 run -e API_URL=http://127.0.0.1:3001 \
       -e TABLE_TOKEN=<a live table token> \
       loadtest/guest-ordering.js
```

The guest p95 on 4G is not measurable from a load generator on the same host:
`docs/go-live.md` has the device measurement (a real phone, throttled to 4G in
Chrome DevTools, three runs, recorded in the UAT sheet).

## Baseline recorded during step 9

**Not measured in this environment.** The sandbox that built this step has no
network access to `cdn.playwright.dev`/`dl.k6.io`, so k6 could not be installed, and
a load run against the in-memory driver on a shared CI host would not be a number
anyone should trust. Rather than publish a fabricated baseline, the thresholds above
are the targets and the first real run is a **launch blocker** owned by the
technical owner (`docs/launch-blockers.md`, item _load test on production-sized
data_).

What _is_ verified in this repository:

- the payment path is idempotent under 10 simultaneous identical requests
  (`RACE-01`, `apps/api/test/resilience.e2e-spec.ts`) — the failure mode that
  matters more than latency;
- the API answers `/health/live` while a database is down and while 40 sockets
  reconnect at once (`DRILL-01`, `FLOOD-01`);
- the guest bundle is 103 kB first-load JS and the whole app builds to 20 routes
  (`next build`, step 7).

## Budget, end to end

| Segment                            | Budget    | Basis                                         |
| ---------------------------------- | --------- | --------------------------------------------- |
| TLS + CDN edge                     | 80 ms     | Cloudflare, same region as the venue          |
| Guest HTML (Next.js, cached shell) | 250 ms    | static route, no personalisation in the shell |
| `/api/t/:token/menu`               | 120 ms    | one indexed query + in-process cache headers  |
| First load JS (103 kB, gzip)       | 700 ms    | 4G at ~1.5 Mbps effective                     |
| **Interactive menu**               | **< 2 s** | sum, with 30 % headroom                       |

If a real run breaks a threshold, the fix belongs in the query or the payload — not
in a longer timeout.
