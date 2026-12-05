# Deployment status

What is actually running, what is not, and how to tell the difference from the outside. This
page is a snapshot, not a plan — `vercel-architecture.md` and `cloudflare-architecture.md` are
the designs, and this is where the two stand today.

Last updated: 2026-12-05.

---

## 1. The two halves, separately

| Half                 | Platform                                     | State                                                                                    |
| -------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Web (Next.js 15)     | Cloudflare Workers, Worker `qrdining-web`    | **Not deployed.** A Vercel build of `a8d436d` still answers, but is no longer the target |
| API (NestJS + clamd) | Cloudflare Containers, Worker `qrdining-api` | **Not deployed.** No image was built, no Worker was published                            |
| Database             | Supabase Postgres                            | **Schema applied, not seeded.** 36 tables + 28 enums, 0 rows, no staff accounts          |

The target changed: both halves belong on Cloudflare. The web Worker is public at
`https://qrdining-web.<account-subdomain>.workers.dev` — `apps/web/wrangler.jsonc` sets
`workers_dev: true`, because this deployment has no custom domain — and the API Worker stays
private behind the `API` service binding (`workers_dev: false`, ADR CF-2). That asymmetry is
the security property, not an oversight: with the web tier as a Worker, `/api/*` never leaves
Cloudflare and the container needs no hostname at all.

The Vercel deployment from the previous pass is still live and still returns `404` on `/api/*`
for exactly the reason it always did — `API_ORIGIN` unset, nothing to rewrite to. It is no
longer where the site is meant to live; treat it as an artefact of the earlier plan.

### Web project configuration as deployed

| Variable                | Value                              |
| ----------------------- | ---------------------------------- |
| `EDGE_CLIENT_IP_SOURCE` | `vercel` (plain, all environments) |
| `API_ORIGIN`            | **unset**                          |
| `EDGE_ASSERTION_SECRET` | **unset**                          |

With `API_ORIGIN` unset, `apps/web/next.config.ts` falls back to `http://127.0.0.1:3001`, so
the `/api/*` rewrite that was compiled into this build points at loopback. Nothing listens
there inside Vercel's infrastructure, and the rewrite fails before any request reaches an API
that does not exist.

## 2. What a browser sees today, and why

Observed on the Vercel alias (the previous target) — the same two `404`s appear on any
tier while there is no API behind it:

```
GET /staff/login           200  — the form renders, bilingual toggle included
POST /api/auth/login       404
POST /api/auth/refresh     404
form                        "Request failed"
```

`404` is the signature of **"there is nowhere to rewrite to"**, not of a rejected credential.
The distinction matters because it is the first thing to check before debugging anything else:

| Symptom                     | Meaning                                                                                                                              | Fix                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `404` on every `/api/*`     | `API_ORIGIN` unset (rewrite points at loopback), or set but not redeployed                                                           | set `API_ORIGIN`, **redeploy** — it is baked in at build time |
| `502` / timeout on `/api/*` | `API_ORIGIN` set, API unreachable (cold container, wrong hostname)                                                                   | `wrangler tail qrdining-api`, check the container is up       |
| `403 UNTRUSTED_EDGE`        | API is up and refusing you: `EDGE_ASSERTION_SECRET` differs between Vercel and the Worker, or Vercel is not forwarding the assertion | set the same secret in both places (ADR CF-14)                |
| `401` with a real password  | no such account, or the account's TOTP grace has expired                                                                             | see `seed-and-first-login.md`                                 |
| Vercel login page           | team deployment protection on a `*.vercel.app` alias                                                                                 | attach a domain, or turn protection off for the project       |

A password that fails the policy never reaches this table: it is refused at creation with
`PASSWORD_POLICY_VIOLATION`, minimum length 12.

## 3. The database, as it stands

`0001_init` — the hand-written 38,821-byte migration, sha256 `a61cced3…0bb6e` — is applied to
the Supabase project. It went in **by hand**, in seven transactions, because `prisma migrate
deploy` needs the Prisma engine binaries and that download is unavailable in the environment
doing the work. Verified afterwards rather than assumed:

| Object  | Expected from the file                            | In `public`       |
| ------- | ------------------------------------------------- | ----------------- |
| tables  | 36 `CREATE TABLE`                                 | 36, name for name |
| enums   | 28 `CREATE TYPE`                                  | 28                |
| columns | 490 column definitions                            | 490               |
| indexes | 54 `CREATE INDEX` + 36 primary keys + 20 `UNIQUE` | 110               |
| FKs     | 63                                                | 63                |
| rows    | —                                                 | 0 in every table  |

Then a write test, inside a transaction that was rolled back: inserts into `tables`,
`audit_logs` and `daily_counters` took their defaults (`'FREE'::"TableStatus"`, `0`,
`CURRENT_TIMESTAMP`), the `BIGSERIAL` on `audit_logs.seq` allocated `1`, the daily-counter
`ON CONFLICT … DO UPDATE` incremented, and the rollback left every table empty. So the schema
accepts writes and enforces its defaults — it is **not** a shell of empty types.

Two things to know before touching this database:

- **`prisma migrate deploy` will now fail.** `_prisma_migrations` does not exist, because the
  DDL ran outside Prisma; a deploy would try to create 36 tables and 28 enums that are already
  there and abort on the first `already exists`. Record the baseline once, from a machine that
  can reach the database:

  ```bash
  npx prisma migrate resolve --applied 0001_init --schema apps/api/prisma/schema.prisma
  ```

  That writes the `_prisma_migrations` row with the checksum Prisma computes from the file,
  after which `migrate deploy` is a no-op until the next migration. Hand-inserting the row also
  works, but the checksum then has to be the file's sha256 or every later `migrate status`
  reports the migration as modified. **Not done yet** — it needs the database password, which
  stays with you.

- **RLS is on, and there are no policies.** All 36 tables have row-level security enabled by
  Supabase's `ensure_rls` event trigger, and `pg_policies` is empty for `public`, so the `anon`
  and `authenticated` keys reach zero rows even though PostgREST still holds table privileges
  on them. The API connects as `postgres`, which has `BYPASSRLS`, so Prisma is unaffected.
  `service_role` also bypasses RLS by design — that key is a server secret and must never reach
  a browser. Nothing in this app uses PostgREST; if that ever changes, the default-deny needs
  revisiting deliberately rather than by adding a blanket policy.

## 4. What remains, in order

1. **Baseline the database first.** `prisma migrate resolve --applied 0001_init` (section 3).
   The deploy workflow runs `prisma migrate deploy`, which fails on `already exists` while
   `_prisma_migrations` is empty — so this is a precondition, not housekeeping.
2. **Set the repository variables** (Settings → Secrets and variables → Actions):
   `CLOUDFLARE_DEPLOY_ENABLED=true`, `CLOUDFLARE_WEB_TIER=worker`,
   `CLOUDFLARE_SITE_URL=https://qrdining-web.<account-subdomain>.workers.dev`.
   Leave `CLOUDFLARE_API_PUBLIC` and `CLOUDFLARE_API_WORKER_URL` **unset** — that is what keeps
   the API private; `infra/cloudflare/README.md` §"Deploying after that" explains why.
3. **Set the secrets**: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `DATABASE_URL`
   (session-mode pooler, port 5432, `sslmode=require`).
4. **Set the API Worker's own secrets**, because `NODE_ENV=production` will not boot without
   them: `JWT_SECRET`, `MFA_ENCRYPTION_KEY`, `EDGE_ASSERTION_SECRET`, `SSLCOMMERZ_STORE_ID`,
   `SSLCOMMERZ_STORE_PASSWORD`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`,
   `PAYMENT_RETURN_BASE_URL` (the web Worker's URL). A container that boots with a weakened
   control is worse than one that exits — a failed boot here is the design working.
5. **The web Worker needs `EDGE_ASSERTION_SECRET` too** — the same value — or every `/api/*`
   call reaches the container unasserted and is refused with `403 UNTRUSTED_EDGE`.
6. **Run Deploy (Cloudflare)** from the Actions tab. It builds and pushes the image, applies
   migrations, deploys the API, builds the web Worker with OpenNext and deploys it.
7. **Seed**, then create the real admin (`seed-and-first-login.md`). The schema is in place;
   only the rows are missing.
8. **Run the smoke script** against the `workers.dev` URL. The "API is not publicly reachable"
   check will read `skip`, which is correct for a private API.

Until steps 6–7 are done, `/staff/login` answers `404` on `/api/*` — and that is the honest
signature of "no API yet", not of a wrong password.
