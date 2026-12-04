# Deployment & infrastructure security

Scope: the security-relevant half of deployment — containers, secrets, database roles, backups, TLS/WAF and the **venue network**. The step-by-step deploy guide (Render/Railway/VPS commands, env var reference, QR printing) lands in the build phase; this document defines the constraints that guide must satisfy.

Controls here are referenced from [security.md](security.md) (B9/B12) and gated by [security-checklist.md](security-checklist.md) §7–8.

---

## 1. Topology

```
                    ┌────────────── CDN / WAF (Cloudflare) ──────────────┐
Internet ──────────▶│  TLS 1.2+, HSTS, bot protection, DDoS mitigation   │
                    └───────────────┬────────────────────────────────────┘
                                    │ origin TLS
                    ┌───────────────▼────────────────┐
                    │  web (Next.js standalone)      │  :3000  non-root
                    │  api (NestJS + Socket.IO)      │  :4000  non-root
                    └───┬───────────────┬────────────┘
        private network │               │
        ┌───────────────▼──┐   ┌────────▼─────────┐   ┌──────────────────┐
        │ PostgreSQL 16    │   │ Redis (optional) │   │ Object storage   │
        │ TLS, no public   │   │ password, private│   │ cookieless host  │
        └──────────────────┘   └──────────────────┘   └──────────────────┘
                    │
        ┌───────────▼───────────┐
        │ Mail + aggregator     │  outbound only, fixed allowlisted hosts
        └───────────────────────┘
```

Only the edge is internet-facing. Postgres, Redis and object storage are on a private network with security groups that accept traffic **only** from the app hosts.

## 2. Venue network (guest WiFi ↔ staff separation)

| Zone                         | Devices                                           | Rules                                                                                                                                             |
| ---------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **VLAN 10 — Guest**          | phones, tablets of guests                         | internet only; **client isolation on**; no route to VLAN 20/30/40; DNS via the venue resolver; captive portal optional, pointing at the table URL |
| **VLAN 20 — Staff**          | kitchen display, waiter tablets, cashier terminal | reach the API over WAN (not directly to DB); no inbound from VLAN 10; printers reachable only from here                                           |
| **VLAN 30 — POS / payments** | card terminal, cash drawer, receipt printer       | isolated from guest and staff browsing; vendor-supported segmentation                                                                             |
| **VLAN 40 — Management**     | router, APs, NAS, cameras                         | admin UI reachable only from a wired management port or VPN                                                                                       |

Hard requirements:

- **No route from guest to staff apps, printers, POS or management.** Inter-VLAN firewall default is deny; only established/related from guest to the internet.
- **Client isolation on** every guest SSID (guests cannot see each other).
- Guest SSID is WPA2/WPA3; the password is rotated on staff turnover and is **not** the same as any admin credential.
- Captive portal (if used) only redirects to the public menu URL; it must never ask for personal data or credentials.
- The restaurant's public IP is documented; it is **not** an authorization factor for guest ordering (mobile data is common) — it is used only as an optional hint for activation telemetry and, if the operator enables it, the admin allowlist.

## 3. Staff device hardening

| Control         | Requirement                                                                                                                      |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Kiosk mode      | Kitchen display, waiter tablets and cashier terminal run the app in kiosk/locked-task mode; no browser chrome, no address bar    |
| Auto-lock       | ≤ 2 minutes idle; PIN/biometric to resume; staff logout on shift end                                                             |
| Updates         | OS and browser auto-update on; patch SLA High ≤ 7 days                                                                           |
| EDR/AV          | Required on any Windows terminal at the counter; alerts go to the ops mailbox                                                    |
| USB             | Blocked by policy (and by GPO where available); no personal drives                                                               |
| Physical        | Terminal screens not visible from the guest floor where avoidable; no photographs of the staff console (PIN display)             |
| Access to admin | Admin role is used from the back office only; optional `admin_ip_allowlist` restricts admin routes to the venue/public IP or VPN |

## 4. Containers

- **Multi-stage builds**, minimal runtime base (distroless or `node:22-slim`), no build tools in the final image.
- **Non-root** (`USER node`, fixed UID), **read-only root filesystem**, `tmpfs` only where needed, **all capabilities dropped** (`cap_drop: [ALL]`), `no-new-privileges: true`.
- **No secrets in images or compose files.** Everything from the platform secret store / mounted files; `.env` is git-ignored and `.env.example` carries keys only.
- **Health endpoints** unauthenticated but non-revealing (`/healthz` returns status only).
- **Image scanning** (Trivy) blocks high/critical in CI; images are tagged by digest, never `latest` in production.
- No Docker socket mount; no host networking.

Example compose fragment (illustrative, completed in the build phase):

```yaml
services:
  api:
    image: ghcr.io/<org>/qr-dining-api@sha256:<digest>
    user: '1000:1000'
    read_only: true
    tmpfs: ['/tmp']
    cap_drop: ['ALL']
    security_opt: ['no-new-privileges:true']
    environment:
      NODE_ENV: production
      DATABASE_URL_FILE: /run/secrets/database_url
    secrets: [database_url]
    networks: [private]
```

## 5. Secrets

| Secret                                               | Storage                      | Rotation                                                                      |
| ---------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------- |
| `DATABASE_URL` (app role)                            | platform secret store        | 90 days, or on staff departure with DB access                                 |
| `DATABASE_MIGRATION_URL`                             | CI secret (release job only) | 90 days                                                                       |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`           | secret store                 | 90 days; **rotating both invalidates all staff sessions** — schedule off-peak |
| `SESSION_HMAC_SECRET`, `TOKEN_PEPPER`                | secret store                 | 180 days                                                                      |
| `MFA_ENCRYPTION_KEY` (envelope for TOTP seeds)       | KMS + secret store           | 180 days, re-wrap in place                                                    |
| Aggregator `store_id` / `store_passwd` / signing key | secret store                 | on suspicion + annually                                                       |
| SMTP/Resend API key                                  | secret store                 | 180 days                                                                      |
| `CLAMAV_*`, object storage keys                      | secret store                 | 180 days                                                                      |

Rules: separate credentials per environment (dev/staging/prod never share a key), no secret in a log or an error, rotation procedure rehearsed (security.md §13), and every secret has an owner and a next-rotation date.

## 6. Database

- **Two roles:** `qr_app` (DML only: `SELECT/INSERT/UPDATE/DELETE` on the app schema, no DDL, **no `SUPERUSER`**) and `qr_migrate` (DDL, used only by `prisma migrate deploy` in the release job). The app never runs migrations at boot.
- `audit_logs` is append-only for `qr_app`: `REVOKE UPDATE, DELETE` and insert-only grant, so the chain can't be rewritten from the app.
- **TLS required** (`sslmode=verify-full`); certificate pinning where the provider supports it.
- **Not publicly exposed.** Private network only; no `0.0.0.0/0` rule; access for engineers via bastion/VPN with MFA.
- **Row Level Security (optional layer 2):** policies keyed on `current_setting('app.session_id')`/`app.user_id` for guest-scoped tables, as defence in depth behind the application scope guard. Enabled when the deployment can afford the connection-level bookkeeping; the app-level guard is mandatory either way.
- **Encryption at rest** enabled on the instance and on volumes; backups inherit it.

## 7. Backups, RPO/RTO

| Item                          | Target                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------ |
| RPO (max data loss)           | **15 minutes** (PITR via WAL archiving)                                        |
| RTO (time to restore service) | **2 hours** for a full restore into a clean instance                           |
| Full backup                   | nightly, encrypted, off-site, versioned (30 daily / 12 monthly)                |
| WAL archiving                 | continuous to encrypted object storage                                         |
| Restore test                  | monthly, timed, recorded; a restore that hasn't been rehearsed is not a backup |
| Access                        | restore credentials held by two named people; every restore logged             |

Procedure (monthly drill): provision a clean Postgres at the same version → restore latest base + WAL to the drill timestamp → run `prisma migrate status` and the audit-chain verifier → spot-check a known bill and its payments → record duration against RTO → destroy the drill instance.

## 8. Edge, TLS and DNS

- TLS 1.2+ only (1.3 preferred); modern cipher suites; automatic certificate renewal with alerting on renewal failure.
- **HSTS** `max-age=31536000; includeSubDomains; preload`, submitted to the preload list.
- **CAA** record limiting issuance to the ACME account in use; `security.txt` published at `/.well-known/security.txt`.
- WAF rules: OWASP core ruleset in blocking mode after a tuning period, bot protection, rate limits at the edge (per IP, per path), geo/ASN anomaly alerts, DDoS L3–L7 mitigation.
- Origin locked to the CDN (mTLS or IP allowlist) so the app can't be reached directly and bypass the WAF.
- Look-alike domain monitoring for the brand/short domain; takedown contact documented.

## 9. Environments

| Env        | Data                                   | Payments                | Access                         |
| ---------- | -------------------------------------- | ----------------------- | ------------------------------ |
| Local      | seeded fake data (10 tables, 30 items) | `PAYMENT_PROVIDER=mock` | developer machine              |
| Staging    | anonymised/seed data, never guest PII  | aggregator **sandbox**  | team, SSO + MFA                |
| Production | real                                   | live aggregator         | break-glass only, MFA, audited |

`PAYMENT_PROVIDER=mock` and seed endpoints **refuse to start** when `NODE_ENV=production`.

## 10. Release and rollback

1. CI builds and scans the image; SBOM archived; image pushed by digest.
2. Release job runs `prisma migrate deploy` with the migration role (backward-compatible migrations only; expand → deploy → contract).
3. New image rolls out; health checks gate traffic.
4. **Rollback:** previous digest redeploys; migrations are written so the previous app version still works (no destructive column drops in the same release).
5. Post-deploy: smoke test (menu load, mock payment on staging only), audit chain verify, error-rate watch for 30 minutes.

## 11. Retention jobs (operational)

| Job                     | Schedule     | Action                                                                                                                |
| ----------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------- |
| Session expiry sweep    | every 5 min  | `ACTIVE` sessions past `expires_at` → `EXPIRED`, clear `client_token_hash`                                            |
| Cash payment TTL        | every minute | `PENDING` cash past `expires_at` → `CANCELLED(TIMEOUT)`, release table                                                |
| Booking auto-release    | every minute | `BOOKED` past `auto_release_at` → `NO_SHOW`, table `FREE`                                                             |
| Payment attempt reset   | daily        | clear `attempts.exhausted` state                                                                                      |
| Retention/anonymisation | daily 03:00  | sessions older than `session_retention_days`, bill emails older than `bill_email_retention_days`; set `anonymized_at` |
| Reconciliation          | daily 02:00  | compare payments vs aggregator report, alert on mismatch                                                              |
| Audit verification      | daily 04:00  | verify the hash chain, alert on break                                                                                 |
| Backup verification     | weekly       | restore sample + checksum                                                                                             |

## 12. What step 3 already implements

The foundation ships the container, the pipeline and the release mechanics the
rest of the build slots into. Nothing in this section is aspirational — each item
is a file in the repository.

### 12.1 Image

| Property                                   | How                                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Multi-stage, no build tools in the runtime | `Dockerfile` — `deps` → `build` → `runtime` (`node:22.11.0-bookworm-slim`)                                                      |
| No install hooks                           | `npm ci --ignore-scripts` in both stages; the Prisma client is generated as an explicit build step                              |
| Dev dependencies excluded                  | `npm prune --omit=dev` in `build`, only `node_modules` + `dist` + `prisma/` copied to `runtime`                                 |
| Non-root                                   | `USER node` (uid 1000)                                                                                                          |
| Read-only root filesystem                  | composed `read_only: true` + `tmpfs: /tmp`; the app writes nothing to disk (no local uploads, no log files — logs go to stdout) |
| No capabilities                            | `cap_drop: [ALL]`, `no-new-privileges`                                                                                          |
| No secrets in the image                    | `.dockerignore` excludes `.env*`, `.git`, docs; config is validated at boot and fails closed                                    |
| Health                                     | `HEALTHCHECK` hits `/health/ready`, which checks the database, so `docker ps` shows a broken pool                               |
| Size                                       | ~1 base image + production `node_modules`; no compilers, no `python`, no build cache                                            |

### 12.2 Database lifecycle

- **Schema:** `apps/api/prisma/schema.prisma` (36 models, 28 enums).
- **Migrations:** `apps/api/prisma/migrations/0001_init/migration.sql` — reviewed SQL, executed in CI against PostgreSQL 16 on every push (D-28).
- **Release step:** `prisma migrate deploy` runs _before_ the new image serves traffic (compose `migrate` service; Render pre-deploy command; Railway release phase). The runtime container never migrates: its filesystem is read-only and its database role has no DDL rights.
- **Roles:** the migration role owns the schema; the runtime role gets `SELECT, INSERT, UPDATE, DELETE` only. `ALTER DEFAULT PRIVILEGES` covers future tables so a forgotten `GRANT` surfaces as a 500 in staging, not an outage in production.
- **Seed:** `npm run db:seed` — idempotent; refuses to run with `NODE_ENV=production` unless `SEED_ALLOW_PRODUCTION=true`. It prints generated passwords once and never stores them.

### 12.3 Pipeline

| Job                 | Blocking              | Purpose                                                                                                                               |
| ------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `quality`           | yes                   | lint (bans raw SQL/`eval`/`child_process`/inline HTML), typecheck, 159 tests                                                          |
| `database`          | yes                   | `migrate deploy` + seed + boot against PostgreSQL 16, readiness must report `driver: prisma`; `migrate diff` drift report is advisory |
| `codeql`, `semgrep` | yes                   | SAST (security-extended / OWASP top ten + secrets)                                                                                    |
| `dependencies`      | yes (production deps) | `npm audit --omit=dev --audit-level=high`; full audit advisory; CycloneDX SBOM archived 90 days                                       |
| `secrets`           | yes                   | gitleaks over full history                                                                                                            |
| `container`         | yes                   | Trivy image scan (HIGH/CRITICAL with a fix) + secret scan of the build context                                                        |
| `dependency-review` | yes (PRs)             | blocks a PR that introduces a high-severity advisory                                                                                  |

### 12.4 Configuration the platform must supply

Everything in `.env.example`. The ones that cause a _refused start_ rather than a
warning — deliberately, because each is a security control:

`JWT_SECRET`, `MFA_ENCRYPTION_KEY` (32 bytes, distinct from each other),
`DATABASE_URL` when `PERSISTENCE=prisma`, `COOKIE_SECURE=true` and a non-wildcard
`CORS_ORIGINS` in production, argon2 memory ≥ 47104 KiB and time cost ≥ 3 in
production.

`TRUSTED_PROXY_CIDRS` must list the load balancer / CDN egress ranges for the
platform in use; get this wrong and every client looks like the proxy, which
collapses off-site traffic into one bucket (D-26). Verify after the first deploy
with a request from a known address and a look at the `traffic.classification`
log field.

### 12.5 First-deploy checklist (foundation slice)

1. Provision PostgreSQL 16 with TLS; create the migration and runtime roles.
2. Set every variable from `.env.example`; generate the two secrets on the host, never in CI.
3. Run `prisma migrate deploy`, then `db:seed` with `SEED_ADMIN_PASSWORD` provided.
4. Boot the image; require `GET /health/ready` → `{"status":"ok","driver":"prisma"}`.
5. Sign in as the seeded admin, enrol TOTP, then create the real staff accounts and deactivate the seed accounts.
6. Set `venueIpRanges` to the restaurant's public CIDR (admin → settings) and confirm a login from the venue network does not count against the off-site ceiling.
7. Point the platform healthcheck at `/health/ready` and the log drain at stdout.
8. Run the audit verification endpoint once; archive the result with the deploy record.

## ClamAV

Menu images are scanned before they are stored or served, and the API fails
**closed** when the scanner is unreachable (`503 SCANNER_UNAVAILABLE`) — a
deployment that forgets ClamAV cannot publish unscanned files.

- **Local**: `docker compose up` starts `clamav/clamav:1.4` and passes
  `CLAMAV_HOST=clamav`, `CLAMAV_PORT=3310`, `UPLOAD_DIR=/var/lib/qrdining/uploads`
  to the API over a named volume. Signature loading takes 30–90 s on a cold
  `clamav-data` volume, so the first uploads may 503 until the health check passes.
- **Production**: run clamd on the same private network (or as a sidecar) and set
  `CLAMAV_HOST` / `CLAMAV_PORT`. Do **not** publish port 3310 — clamd is
  unauthenticated by design and must only be reachable from the API.
- **Signature freshness**: `clamav/clamav` runs freshclam on start; on a long-lived
  host run `freshclam` from cron hourly. A stale database is a detection gap, not
  an outage, so alert on it rather than blocking uploads.
- **Verification**: `docker compose exec clamav clamdcheck.sh`, and the CI job
  `uploads · live ClamAV scan` runs the real INSTREAM path on every push.

## Payments

The API has no default payment gateway and will not start without one.

| Variable                                            | Production                                   | Development / test               |
| --------------------------------------------------- | -------------------------------------------- | -------------------------------- |
| `PAYMENT_GATEWAY`                                   | `sslcommerz` (anything else is a boot error) | `mock`                           |
| `MOCK_GATEWAY_SECRET`                               | must be **unset**                            | required, `openssl rand -hex 32` |
| `SSLCOMMERZ_STORE_ID` / `SSLCOMMERZ_STORE_PASSWORD` | required                                     | only when using SSLCommerz       |
| `SSLCOMMERZ_SANDBOX`                                | must be `false`                              | `true`                           |
| `PAYMENT_RETURN_BASE_URL`                           | public HTTPS origin                          | `http://localhost:3000`          |

Register the IPN URL in the SSLCommerz merchant panel as
`https://api.<domain>/payments/webhooks/sslcommerz`. See `docs/payments-sandbox.md` for the
manual sandbox walkthrough, and D-34/D-35 in `docs/decisions.md` for why the choice fails
closed and how `val_id` differs from `tran_id`.

### Reconciliation and velocity

- `SETTLEMENT_REPORT_DIR` — where the daily settlement downloads live, one file per
  provider and business date (`sslcommerz-2026-01-31.json`, `{"lines":[{reference, amount, currency}]}`).
  The 02:00 UTC job reconciles yesterday and alerts on any reference-level mismatch; a missing
  file is a `FAILED` run with an alert, never a clean one. Admins can also paste a report into
  `POST /admin/reconciliation/run`.
- `PAYMENT_VELOCITY_WINDOW_MINUTES` / `PAYMENT_VELOCITY_MAX_ATTEMPTS` — **off-site** traffic:
  every attempt from one address, across tables. Tighten these if card testing is suspected;
  the per-session cap is separate.
- `PAYMENT_VENUE_DEVICE_FAILURES` (default 3) — failed attempts per device **inside** the
  venue before that device alone is blocked. `PAYMENT_VENUE_TABLE_ATTEMPTS` (60) bounds one
  table; `PAYMENT_VENUE_CEILING_ATTEMPTS` (500) and `PAYMENT_VENUE_FAILURE_ALERT` (20) raise
  an admin alert and **never block the room** — a busy evening must not look like an attack
  (D-38). The venue network itself is `venueIpRanges` in the settings screen.
- `MAIL_*` / `SMTP_*` — the e-bill mailbox. **Production refuses to boot** without
  `MAIL_TRANSPORT=smtp` and a complete mailbox configuration, and refuses
  `MAIL_TRANSPORT=recording`. `MAIL_DAILY_LIMIT` defers rather than drops when reached.
  Setup, app passwords and the SPF/DKIM/DMARC records: `docs/email-setup.md` (D-39).
