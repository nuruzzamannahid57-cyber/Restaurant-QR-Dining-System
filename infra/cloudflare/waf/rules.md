# Edge security rules — what to configure in the Cloudflare dashboard

These are the rules the application assumes exist. They are written as expressions you can
paste into the dashboard (Security → WAF → Custom rules / Rate limiting rules), because a
Terraform provider is another credential to hold and another thing to drift; the checklist
at the end is what the smoke script and the launch review check.

Nothing here replaces a control in the app. Every rule below either protects capacity
(flood), or narrows who can reach a path the app already authenticates. **No rule is the
only thing standing between an attacker and data.**

## 1. Managed rules

| Setting                    | Value                                                   | Why                                                                           |
| -------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Cloudflare Managed Ruleset | on                                                      | CVEs and generic payloads, maintained by someone else                         |
| OWASP Core Ruleset         | on, **log for two weeks, then block**                   | the tuning window is launch-blocker #11                                       |
| Paranoia level             | 2                                                       | PL1 misses too much; PL3+ flags the app's own JSON                            |
| Body size limit            | 128 KB on `/api/auth/*`, 10 MB elsewhere under `/api/*` | the API's own ceiling is 10 MB; 128 KB is generous for a JSON login           |
| Bot Fight Mode             | on                                                      | the guest app is a browser; crawlers have no business here                    |
| Email obfuscation          | **off**                                                 | it rewrites HTML the app owns, and the CSP is built around what the app emits |

## 2. Custom rules (in order)

```text
# 1. Payment webhook: the gateway posts from its own ranges. Everything else that
#    reaches this path is refused before it costs the app a signature check.
(http.request.uri.path eq "/api/payments/webhook" and not ip.geoip.country in {"BD"})
  → block

# 2. Admin console: the owner's fixed address(es). The app also enforces an IP
#    allowlist (ADMIN_IP_ALLOWLIST); this is the cheap layer in front of it.
(http.request.uri.path matches "^/api/admin/" and not ip.src in {203.0.113.0/28})
  → block

# 3. Nothing but documents and assets reaches the web tier on a path that looks like
#    a filesystem probe.
(http.request.uri.path contains "../" or http.request.uri.path contains "/.env")
  → block

# 4. Development surface must not be reachable even if a build is wrong.
(http.request.uri.path contains "/dev/")
  → block
```

Rule 4 is belt-and-braces for the gallery gate: `/dev/gallery` returns 404 in a production
build (`apps/web/src/lib/gallery-gate.ts`), and this makes sure a mis-set
`ENABLE_GALLERY=1` never exposes it to the internet.

## 3. Rate limiting rules

These are **edge** limits: they exist so a flood never reaches the container, and they are
stateful outside the process that can restart (docs/cloudflare-architecture.md, ADR CF-9).
They are not the app's fairness rules — those are per account, per device and per table,
and they stay where they are.

| Path                    | Rule            | Value        | Mitigation                           |
| ----------------------- | --------------- | ------------ | ------------------------------------ |
| `/api/auth/login`       | requests per IP | 20 / minute  | managed challenge, then block        |
| `/api/auth/*`           | requests per IP | 60 / minute  | block 10 minutes                     |
| `/api/payments/webhook` | requests per IP | 300 / minute | block 1 minute (the gateway retries) |
| `/api/*`                | requests per IP | 600 / minute | block 1 minute                       |
| everything else         | requests per IP | 300 / minute | managed challenge                    |

### 3a. If the API has its own hostname (hybrid, ADR CF-14)

The rules above live on the web zone and cover `/api/*` as the web tier sees it. When the web
tier is Vercel, the API Worker is addressed directly and those rules never see the request.
Add a separate ruleset on the API hostname — if it has one:

| Path        | Rule            | Value        | Mitigation     |
| ----------- | --------------- | ------------ | -------------- |
| `/health/*` | requests per IP | 60 / minute  | block 1 minute |
| everything  | requests per IP | 300 / minute | block 1 minute |

Two limits on what this can do. **It only exists on a zone**: a `<account>.workers.dev`
hostname is not attached to your zone, so no WAF rule and no rate limit applies to it — there
the signed assertion is the only defence, which is the cost CF-14 records. And **it cannot
allowlist Vercel**, because Vercel's egress is not a fixed, publishable set of addresses; a
rule that tried would break on their next deploy.

The webhook ceiling is deliberately generous: SSLCommerz retries, and a refused webhook is
a payment the app has to reconcile by hand. A flood against it is bounded by the gateway's
own signing plus the app's idempotency, not by this number.

## 4. Cache rules

| Path                               | Setting                            | Why                                         |
| ---------------------------------- | ---------------------------------- | ------------------------------------------- |
| `/api/*`                           | bypass cache                       | every response is per-session or per-table  |
| `/_next/static/*`                  | cache everything, edge TTL 1 year  | content-hashed filenames                    |
| `/icons/*`, `/fonts/*`, `/brand/*` | cache everything, edge TTL 1 month | static, same-origin (CSP `font-src 'self'`) |
| everything else                    | standard                           | the Worker sets the headers it needs        |

## 5. TLS and transport

- SSL/TLS mode: **Full (strict)**. Never Flexible — with `upgrade-insecure-requests` in the
  CSP and HSTS on, Flexible is a lie the browser cannot see through.
- Minimum TLS 1.2, TLS 1.3 on, HTTP/3 on, Opportunistic Encryption off.
- HSTS: start at `max-age=86400` for a week, then 30 days, then
  `63072000; includeSubDomains; preload` — preload is close to irreversible.
- Always Use HTTPS on; Automatic HTTPS Rewrites on.

## 6. Checklist before Stage 3 (whole room)

- [ ] Managed rules in **block** mode, with the two-week log-mode tuning notes filed.
- [ ] Every custom rule above present, in the order shown.
- [ ] Every rate limit above present, with the mitigation action set.
- [ ] `/dev/gallery` → 404 through the edge (`curl -s -o /dev/null -w '%{http_code}'`).
- [ ] A request to `/api/*` **without** an edge assertion is refused with `403`
      `UNTRUSTED_EDGE` when it reaches the API directly (proves the container is
      unreachable from outside — see `scripts/cloudflare/smoke.sh`).
- [ ] WebSockets on (Network → WebSockets) for Socket.IO, with a client heartbeat
      configured (Cloudflare closes an idle connection; the app already pings).
