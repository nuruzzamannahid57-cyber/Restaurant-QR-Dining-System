# Deployment status

What is actually running, what is not, and how to tell the difference from the outside. This
page is a snapshot, not a plan — `vercel-architecture.md` and `cloudflare-architecture.md` are
the designs, and this is where the two stand today.

Last updated: 2026-12-05.

---

## 1. The two halves, separately

| Half                 | Platform                                         | State                                                                                 |
| -------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Web (Next.js 15)     | Vercel, team `cyberking`, project `qrdining-web` | **Deployed.** `dpl_DKWZfY5Ezd4q4wvUBnGogUDXrACe` of `a8d436d` reached `READY` in 55 s |
| API (NestJS + clamd) | Cloudflare Containers, Worker `qrdining-api`     | **Not deployed.** No image was built, no Worker was published                         |
| Database             | Supabase Postgres                                | **Schema applied, not seeded.** 36 tables + 28 enums, 0 rows, no staff accounts       |

The web tier is therefore a real deployment with nothing behind it. That is the intended
half-way state of the Vercel pass, not a failure of it.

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

Observed on the deployed alias, `/staff/login`:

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

1. **Build and push the API image**, digest noted (`infra/cloudflare/README.md` steps 1–2).
2. **Deploy the API Worker** with `CLOUDFLARE_API_PUBLIC=true` so it has a hostname — the
   hybrid branch of that README. Confirm `GET https://qrdining-api.<account>.workers.dev/health/ready`
   answers `403` without an assertion: that is the perimeter working.
3. **Generate `EDGE_ASSERTION_SECRET` once**, put it in the Worker
   (`wrangler secret put`) and in the Vercel project.
4. **Set `API_ORIGIN`** on the Vercel project and **redeploy**.
5. **Baseline, then seed** the database: `prisma migrate resolve --applied 0001_init` once
   (section 3), then the seed and the real admin from `seed-and-first-login.md`. The schema is
   already in place; only the rows are missing.
6. **Run the smoke script** with both URLs; every line should read `ok`.

Until step 4 completes, `/staff/login` will keep answering "Request failed" — correctly,
because half a deployment is not a deployment.
