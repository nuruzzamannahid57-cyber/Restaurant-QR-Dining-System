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
| Database             | Supabase Postgres                                | **Not seeded.** No tables, no staff accounts                                          |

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

## 3. What remains, in order

1. **Build and push the API image**, digest noted (`infra/cloudflare/README.md` steps 1–2).
2. **Deploy the API Worker** with `CLOUDFLARE_API_PUBLIC=true` so it has a hostname — the
   hybrid branch of that README. Confirm `GET https://qrdining-api.<account>.workers.dev/health/ready`
   answers `403` without an assertion: that is the perimeter working.
3. **Generate `EDGE_ASSERTION_SECRET` once**, put it in the Worker
   (`wrangler secret put`) and in the Vercel project.
4. **Set `API_ORIGIN`** on the Vercel project and **redeploy**.
5. **Migrate and seed** the database (`seed-and-first-login.md`), then create the real admin.
6. **Run the smoke script** with both URLs; every line should read `ok`.

Until step 4 completes, `/staff/login` will keep answering "Request failed" — correctly,
because half a deployment is not a deployment.
