# Deployment & infrastructure

Everything here is the _production_ path: multi-stage images, a hardened compose
stack, a reverse proxy that terminates TLS, encrypted off-site backups and the CDN
that sits in front of all of it. Local development is `docker-compose.yml`; nothing
in this document is required to run the app on a laptop.

There are two production shapes, and this document covers both:

- **compose on a VPS** (everything below, and the default) — Caddy, two networks, a
  database and a scanner on the same host;
- **Cloudflare Workers + Containers** — the same images and the same contracts on
  Cloudflare's platform, with an HMAC edge assertion instead of a trusted proxy CIDR.
  That shape is specified in [cloudflare-architecture.md](cloudflare-architecture.md);
  §7 below is the edge configuration both shapes share.
- **Vercel for the web tier, a container host for the API** — the Next.js app on
  Vercel, `/api/*` as an external rewrite, the same HMAC assertion. That shape is
  [vercel-architecture.md](vercel-architecture.md).

Related: [security.md](security.md) (controls and threat model),
[oncall.md](oncall.md) (what to do when an alert fires),
[deploy/backup/README.md](../deploy/backup/README.md) (restore drills),
[go-live.md](go-live.md) (the launch sequence).

---

## 1. Topology

```
Internet ──▶ Cloudflare (WAF, DDoS, TLS on the edge) ──▶ origin :443
                                                          │
                                              ┌───────────▼───────────┐
                                              │ edge — Caddy 2.8      │  TLS 1.2+, HSTS,
                                              │ (compose `edge`)      │  body/time limits
                                              └─────┬───────────┬─────┘
                                    /api/*          │           │        everything else
                              ┌─────────────────────▼──┐   ┌────▼─────────────────┐
                              │ api — NestJS + Socket.IO│   │ web — Next.js 15     │
                              │ :4000, read-only rootfs │   │ :3000, read-only     │
                              └────┬──────────────┬─────┘   └──────────────────────┘
                     internal net  │              │
                        ┌──────────▼───┐   ┌──────▼────────┐   ┌──────────────────┐
                        │ PostgreSQL 16│   │ ClamAV 1.4    │   │ backup (nightly) │
                        │ no ports     │   │ no ports      │   │ age → S3         │
                        └──────────────┘   └───────────────┘   └──────────────────┘
```

Two networks, declared in `docker-compose.prod.yml`:

- **`edge`** (`172.28.0.0/24`) — the proxy, web and API. The only one with ports.
- **`internal`** (`internal: true`, `172.29.0.0/24`) — API, PostgreSQL, ClamAV, backup.
  No route to the internet and no route from it. `db` and `clamav` publish **no
  ports at all**, so "how do I reach the database from my laptop" is answered by
  "through a tunnel, with an account that has a reason to exist".

---

## 2. First deploy

```bash
git clone <repo> && cd <repo> && git checkout <tag>

cp .env.production.example .env.production
chmod 600 .env.production
# fill every REQUIRED value: docs/key-rotation.md explains how each is generated

docker compose -f docker-compose.prod.yml build --pull
docker compose -f docker-compose.prod.yml up -d db
docker compose -f docker-compose.prod.yml run --rm migrate   # prisma migrate deploy
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml ps                 # api/edge should be healthy
curl -fsS https://$SITE_HOST/api/health/ready                # {"status":"ok"}
curl -fsS https://$SITE_HOST/healthz
```

The `migrate` service is a one-shot container that exits 0. `api` waits for it
(`service_completed_successfully`), so a failed migration stops the deploy instead
of starting an API against a half-migrated schema.

**Boot-time validation.** The API reads its environment through
`apps/api/src/config/env.schema.ts` and refuses to start when a production value is
missing, weak, a placeholder or a test stand-in — printing variable _names_ and
never values. Covered by `HARDEN-01…10` (`apps/api/src/config/production-hardening.spec.ts`).

---

## 3. Secrets

| Secret                               | Where it lives                                  | Rotation                                                      |
| ------------------------------------ | ----------------------------------------------- | ------------------------------------------------------------- |
| `JWT_SECRET`                         | `.env.production` (mode 600)                    | 90 days, or immediately on staff departure with server access |
| `MFA_ENCRYPTION_KEY`                 | same                                            | 180 days, re-wrap in place                                    |
| `APP_DB_PASSWORD`                    | same                                            | 90 days                                                       |
| `MIGRATE_DB_PASSWORD`                | same, used only by `migrate`                    | 90 days                                                       |
| `BACKUP_DB_PASSWORD`                 | same, used only by `backup`                     | 90 days                                                       |
| `SSLCOMMERZ_STORE_PASSWORD`          | same                                            | annually, or on suspicion                                     |
| `SMTP_PASSWORD`                      | same                                            | 180 days (mailbox provider policy)                            |
| `BACKUP_AGE_RECIPIENT` / identity    | **offline**; only the public key is on the host | on staff change                                               |
| Cloudflare API token, registry token | GitHub Actions secrets                          | 90 days                                                       |

Rules:

- no secret in an image layer, a build argument, a log line or an error message;
  the API's logger scrubs and `test/` asserts it (`src/logging/scrubber.spec.ts`);
- `.env.production` is `chmod 600`, owned by the deploy user, excluded from
  backups of the app directory and from `.dockerignore`;
- one credential per environment — staging never shares a value with production;
- rotation steps that cannot lose data: [key-rotation.md](key-rotation.md).

---

## 4. Database roles and migrations

`deploy/postgres/initdb/01-roles.sh` runs once, on an empty data directory:

| Role               | Rights                                                                                  | Used by                          |
| ------------------ | --------------------------------------------------------------------------------------- | -------------------------------- |
| `qrdining_migrate` | owns the schema (`USAGE, CREATE` on `public`); no `SUPERUSER`                           | `migrate` service only           |
| `qrdining_app`     | `SELECT/INSERT/UPDATE/DELETE` on tables, `USAGE` on sequences — **no DDL, no TRUNCATE** | the API                          |
| `qrdining_backup`  | `pg_read_all_data` — read everything, write nothing                                     | backup job and postgres_exporter |

`ALTER DEFAULT PRIVILEGES FOR ROLE qrdining_migrate` grants those DML rights to the
app role automatically, so a new table is usable without a manual grant and still
not alterable.

Migrations are **expand → deploy → contract**: every release must run against the
previous release's schema, because that is what makes the rollback in
[rollback.md](rollback.md) possible. `schema-drift.spec.ts` fails the build when the
Prisma schema and the migration history disagree.

---

## 4b. ClamAV: egress, updates and staleness

The scanner is the one process in the stack that needs the internet, and it needs
exactly one host: the signature mirrors. The compose file gives it **two networks**:

| Network                                        | Direction                 | Used for                                 |
| ---------------------------------------------- | ------------------------- | ---------------------------------------- |
| `internal` (`172.29.0.0/24`, `internal: true`) | inbound from the API only | clamd on 3310 — every upload check       |
| `clamav-egress` (`172.30.0.0/24`)              | **outbound only**         | freshclam fetching `database.clamav.net` |

Neither network publishes a port, and nothing outside the stack can reach either; a
container on `internal` alone could never update, which is why the second network
exists. Docker cannot express "only these hosts", so the allowlist is enforced one
layer down:

```bash
sudo ./deploy/clamav/egress-allowlist.sh 172.30.0.0/24 1.1.1.1
iptables -S DOCKER-USER | grep qrdining-clamav
```

**Run it before the first `docker compose up`.** The egress-only network has no route to
the internet until these rules exist, so a fresh host that skips this step never finishes
its first `freshclam` and the API (which waits for a healthy clamd) never starts. The DAST
pipeline does exactly this for the same reason.

That script resolves `database.clamav.net`, permits 443 to each address plus DNS,
and drops everything else from the subnet (so a compromised clamd cannot be used as
a proxy). It is idempotent, and it must be re-run when the mirrors rotate their
addresses — a weekly cron entry is the recommended cadence, alongside
`iptables-save`.

**Freshness is monitored, not assumed.** `deploy/clamav/signature-age.sh` writes
`qrdining_clamav_signature_age_seconds` and `qrdining_clamav_signatures_present` as a
node_exporter textfile (host cron every 15 minutes):

```bash
*/15 * * * * /usr/local/bin/signature-age.sh \
  /var/lib/docker/volumes/qrdining_clamav-data/_data \
  /var/lib/node_exporter/textfile/qrdining_clamav.prom
```

Alert `ClamavSignaturesStale` (> 48 h) pages, and `ClamavSignaturesAbsent` (< 3
databases) pages sooner. The response is in
[failure-drills.md](failure-drills.md#runbook-clamav-definitions-stale): re-resolve
the mirrors, force `freshclam`, and if the venue's ISP blocks the mirrors, seed the
volume from a verified copy.

What a stale scanner does **not** break: ordering, billing, payment and the menu.
Uploads fail closed, so a new photo is refused rather than published unscanned — the
restaurant keeps serving, with yesterday's pictures.

---

## 5. Backups, RPO/RTO, and restore

| Item         | Target                                                                                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **RPO**      | **24 h** — nightly `pg_dump` at 03:00 UTC. A lost day is re-derivable from the aggregator's settlement report, which is why reconciliation is a launch blocker. |
| **RTO**      | **2 h** — measured by the restore drill on the production-sized database.                                                                                       |
| Retention    | 14 daily on the host; 35 daily + 12 monthly off-site (bucket lifecycle); object lock 35 days                                                                    |
| Encryption   | `age` to an offline key (default) or AES-256-CBC + separate HMAC key                                                                                            |
| Verification | SHA-256 of ciphertext _and_ plaintext; nightly CI drill compares row counts of every table                                                                      |
| Off-site     | `rclone` to S3-compatible storage with versioning and `--immutable` uploads                                                                                     |

Full procedure, including the "restore into a scratch database and look before you
touch production" step: [deploy/backup/README.md](../deploy/backup/README.md).

---

## 6. Edge: TLS, headers, limits, trusted proxies

`deploy/caddy/Caddyfile`, in order of what it protects:

- **TLS 1.2 minimum** and automatic ACME issuance/renewal; renewal failure is an
  alert (`CertificateExpiringSoon`, 14 days) rather than a surprise.
- **HSTS** `max-age=63072000; includeSubDomains; preload`, set at the edge _and_
  by the API (`HSTS_ENABLED=true`, the production default).
- **Body limits before Node sees the request**: 10 MB for `/api/*` (the API's own
  `MAX_REQUEST_BODY_BYTES` ceiling), 1 MB for pages.
- **Time limits**: 10 s header, 30 s body, 60 s write, 120 s idle; upstream
  `dial_timeout 5s`, `response_header_timeout 30s`. A slow-loris request cannot hold
  a worker, and a hung upstream fails the request instead of the pool.
- **Health-gated upstreams**: Caddy polls `/health/ready` (API) and `/healthz`
  (web) and stops routing to a failing instance.

### Trusted proxies — the part that must match exactly

The API decides venue vs off-site from an address (`TrafficService`, ADR D-25/D-26).
It only accepts `X-Forwarded-For` from peers in `TRUSTED_PROXY_CIDRS`, walking
`TRUSTED_PROXY_HOPS` entries from the right.

| Setting               | Value           | Why                                                                        |
| --------------------- | --------------- | -------------------------------------------------------------------------- |
| compose `edge` subnet | `172.28.0.0/24` | fixed in `docker-compose.prod.yml`, so the CIDR is a constant, not a guess |
| `TRUSTED_PROXY_CIDRS` | `172.28.0.0/24` | **only** Caddy may set the header                                          |
| `TRUSTED_PROXY_HOPS`  | `1`             | one trusted hop in front of the app                                        |

Widen either value and any client can choose its own address — which defeats the
venue/off-site velocity split, the admin IP allowlist and the audit trail. The boot
refuses an empty list in production (`HARDEN-04`). Cloudflare sits **in front of**
Caddy; the origin accepts only Cloudflare's ranges (see below), so the chain stays
two hops at most and Caddy is the only writer the API listens to.

---

## 7. Cloudflare / WAF guidance

This section is about **Cloudflare in front of an origin** (the compose shape). The rules
are the same when the origin is Cloudflare itself; the differences — a service binding
instead of a hostname, and a signed client address instead of `X-Forwarded-For` — are in
[cloudflare-architecture.md](cloudflare-architecture.md) and
[`../infra/cloudflare/waf/rules.md`](../infra/cloudflare/waf/rules.md).

1. DNS proxied (orange cloud); origin IPs allowlisted to Cloudflare ranges at the
   host firewall — `ufw allow from <cf-range> to any port 443`.
2. **SSL/TLS mode: Full (strict)** — never Flexible (that would leave the origin
   hop in plaintext while HSTS tells browsers otherwise).
3. Minimum TLS 1.2, TLS 1.3 on, opportunistic encryption off, HTTP/3 on.
4. HSTS at Cloudflare too, but start with a short max-age and only enable preload
   after a month of clean operation — preload is close to irreversible.
5. **WAF managed rules** (Cloudflare OWASP core ruleset) in blocking mode after a
   two-week tuning window in log mode; add rules for `/api/auth/login` and
   `/api/payments/webhook` (rate limit, origin-country exception for the gateway).
6. Rate limits: 60 req/min per IP on `/api/*`, 10 req/min on `/api/auth/*`, and a
   hard cap on `/api/payments/webhook` that still leaves room for the gateway.
7. Bot fight mode on; turn off "email obfuscation" (it rewrites HTML the app owns).
8. Cache: _do not_ cache `/api/*`. Cache only immutable Next.js build assets.
9. Turn on Cloudflare's log retention, and stream security events to the same S3
   bucket as the app logs so one archive answers "what happened".

10. **Edge rate limits are not the app's rate limits.** The app's counters are per process
    and reset on restart ([decisions.md](decisions.md) D-38); Cloudflare's rules are the
    layer that survives that restart. Configure both, and do not raise one because the
    other exists.

If the CDN is not used (single-venue, no domain yet), Caddy terminates TLS directly
with ACME HTTP-01 on port 80; keep the same header and limit configuration and add
fail2ban for repeated 401/403s. That is a weaker posture — the WAF is the reason to
use Cloudflare — and it is recorded as a deliberate downgrade in
[launch-blockers.md](launch-blockers.md).

---

## 8. Observability wiring

Labels and runbooks: [oncall.md](oncall.md); configuration files live in
`deploy/observability/`. Prometheus, Alertmanager, node_exporter, postgres_exporter
and cAdvisor are **not** in `docker-compose.prod.yml` — they are expected to run on
a monitoring host or a managed service, pointed at the internal network. That is a
deliberate split: an observability stack on the same host as the thing it watches
goes down with it.

```bash
# on the monitoring host
docker run -d --network qrdining_internal -v $PWD/prometheus.yml:/etc/prometheus/prometheus.yml ...
```

`deploy/observability/README.md` lists the metrics, where each comes from, and the
three alerts that are deliberately still manual. **Nothing in the alert file is
claimed as verified beyond what that table says.**

---

## 9. CI/CD

`ci.yml` (per pull request and per push to `main`):

| Job                          | Gate                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------- |
| `quality`                    | lint, typecheck, unit + API e2e on the memory driver, restore-drill annotations |
| `web`                        | typecheck, Vitest, `next build`                                                 |
| `e2e-web`                    | Playwright against a real API + web stack (guest journey and browser security)  |
| `backup · restore drill`     | real backup → restore → row-count comparison on PostgreSQL 16                   |
| `migrations · seed`          | Prisma migrate + seed against PostgreSQL 16                                     |
| `uploads · live ClamAV scan` | EICAR is quarantined by a real clamd                                            |
| security workflows           | CodeQL, Semgrep, Trivy, secretlint, dependency audit + SBOM                     |

`release.yml` (on a `v*` tag) builds **once**, pushes by digest to GHCR, generates
an SBOM, signs image + SBOM with cosign (keyless, OIDC), and attaches the SBOM to
the release. `deploy.yml` deploys that digest only after every CI job for the same
commit is green, and only from a GitHub Environment with required reviewers.

**Playwright is still not a CI job — but for one reason now, not two.** The API's server
environment used to name values its own validator refuses: a `JWT_SECRET` containing the
placeholder fragment `secret`, and an `MFA_ENCRYPTION_KEY` that did not decode to 32 bytes
(`apps/api/src/config/env.schema.ts`). The API therefore exited at boot, and Playwright
reported the consequence as a two-minute timeout on `/health/live` — a configuration
refusal wearing the costume of a slow server. Those values now boot, verified by starting
the built API with them: `/health/live` and `/health/ready` answer `200`.

What remains is data, not tooling. The specs drive table token `e2e-table-token`, seating
PIN `246810` and a menu with a biryani in it; nothing creates those. `MemoryDbSeed` carries
users and settings only, so against the running stack `GET /t/e2e-table-token` answers
`TABLE_TOKEN_INVALID` — the first assertion in the suite, before a browser has done
anything. Chromium is downloadable on a GitHub runner, so that was never the obstacle in
CI; it is only an obstacle in the sandbox this repository was prepared in. Tracked as
`docs/launch-blockers.md` item 23.

All third-party actions are pinned to a full commit SHA (`dependabot` proposes the
bumps). A tag is mutable; a SHA is not.

---

## 10. Environment matrix

| Setting           | Local                | Staging                                  | Production                                 |
| ----------------- | -------------------- | ---------------------------------------- | ------------------------------------------ |
| `PERSISTENCE`     | `memory` or `prisma` | `prisma`                                 | `prisma` (memory refused)                  |
| `PAYMENT_GATEWAY` | `mock`               | `sslcommerz` + `SSLCOMMERZ_SANDBOX=true` | `sslcommerz`, sandbox **false**            |
| `MAIL_TRANSPORT`  | `recording`          | `smtp` (test mailbox)                    | `smtp`                                     |
| `CLAMAV_HOST`     | optional             | required                                 | required                                   |
| `EDGE_TRUST_MODE` | `off`                | `optional` (migration) or `required`     | `off` on compose, `required` on Cloudflare |
| `COOKIE_SECURE`   | false                | true                                     | true (false refused)                       |
| `LOG_LEVEL`       | `debug`              | `info`                                   | `info` (`debug` refused)                   |
| Data              | seeded               | seeded, never guest PII                  | real                                       |

---

## 11. Verification before every release

```bash
docker compose -f docker-compose.prod.yml ps              # all healthy
curl -fsS https://$SITE_HOST/api/health/ready | jq .      # database: true
curl -fsSI https://$SITE_HOST | grep -i strict-transport  # HSTS present
docker compose -f docker-compose.prod.yml exec backup /opt/backup/backup.sh
docker compose -f docker-compose.prod.yml exec api node -e "process.exit(0)"
./deploy/backup/restore-drill.sh                          # on staging first
```

A release that cannot tick all of these is not a release:
[go-live.md](go-live.md) has the staged rollout, and [rollback.md](rollback.md) the
way back.
