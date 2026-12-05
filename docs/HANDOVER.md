# Handover

Everything someone needs to run, deploy, recover and own this system, in the order they
need it. No new features live here — this document only describes what the code already
does. When a claim in this file and the code disagree, the code is right and this file is
the bug.

**Read this first, in this order:** §1 (run it locally) → §3 (deploy) → §4 (variables) →
§5 (rotating secrets) → §6 (backup/restore). The list of things that are _not_ finished
is [launch-blockers.md](launch-blockers.md) — go there before promising anyone a date.

---

## 1. Quick start (about ten minutes)

**What is in the repository**

| Path              | What it is                                                                      |
| ----------------- | ------------------------------------------------------------------------------- |
| `apps/api`        | NestJS API: auth, menu, floor, orders, billing, payments, games, admin, uploads |
| `apps/web`        | Next.js guest PWA + staff consoles (kitchen, waiter, cashier) + admin           |
| `packages/shared` | Types and money helpers both apps import; **builds first**                      |
| `deploy/`         | Caddy config, backup scripts, ClamAV allowlist, observability                   |
| `docs/`           | This file plus architecture, decisions (D-1…D-47), threat model, runbooks       |

**Prerequisites:** Node **22.11** (`.nvmrc`), npm 10+, and either PostgreSQL 16 or Docker.

```bash
git clone <repo> && cd Restaurant-QR-Dining-System
npm ci --ignore-scripts                 # install hooks never run, by policy
cp .env.example .env                    # then fill the two secrets below

openssl rand -base64 48                 # → JWT_SECRET (32+ chars)
openssl rand -base64 32                 # → MFA_ENCRYPTION_KEY (must decode to 32 bytes)
```

Then, in this order (each step depends on the one before):

```bash
npm run build -w @qrdining/shared       # web and api both import its types
npm run db:generate                     # Prisma client
npm run db:migrate                      # applies prisma/migrations
npm run db:seed                         # settings + one staff account per role
PORT=3001 npm run dev -w @qrdining/api  # API on :3001
API_ORIGIN=http://127.0.0.1:3001 npm run dev:web   # web on :3000, /api proxied to the API

# (both default to :3000, so give the API 3001 and tell the web app where it is —
#  the browser only ever talks to :3000, see next.config.ts)
```

No PostgreSQL to hand? The whole suite and the API run on the in-memory driver, which is
refused in production:

```bash
PERSISTENCE=memory npm run dev -w @qrdining/api
```

Or the containerised stack (PostgreSQL 16 + API):

```bash
docker compose up --build
```

### Demo logins

`npm run db:seed` creates one account per staff role and prints each password **once**:

| Role          | Email                      | Password                                                 |
| ------------- | -------------------------- | -------------------------------------------------------- |
| Admin / owner | `admin@bhojondine.local`   | from `SEED_ADMIN_PASSWORD`, else generated and printed   |
| Cashier       | `cashier@bhojondine.local` | from `SEED_CASHIER_PASSWORD`, else generated and printed |
| Waiter        | `waiter@bhojondine.local`  | from `SEED_WAITER_PASSWORD`, else generated and printed  |
| Kitchen       | `kitchen@bhojondine.local` | from `SEED_KITCHEN_PASSWORD`, else generated and printed |

The whole chain — seeding, the password rules that refuse a short numeric password, TOTP
enrolment, and promoting a real person to admin — is [`seed-and-first-login.md`](seed-and-first-login.md).

**Every staff sign-in requires TOTP.** The first login answers with `challengeId` +
`mfaEnrolmentRequired: true`; `POST /auth/mfa/enroll` returns an `otpauth://` URI to scan,
`POST /auth/mfa/confirm` returns ten single-use recovery codes. There is a 72-hour
first-enrolment grace (`mfaEnrolmentGraceHours`) and after it a password alone opens
nothing. Staff consoles: `/staff/login`, then `/staff/kitchen`, `/staff/waiter`,
`/staff/cashier`, and `/admin`.

### Demo the guest journey

The seed deliberately does **not** create tables or menu items (a restaurant's menu is the
owner's data, not fixture data). Create them as the owner:

1. Sign in at `/admin` (or as ADMIN) and build categories/items in **Menu**, or
   `POST /admin/menu/categories` and `POST /admin/menu/items`.
2. Create a table — `POST /admin/tables` (requires step-up MFA) returns
   `{ id, number, label, token }`. **The token is shown once**; later it is only
   re-readable by rotating (`POST /admin/tables/:id/rotate-token`).
3. Open `http://localhost:3000/t/<token>` — that is the QR payload. Menu, cart, tracker,
   call-waiter, bill, split bill, payment, review and games all live under that path.
4. Payments in development run on `PAYMENT_GATEWAY=mock`; production refuses anything but
   `sslcommerz` (see §4).

---

## 2. What runs where

| Component              | Watches                      | Notes                                                                                      |
| ---------------------- | ---------------------------- | ------------------------------------------------------------------------------------------ |
| Caddy (`edge` network) | 443/80                       | TLS, security headers, the only trusted proxy (`TRUSTED_PROXY_CIDRS=172.28.0.0/24`)        |
| `web`                  | internal                     | Next.js, `/api/*` proxied to the API — the browser never learns the API origin             |
| `api`                  | internal                     | NestJS, non-root, read-only root filesystem                                                |
| `postgres`             | `internal` only              | Three roles: `qrdining_migrate` (DDL), `qrdining_app` (DML), `qrdining_backup` (read-only) |
| `clamav`               | `internal` + `clamav-egress` | Scans every upload; egress narrowed to the signature mirrors by host iptables              |
| `backups`              | `internal`                   | Nightly encrypted dump, upload, and a restore drill that compares row counts               |

Full detail: [deployment.md](deployment.md) §1.

### The other deployment: Cloudflare

The same images and the same contracts also run on Cloudflare Workers + Containers — a web
Worker (OpenNext build of `apps/web`), an API Worker holding one named container (the
released NestJS image plus a loopback ClamAV), and a managed PostgreSQL. It is **specified
and configurable, but has never been deployed** — see
[cloudflare-architecture.md](cloudflare-architecture.md) for the diagram, the fourteen
decisions (CF-1 … CF-12) and the list of what is unverified, and
[`../infra/cloudflare/README.md`](../infra/cloudflare/README.md) for the commands.

Two differences matter to an operator:

|                          | compose                                                          | Cloudflare                                                        |
| ------------------------ | ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| The API's client address | `X-Forwarded-For` from Caddy inside `TRUSTED_PROXY_CIDRS` (D-26) | signed by the edge, verified by the API (`x-qrdining-edge`, D-47) |
| The scanner              | the `clamav` service on the internal network                     | clamd inside the API container, loopback only (ADR CF-6)          |

---

## 3. Production deploy, in order

Twelve steps. Each one assumes the previous succeeded; skipping ahead is how a venue ends
up with a database nobody can restore.

1. **DNS + TLS.** Point `SITE_HOST` at the host, let Caddy obtain the certificate
   (`ACME_EMAIL`). Do not continue on plain HTTP: `__Host-` cookies require `Secure`.
2. **Host prep.** Docker Engine + compose v2, a non-root deploy user, `ufw` allowing 22/80/443.
3. **Clone + build the release.** Images are built from the repository at the release tag;
   the release is signed by digest ([deployment.md](deployment.md) §9).
4. **`clamav` egress allowlist — before the first `up`.** The scanner sits on an
   egress-only network, so without these rules its first `freshclam` never completes and
   the API (which waits for a healthy clamd) never starts:
   ```bash
   sudo ./deploy/clamav/egress-allowlist.sh 172.30.0.0/24 1.1.1.1
   iptables -S DOCKER-USER | grep qrdining-clamav
   ```
   Re-run it weekly (or after a failed signature update) — the mirrors rotate addresses.
5. **Secrets into the store**, never into the repository or an image layer: §4 lists every
   variable and §5 how to rotate it.
6. **Database roles and migrations.** Create `qrdining_migrate`, `qrdining_app`,
   `qrdining_backup` with their exact grants ([deployment.md](deployment.md) §4), then run
   the `migrate` service (`npm run db:migrate`). Migrations run as the DDL role only.
7. **Start the stack** — `docker compose -f docker-compose.prod.yml up -d`. The API
   refuses to boot on a weak or placeholder configuration; a boot failure here is the
   design working, not a bug.
8. **Seed settings (optional) and create the owner account.** Seeding production requires
   `SEED_ALLOW_PRODUCTION=true` and is refused otherwise. Prefer creating the first admin
   through the normal admin flow.
9. **Health checks.** `GET /health/live`, `GET /health/ready`, and one real guest journey
   on a phone: scan a table QR, order, call a waiter, pay in sandbox.
10. **Observability.** Prometheus scrapes, the alert file `deploy/observability/alerts.yml`,
    the ClamAV signature-age textfile metric, and the log pipeline ([deployment.md](deployment.md) §8).
11. **Backups.** Set `BACKUP_ENCRYPTION=age` + `BACKUP_AGE_RECIPIENT` + `BACKUP_REMOTE`, run
    one backup by hand, then **restore it into a scratch database** before trusting it (§6).
12. **Release verification checklist** — [deployment.md](deployment.md) §11. This is the
    gate; it is manual on purpose.

Rollback is a redeploy of the previous signed image; migrations are forward-only, so a
rollback that needs an older schema is a restore, not a downgrade.

---

## 4. Environment variables

`.env.example` is the readable copy; `apps/api/src/config/env.schema.ts` is the authority —
the process refuses to start if a value is missing, weak, a placeholder, or equal to
another secret.

**Legend** — **R** = required in production (boot fails without it), **C** = conditional
(required when the thing it configures is used), **O** = optional, has a safe default.

### Core

| Variable                    | Example                                                            |     | Notes                                                |
| --------------------------- | ------------------------------------------------------------------ | --- | ---------------------------------------------------- |
| `NODE_ENV`                  | `production`                                                       | R   | `development` / `test` / `production`                |
| `PORT`                      | `3001`                                                             | O   | Default 3000                                         |
| `PERSISTENCE`               | `prisma`                                                           | R   | `memory` is refused in production                    |
| `DATABASE_URL`              | `postgresql://qrdining_app:…@postgres:5432/qrdining?schema=public` | R   | App role, DML only                                   |
| `JWT_SECRET`                | `(openssl rand -base64 48)`                                        | R   | ≥ 32 chars, not a dictionary word, ≠ MFA key         |
| `MFA_ENCRYPTION_KEY`        | `(openssl rand -base64 32)`                                        | R   | Exactly 32 bytes; encrypts TOTP seeds at rest        |
| `ACCESS_TOKEN_TTL_SECONDS`  | `600`                                                              | O   | 60–3600                                              |
| `REFRESH_TOKEN_TTL_DAYS`    | `7`                                                                | O   | 1–30                                                 |
| `MFA_CHALLENGE_TTL_SECONDS` | `300`                                                              | O   | 60–900                                               |
| `STEP_UP_TTL_SECONDS`       | `300`                                                              | O   | 60–900                                               |
| `COOKIE_SECURE`             | `true`                                                             | R   | Derived from `NODE_ENV` if unset; `__Host-` needs it |
| `COOKIE_SAME_SITE`          | `Strict`                                                           | O   | `Strict` or `Lax`                                    |
| `TOTP_ISSUER`               | `BhojonDine`                                                       | O   | Label shown in the authenticator app                 |
| `LOG_LEVEL`                 | `info`                                                             | O   | `silent…fatal`                                       |

### Network, proxies, rate limits

| Variable                     | Example                     |     | Notes                                                          |
| ---------------------------- | --------------------------- | --- | -------------------------------------------------------------- |
| `CORS_ORIGINS`               | `https://order.example.com` | R   | Comma list, no wildcard; empty in production is a boot failure |
| `TRUSTED_PROXY_CIDRS`        | `172.28.0.0/24`             | R   | CIDRs whose `X-Forwarded-For` we believe — only Caddy          |
| `TRUSTED_PROXY_HOPS`         | `1`                         | O   | 0–5                                                            |
| `VENUE_IP_RANGES`            | `203.0.113.0/24`            | O   | Venue addresses get the gentler rate class                     |
| `ADMIN_IP_ALLOWLIST_ENABLED` | `false`                     | O   | Restrict `/admin` to the venue addresses                       |
| `HSTS_ENABLED`               | `true`                      | R   | Defaults to true in production                                 |
| `MAX_REQUEST_BODY_BYTES`     | `1048576`                   | O   | 1 KiB–10 MiB                                                   |

### Hashing and passwords

| Variable               | Example |     | Notes                                                        |
| ---------------------- | ------- | --- | ------------------------------------------------------------ |
| `ARGON2_MEMORY_KIB`    | `65536` | R   | Production floor 47104                                       |
| `ARGON2_TIME_COST`     | `3`     | R   | Production floor 3                                           |
| `ARGON2_PARALLELISM`   | `1`     | O   |                                                              |
| `PASSWORD_MIN_LENGTH`  | `12`    | O   | 12–64                                                        |
| `BREACH_CHECK_ENABLED` | `true`  | O   | HIBP k-anonymity; off in CI so tests never touch the network |

### Uploads and the scanner

| Variable         | Example                     |     | Notes                                               |
| ---------------- | --------------------------- | --- | --------------------------------------------------- |
| `UPLOAD_DIR`     | `/var/lib/qrdining/uploads` | R   | Writable by the API user, never the web root        |
| `CLAMAV_HOST`    | `clamav`                    | R   | **Unset means uploads fail closed** in production   |
| `CLAMAV_PORT`    | `3310`                      | O   |                                                     |
| `UPLOAD_SCANNER` | `clamav`                    | O   | `mock-clean` / `mock-infected` are development only |

### Payments

| Variable                          | Example                                |     | Notes                                                                |
| --------------------------------- | -------------------------------------- | --- | -------------------------------------------------------------------- |
| `PAYMENT_GATEWAY`                 | `sslcommerz`                           | R   | Production accepts only `sslcommerz`; there is no default on purpose |
| `SSLCOMMERZ_STORE_ID`             | `venue-store`                          | C   | With the gateway                                                     |
| `SSLCOMMERZ_STORE_PASSWORD`       | `(gateway panel)`                      | C   | With the gateway                                                     |
| `SSLCOMMERZ_SANDBOX`              | `false`                                | R   | Must be `false` in production                                        |
| `PAYMENT_RETURN_BASE_URL`         | `https://order.example.com`            | R   | Public origin the hosted checkout returns to                         |
| `MOCK_GATEWAY_SECRET`             | `(openssl rand -hex 32)`               | C   | Only for `PAYMENT_GATEWAY=mock`; tests/dev                           |
| `PAYMENT_VELOCITY_WINDOW_MINUTES` | `60`                                   | O   | Velocity window                                                      |
| `PAYMENT_VELOCITY_MAX_ATTEMPTS`   | `20`                                   | O   | Per address off-site                                                 |
| `PAYMENT_VENUE_DEVICE_FAILURES`   | `3`                                    | O   | Per device                                                           |
| `PAYMENT_VENUE_TABLE_ATTEMPTS`    | `60`                                   | O   | Per table                                                            |
| `PAYMENT_VENUE_CEILING_ATTEMPTS`  | `500`                                  | O   | Room ceiling (alerts, does not block)                                |
| `PAYMENT_VENUE_FAILURE_ALERT`     | `20`                                   | O   | Alert threshold                                                      |
| `SETTLEMENT_REPORT_DIR`           | `/var/lib/qrdining/settlement-reports` | O   | Daily reconciliation input                                           |

### Mail (the e-bill)

| Variable                                      | Example                            |     | Notes                                                  |
| --------------------------------------------- | ---------------------------------- | --- | ------------------------------------------------------ |
| `MAIL_TRANSPORT`                              | `smtp`                             | R   | `recording` is refused in production                   |
| `SMTP_HOST` / `SMTP_PORT`                     | `smtp.example.com` / `587`         | C   |                                                        |
| `SMTP_SECURE`                                 | `false`                            | C   | `true` = implicit TLS 465, `false` = required STARTTLS |
| `SMTP_USER` / `SMTP_PASSWORD`                 | `bills@example.com` / `…`          | C   |                                                        |
| `MAIL_FROM_NAME` / `MAIL_FROM_ADDRESS`        | `BhojonDine` / `bills@example.com` | C   |                                                        |
| `MAIL_REPLY_TO`                               | `reservations@example.com`         | O   |                                                        |
| `MAIL_DAILY_LIMIT`                            | `200`                              | O   | Ceiling; deferred, never dropped                       |
| `MAIL_MAX_ATTEMPTS`                           | `5`                                | O   |                                                        |
| `MAIL_RESEND_INTERVAL_SECONDS`                | `600`                              | O   |                                                        |
| `MAIL_SENDS_PER_BILL` / `MAIL_SENDS_PER_HOUR` | `2` / `5`                          | O   |                                                        |
| `MAIL_BLOCKED_DOMAINS`                        | `mailinator.com`                   | O   | Replaces the built-in throwaway list                   |

### Seeding (development, and one deliberate production exception)

| Variable                                                                   | Example      |     | Notes                                                         |
| -------------------------------------------------------------------------- | ------------ | --- | ------------------------------------------------------------- |
| `SEED_ADMIN_PASSWORD`                                                      | `(generate)` | O   | Unset → a random password is printed once                     |
| `SEED_CASHIER_PASSWORD` / `SEED_WAITER_PASSWORD` / `SEED_KITCHEN_PASSWORD` | `(generate)` | O   | Same                                                          |
| `SEED_ALLOW_PRODUCTION`                                                    | `false`      | O   | Seeding production is refused unless this is literally `true` |

### Deployment-level (compose / host, not read by the API)

| Variable                                                         | Example                  |     | Notes                                                     |
| ---------------------------------------------------------------- | ------------------------ | --- | --------------------------------------------------------- |
| `SITE_HOST`                                                      | `order.example.com`      | R   | Caddy site address                                        |
| `ACME_EMAIL`                                                     | `ops@example.com`        | R   | Let's Encrypt contact                                     |
| `POSTGRES_OWNER_PASSWORD`                                        | `(generate)`             | R   | Initial superuser/owner                                   |
| `MIGRATE_DB_PASSWORD` / `APP_DB_PASSWORD` / `BACKUP_DB_PASSWORD` | `(generate)`             | R   | One per role, never shared                                |
| `BACKUP_ENCRYPTION`                                              | `age`                    | R   | `age` (default) or `openssl` + HMAC                       |
| `BACKUP_AGE_RECIPIENT`                                           | `age1…`                  | C   | With `age`                                                |
| `BACKUP_OPENSSL_PASSPHRASE`                                      | `(generate)`             | C   | With `openssl`                                            |
| `BACKUP_REMOTE`                                                  | `s3:qrdining-backups/pg` | R   | Off-site target                                           |
| `BACKUP_INTERVAL_SECONDS`                                        | `86400`                  | O   |                                                           |
| `BACKUP_RETAIN_COPIES`                                           | `7`                      | O   | Local copies only; object storage keeps its own retention |
| `TABLE_ACCEPTANCE_MODE`                                          | `STAFF_OPEN`             | O   | `STAFF_OPEN` or `GUEST_PIN`                               |

---

## 5. Rotating secrets

[Key-rotation.md](key-rotation.md) has the exact order for each of these and is the
authority; the table below is the summary you need before you start, because the order is
what stops a rotation becoming an outage.

| Secret                                   | Blast radius when rotated                                                                             | Procedure                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `JWT_SECRET`                             | Every access token dies (≤ 10 min of sessions); refresh tokens are opaque and hashed, so they survive | Put the new value in the store, restart the API, expect one re-login wave. To end _all_ sessions at once, delete the `refresh_tokens` rows for the affected accounts.                                                                                                                                                                                                          |
| `MFA_ENCRYPTION_KEY`                     | Existing rows are encrypted with the old value; there is **no dual-key support** in this build.       | Needs the re-wrap in [key-rotation.md](key-rotation.md): back up first, decrypt each seed with the old key and re-encrypt with the new one in one transaction per row, verify the row count, _then_ swap the key. If the re-wrap cannot be run, the fallback is every staff member re-enrolling TOTP (`/auth/mfa/enroll` → `confirm`) in a quiet window. Never during service. |
| Staff passwords                          | That account only                                                                                     | Reset from Admin → Users (audited), or force a reset; never seed a production database to "fix" one password.                                                                                                                                                                                                                                                                  |
| `DATABASE_URL` password (`qrdining_app`) | The API's database connections                                                                        | Create the new password for the role, update the secret, restart the API; connections drop for a second. Do it one role at a time — `migrate` and `backup` have their own.                                                                                                                                                                                                     |
| `SSLCOMMERZ_STORE_PASSWORD`              | Live payments                                                                                         | Rotate in the gateway panel first, then the secret, then restart, then take one small real payment and refund it. Never rotate the panel and the deployment at different times.                                                                                                                                                                                                |
| `SMTP_PASSWORD`                          | The e-bill                                                                                            | Rotate with the provider, update the secret, restart, send one bill to an internal address and check SPF/DKIM alignment still holds ([email-setup.md](email-setup.md)).                                                                                                                                                                                                        |
| `MOCK_GATEWAY_SECRET`                    | Development only                                                                                      | Rotate freely; production refuses the mock gateway.                                                                                                                                                                                                                                                                                                                            |
| Guest table tokens                       | One printed QR stops working                                                                          | `POST /admin/tables/:id/rotate-token` (step-up MFA, audited) prints the new token; `…/revoke-token` withdraws the table entirely. Rotating is the correct response to a leaked QR photo.                                                                                                                                                                                       |
| `BACKUP_AGE_RECIPIENT`                   | Future backups only                                                                                   | Generate a new age keypair, switch the recipient, keep the **old identity** until every archive encrypted with it has expired from retention — otherwise those backups are unreadable.                                                                                                                                                                                         |
| Session cookies / CSRF                   | Nothing to rotate                                                                                     | Derived from the pairing of token + secret; revoking rows is enough.                                                                                                                                                                                                                                                                                                           |

After any rotation: `GET /health/ready`, one staff login, one guest order, one payment in
sandbox. Record what changed and when in the ops log.

---

## 6. Taking and restoring a backup

**What exists:** nightly encrypted dump → SHA-256 + manifest → off-site upload → a drill that
restores into a scratch database and compares the row count of **every table**, because a
drill that only checks `pg_restore` exit codes passes on an empty dump.

```bash
# Take one by hand (inside the backups container, or with the same env on the host)
SOURCE_DATABASE_URL=postgresql://qrdining_backup:…@postgres:5432/qrdining \
BACKUP_ENCRYPTION=age BACKUP_AGE_RECIPIENT=age1… \
BACKUP_REMOTE=s3:qrdining-backups/pg \
./deploy/backup/backup.sh

# Prove it restores — every night, and after any schema change
PG_ADMIN_URL=postgresql://qrdining_migrate:…@postgres:5432/postgres \
SOURCE_DATABASE_URL=postgresql://qrdining_backup:…@postgres:5432/qrdining \
./deploy/backup/restore-drill.sh

# Restore one archive into a target database
BACKUP_FILE=/var/backups/qrdining/qrdining-20260101T030000Z.dump.age \
TARGET_DATABASE_URL=postgresql://qrdining_migrate:…@postgres:5432/qrdining_restored \
./deploy/backup/restore.sh
```

**RPO 24 h / RTO 2 h.** The integrity check runs _before_ a byte is restored: the
ciphertext hash must match the manifest and, in `openssl` mode, the HMAC must verify. A
mismatch means corrupt or tampered — restore nothing and escalate (§8). Local copies are
pruned by `BACKUP_RETAIN_COPIES`; object storage keeps its own lifecycle and object lock,
because a compromised host must not be able to delete history.

**Restore drill for a real incident:** restore into a scratch database, run migrations to
the current head, point a staging API at it with the same secrets, walk one guest journey,
then promote. More: [deployment.md](deployment.md) §5, [failure-drills.md](failure-drills.md).

---

## 7. Updating dependencies safely

Policy: **every dependency is an exact version.** `scripts/check-pinned-deps.mjs` fails the
build on any `^`, `~`, `>`, `*`, `latest` or git/tag reference in any workspace manifest —
because a caret on a font package changes the bytes a guest downloads without a commit, a
review or a Lighthouse run.

```bash
# 1. one package at a time, in one workspace, exact
npm install <pkg>@<exact-version> --save-exact -w @qrdining/web

# 2. regenerate the lockfile the way CI installs it
npm install --package-lock-only

# 3. the full local gate
npm run verify                      # lint + typecheck + api & web tests
npm run format:check
node scripts/check-pinned-deps.mjs

# 4. build and measure, because a dependency can cost kilobytes
npm run build -w @qrdining/shared && npm run build -w @qrdining/web
node scripts/check-bundle-size.mjs  # fails on a route over budget
```

Then open a PR. Dependabot PRs (`#6`–`#11` and successors) are the same thing done by a
machine: read the changelog, run the steps above, never merge one that changes a runtime
image without reading what changed in it. Security fixes from `npm audit` jump the queue.
Never `npm update` the whole tree in one commit — you lose the ability to blame a
regression on one package.

---

## 8. Who to call

Contacts are **placeholders until the owner fills them in** — write real names and numbers
into this table before launch; the roles below are what the runbooks assume.

| Situation                                          | Who                                           | Where                                                                         |
| -------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------- |
| Guest cannot order / tables down                   | **On-call engineer**                          | [oncall.md](oncall.md), `[phone]`                                             |
| Money looks wrong (double charge, missing payment) | **Owner + cashier lead**, then on-call        | [payments-sandbox.md](payments-sandbox.md), [oncall.md](oncall.md), `[phone]` |
| Suspected breach, leaked QR, lost staff phone      | **Owner** → on-call → data-protection contact | [breach-notification.md](breach-notification.md)                              |
| Gateway rejecting payments                         | **SSLCommerz merchant support**               | merchant panel, `[portal]`                                                    |
| E-bill landing in spam                             | **Email provider support** + check DNS        | [email-setup.md](email-setup.md)                                              |
| Venue internet down / ClamAV cannot reach mirrors  | **ISP**, then re-run the allowlist            | [failure-drills.md](failure-drills.md)                                        |
| Host down, disk full, certificate expired          | **Hosting provider**, then on-call            | [deployment.md](deployment.md)                                                |
| Printer, POS, floor hardware                       | **Venue manager**                             | `[phone]`                                                                     |

Escalation rule: if a guest-facing path is broken for more than 15 minutes, restore service
first (roll back to the previous signed image, or restore last night's backup) and
investigate afterwards. Nothing in this system is worth a queue at the door.

---

## 9. Where the truth lives

| Question                                      | File                                                                                                             |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| What is not finished, and what blocks launch? | **[launch-blockers.md](launch-blockers.md)**                                                                     |
| Why was it built this way?                    | [decisions.md](decisions.md) (D-1 … D-47)                                                                        |
| How does it fit together?                     | [architecture.md](architecture.md)                                                                               |
| What can go wrong, and what do we claim?      | [threat-model.md](threat-model.md), [security.md](security.md)                                                   |
| Which control is tested by which test?        | [traceability.md](traceability.md)                                                                               |
| Numbers: bundle, Lighthouse, budgets          | [performance.md](performance.md)                                                                                 |
| Design system, motion rules                   | [design-brief.md](design-brief.md), [motion.md](motion.md)                                                       |
| Deploy, secrets, roles, edge                  | [deployment.md](deployment.md)                                                                                   |
| Rotating a key, in the right order            | [key-rotation.md](key-rotation.md)                                                                               |
| Launch day, and what to check before it       | [go-live.md](go-live.md), [uat-checklist.md](uat-checklist.md)                                                   |
| Teaching the floor staff                      | [staff-guide-en.md](staff-guide-en.md), [staff-guide-bn.md](staff-guide-bn.md), [admin-guide.md](admin-guide.md) |
| Alerts and escalation                         | [oncall.md](oncall.md), [failure-drills.md](failure-drills.md)                                                   |

---

## 10. Verification status at handover

Measured on this checkout at branch head (`npx jest --runInBand` in `apps/api`,
`npx vitest run` in `apps/web`):

- **API** — **48 suites passed, 2 skipped** (50 total); **422 tests passed, 7 skipped**
  (429 total). The two skipped suites are the ones that need infrastructure this sandbox
  does not have: `test/prisma-db.e2e-spec.ts` (`TEST_PERSISTENCE=prisma` plus a real
  PostgreSQL) and `test/uploads-clamav.e2e-spec.ts` (a reachable clamd). The e2e journey
  suites run against the in-memory driver and do run.
- **Web** — **10 files, 47 tests passed** (five of them added by the Vercel pass: the
  platform-selected client-address cases in `apps/web/src/lib/edge-assertion.test.ts`).
- Typecheck clean across shared, api and web (`npm run typecheck`). ESLint clean
  (`npx eslint .`). Prettier clean. Dependency pins exact (67 checked,
  `scripts/check-pinned-deps.mjs`).
- **Vercel** — the web tier builds and deploys there. Deployment `dpl_DKWZfY5Ezd4q4wvUBnGogUDXrACe`
  of `a8d436d` reached `READY` in 55 s; 873 packages installed, 23 dynamic routes and
  `ƒ Middleware 34.8 kB`. The runtime is _not_ verified: the team's Vercel
  Authentication gate answers `*.vercel.app` with a login page, and there is no API host
  yet to rewrite `/api/*` to. Details and the Node 26-vs-22 mismatch:
  [`vercel-architecture.md`](vercel-architecture.md) §8.
- New in this pass and covered by tests: the edge assertion (28 assertions across
  `apps/api/src/traffic/{edge-assertion,edge-trust.middleware}.spec.ts`,
  `apps/web/src/lib/{edge-assertion,edge-proxy}.test.ts`, including a pinned HMAC vector
  asserted in both suites), the verified-address path into `TrafficService`, and the
  business-day boundary in analytics (`apps/api/src/common/business-time.spec.ts`).

**Fixed while verifying this pass:** `QueryBudget.parse` read a `YYYY-MM-DD` range as UTC
midnight while every daily figure in the system is a Dhaka business day (UTC+6). Between
00:00 and 06:00 local, "today's revenue" therefore started six hours late. It now parses
through `businessDayStart`, and `apps/api/test/analytics.e2e-spec.ts` no longer builds a
session that begins before local midnight when the suite happens to run just after it.

**Not verified — do not repeat these as facts:**

- Visual-regression baselines (**none exist**). They need a machine with browsers:
  `npm run test:visual` records them on the first run and fails on purpose
  (`updateSnapshots: 'missing'`); review the images, commit them, then the suite compares.
  `npx playwright install chromium` cannot fetch from the CDN in the build environment used
  for this handover, so no baseline was generated here.
- Playwright suites in general (guest journey, interactions, visual) have never executed in
  CI — launch blocker #16.
- The Lottie scenes have never been played in a browser here; only the fallback path ran.
- No production Docker build, no compose stack, and no payment has been executed from this
  environment; k6 load tests were never run.
- **ZAP baseline has never produced a report.** Every run on record — this branch and two
  dependabot branches — fails in the _Build and start the stack_ step with exit code 7 (curl
  could not connect) after the thirty-minute readiness loop, so the scan step never runs and
  the artifact is empty. The stack itself is exercised elsewhere (the API e2e suites, the
  live-ClamAV job, the compose smoke in `deployment.md` §2), so this is a CI plumbing
  failure, not a finding about the app; it is launch blocker #21 and nobody should read the
  red check as "ZAP found something".
- **No Cloudflare deployment has happened.** The toolchain was run on 2026-12-05:
  `opennextjs-cloudflare build` succeeds, and `wrangler deploy --dry-run` validates both
  Workers (web: 5.55 MB total / 1.10 MB gzip with all four bindings; API: 55 KiB / 13.7 KiB
  gzip with the container and six variables). `wrangler whoami` is unauthenticated and
  `wrangler deploy --temporary` fails with `fetch failed` — this sandbox has no route to
  Cloudflare's API and no credentials, so nothing is live. Socket.IO through a service
  binding, clamd inside the container image, the cold start, the managed-Postgres connection
  and the WAF rules remain unexecuted; the smoke script has been syntax-checked, not run.
  Full list: [cloudflare-architecture.md](cloudflare-architecture.md) §10.

**Known gaps an operator inherits (not fixed on this branch, each with an owner in
[launch-blockers.md](launch-blockers.md)):**

1. Uploaded media would not survive a container restart on Cloudflare (blocker #17). On
   compose it lives on the `uploads` volume and is fine.
2. Exactly one API container is possible while Socket.IO keeps rooms in memory (ADR CF-8).
3. ClamAV signature freshness has no Prometheus metric on Cloudflare (blocker #19); the
   `ClamavSignaturesStale` alert lives in `deploy/observability/alerts.yml` and scrapes a
   host that does not exist there.
4. In-memory rate-limit and MFA-challenge state resets on every restart (D-38, ADR CF-9).
5. The container uses Cloudflare's deprecated `default` scheduling policy (ADR CF-13,
   blocker #22). Migrating drops `max_instances`, which is the setting that keeps Socket.IO
   on one instance — so the migration must enforce that rule in code.
