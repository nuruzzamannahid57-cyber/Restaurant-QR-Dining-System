# infra/cloudflare

The pieces that make the Cloudflare deployment real. The reasoning is in
[`docs/cloudflare-architecture.md`](../../docs/cloudflare-architecture.md); this file is
only what to type.

```
infra/cloudflare/
├── api/                 Worker + Container that runs the NestJS image
│   ├── src/index.ts     request forwarding, cron keep-alive
│   ├── src/container.ts the Durable Object that owns the container
│   ├── Dockerfile       released API image + loopback ClamAV
│   ├── entrypoint.sh    starts clamd, then the API as `node`
│   ├── clamd.conf
│   └── freshclam.conf
├── waf/rules.md         what to configure in the dashboard
└── README.md            this file
```

The web Worker's configuration lives with the app it builds
(`apps/web/wrangler.jsonc`, `apps/web/open-next.config.ts`, `apps/web/cloudflare-worker.ts`).

## Prerequisites

- A Cloudflare account with Workers, Containers and Images enabled, and the zone's DNS.
- `wrangler` authenticated (`wrangler login`, or `CLOUDFLARE_API_TOKEN` +
  `CLOUDFLARE_ACCOUNT_ID` in CI).
- A managed PostgreSQL reachable from Cloudflare's egress, with TLS.
- The secrets from [`docs/key-rotation.md`](../../docs/key-rotation.md), plus
  `EDGE_ASSERTION_SECRET` (32+ random bytes, base64url; **different** from `JWT_SECRET` and
  `MFA_ENCRYPTION_KEY` — the API refuses to boot otherwise).
- Docker, once, to build the scanner image. Nothing else needs it.

### The database, in practice (Supabase / Neon / RDS)

The container is a long-lived Node process with Prisma's own pool, not a per-request Worker,
so a **session-mode** endpoint is the right one:

| Provider | Use                                                                                       | Why not the alternative                                                                                                                                                          |
| -------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supabase | the pooler on **port 5432** (`aws-0-<region>.pooler.supabase.com`, user `postgres.<ref>`) | `db.<ref>.supabase.co` is IPv6-only on newer projects and Cloudflare egress is not guaranteed IPv6; port **6543** is transaction mode, which breaks Prisma's prepared statements |
| Neon     | the pooled host with `?sslmode=require`                                                   | the direct host also works, but the pooled one survives a cold start's connection burst                                                                                          |
| RDS      | the instance endpoint, TLS on                                                             | a proxy is optional at this size                                                                                                                                                 |

`sslmode=require` in every case. There is **no `directUrl`** in the Prisma datasource, so
migrations and runtime share one URL — which is why it must be the session-mode endpoint and
not a transaction-mode pooler.

### Secrets to set (API Worker)

`wrangler secret put NAME -c infra/cloudflare/api/wrangler.deploy.jsonc` for each of:

| Secret                                                 | Notes                                                      |
| ------------------------------------------------------ | ---------------------------------------------------------- |
| `DATABASE_URL`                                         | session-mode endpoint above                                |
| `JWT_SECRET`                                           | 32+ chars, `openssl rand -base64 48`                       |
| `MFA_ENCRYPTION_KEY`                                   | base64 of exactly 32 bytes                                 |
| `EDGE_ASSERTION_SECRET`                                | 32+ chars, **same value on the web Worker**                |
| `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`     | sandbox ids until the live test in blocker #2              |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | the restaurant's own mailbox (blocker #3)                  |
| `SESSION_COOKIE_SECRET`                                | if it is not derived from `JWT_SECRET` in your environment |

Everything else is a `var` in `wrangler.jsonc`. `NODE_ENV=production` is set there, and the
process refuses to boot if the production rules in `apps/api/src/config/env.schema.ts` are not
met — a failed boot is the design working.

The **web** Worker needs one secret: `EDGE_ASSERTION_SECRET`, the same value.

### Pre-flight, without an account

Both of these run offline and catch most of what goes wrong:

```bash
cd apps/web && npx opennextjs-cloudflare build && npx wrangler deploy --dry-run -c wrangler.jsonc
cd infra/cloudflare/api && npx wrangler deploy --dry-run -c wrangler.jsonc
wrangler whoami        # if this says "not authenticated", nothing below will work
```

## First deploy, in order

```bash
# 0. Nothing below is safe to skip: the schema before the code that expects it.
npm ci && npm run build -w @qrdining/shared && npm run build -w @qrdining/api
DATABASE_URL=... npx prisma migrate deploy --schema apps/api/prisma/schema.prisma

# 1. The API image: the released image plus loopback ClamAV (ADR CF-6).
docker build -f infra/cloudflare/api/Dockerfile \
  --build-arg API_IMAGE=ghcr.io/<owner>/<repo>-api@sha256:<release-digest> \
  -t ghcr.io/<owner>/<repo>-api-cloudflare:<tag> .
docker push ghcr.io/<owner>/<repo>-api-cloudflare:<tag>
# note the pushed digest: everything below uses it, never the tag.

# 2. The API Worker. Substitute the digest; the committed config keeps a placeholder
#    on purpose, so a deploy can never silently be "whatever the tag points at".
cd infra/cloudflare/api
npm ci                     # the lockfile is committed; the tooling is pinned like the app
sed "s/REPLACE_WITH_RELEASE_DIGEST/sha256:<digest>/" wrangler.jsonc > wrangler.deploy.jsonc
npx wrangler secret put DATABASE_URL        -c wrangler.deploy.jsonc
npx wrangler secret put JWT_SECRET          -c wrangler.deploy.jsonc
npx wrangler secret put MFA_ENCRYPTION_KEY  -c wrangler.deploy.jsonc
npx wrangler secret put EDGE_ASSERTION_SECRET -c wrangler.deploy.jsonc
# …the rest of docs/deployment.md §10
npx wrangler deploy -c wrangler.deploy.jsonc
cd -

# 3. The web Worker.
cd apps/web
npm install --no-save --no-audit --no-fund @opennextjs/cloudflare@1.20.20 wrangler@4.171.0
npx wrangler secret put EDGE_ASSERTION_SECRET   # same value as step 2
npx opennextjs-cloudflare build                 # never deploy before this
npx wrangler deploy
cd -

# 4. Attach the hostname (not in the committed config, deliberately).
#    Dashboard → Workers → qrdining-web → Settings → Domains & Routes → Add custom domain.
#    Attach it to the WEB Worker only. qrdining-api has no route, no workers.dev hostname and
#    no preview URL: the service binding is the only way in (ADR CF-2). If you find yourself
#    adding a hostname for it, stop — that undoes the isolation the smoke script checks.

# 5. Prove it.
sh scripts/cloudflare/smoke.sh https://menu.example.com https://qrdining-api.<account>.workers.dev
```

The last argument is optional, and it is the only way to prove the negative that matters
most: that the API is not reachable from the internet. Without it the smoke script reports
that check as _skipped_ rather than passed.

## What a first deploy still does not give you

Say these out loud before someone expects them:

- **Uploaded photos do not survive a container restart** (launch blocker #17). The menu, the
  ordering and the payments are all in Postgres; the images are on a disk that goes away.
- **One container, no failover** (ADR CF-8). A crash is a short outage.
- **ClamAV freshness is monitored less well** than on compose (blocker #19).
- **The container policy is deprecated** (ADR CF-13, blocker #22) — it works today.

## Deploying after that

Push a `v*` tag, or run **Deploy (Cloudflare)** from the Actions tab. The workflow does
steps 0–3 and 5 with the digest it built, and is gated on the repository variable
`CLOUDFLARE_DEPLOY_ENABLED=true` so a fork cannot deploy into someone else's account.

Repository variables: `CLOUDFLARE_SITE_URL`, `CLOUDFLARE_API_WORKER_URL`.
Repository secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `DATABASE_URL`.

## Rotating `EDGE_ASSERTION_SECRET`

The web Worker signs, the API verifies. During a rotation both values must be accepted, so:

1. Set `EDGE_TRUST_MODE=optional` on the API Worker (it accepts a missing assertion for the
   length of the change; the container is still unreachable from outside).
2. Set the new secret on the **API** Worker, deploy, confirm `/api/health/ready` is ok.
3. Set the new secret on the **web** Worker, deploy, confirm a guest page renders.
4. Set `EDGE_TRUST_MODE=required` on the API Worker, deploy, run the smoke script.

Step 1 is what makes this safe; skipping it turns a rotation into an outage for every guest
mid-service.

## Troubleshooting

| Symptom                                         | Look here                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------- |
| `403 UNTRUSTED_EDGE` on every API call          | the two Workers hold different secrets, or the web Worker has none              |
| `502` from `/api/*`                             | the API Worker or its container is down: `wrangler tail qrdining-api`           |
| Uploads refused, everything else fine           | clamd did not start: the entrypoint logs a `clamav:` line                       |
| Guest pages render but images are the originals | the `IMAGES` binding is missing or Images is not enabled on the zone (ADR CF-4) |
| `/dev/gallery` returns 200                      | `ENABLE_GALLERY` is set in the deployed vars; unset it and redeploy             |
