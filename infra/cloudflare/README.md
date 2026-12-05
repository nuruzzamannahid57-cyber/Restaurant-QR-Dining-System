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

# 4. The hostname. With a custom domain:
#    Dashboard → Workers → qrdining-web → Settings → Domains & Routes → Add custom domain.
#    Without one — the deployment decision here — the Worker already has a public name
#    because apps/web/wrangler.jsonc sets "workers_dev": true:
#      https://qrdining-web.<account-subdomain>.workers.dev
#    The account subdomain is shown on Workers & Pages → Overview.
#
#    Attach nothing to the API Worker. It keeps workers_dev: false, no route and no preview
#    URL: the service binding is the only way in (ADR CF-2). If you find yourself adding a
#    hostname for qrdining-api, stop — unless the web tier is Vercel, in which case read the
#    next section instead of this step.

# 5. Prove it.
sh scripts/cloudflare/smoke.sh https://qrdining-web.<account-subdomain>.workers.dev https://qrdining-api.<account>.workers.dev
```

The site URL is the one value that must be known **before** the first deploy, because
`vars.CLOUDFLARE_SITE_URL` feeds the smoke test and the production boot rules: read it off the
dashboard and set it first, not after.

The last argument is optional, and it is the only way to prove the negative that matters
most: that the API is not reachable from the internet. Without it the smoke script reports
that check as _skipped_ rather than passed.

### If the web tier is Vercel (hybrid)

[`docs/vercel-architecture.md`](../../docs/vercel-architecture.md) puts the Next.js app on
Vercel and keeps the API here. That changes steps 3 and 4: there is no web Worker, and the
API Worker **does** need a hostname, because a service binding cannot cross platforms. This
is decision **CF-14** — read it before you do it, because it is the one deployment in this
repository where the API is reachable from the internet.

```bash
# 2 (hybrid). Same as step 2, plus the one flag that makes the Worker addressable.
cd infra/cloudflare/api
npm ci
sed -e "s/REPLACE_WITH_RELEASE_DIGEST/sha256:<digest>/" \
    -e 's/"workers_dev": false/"workers_dev": true/' \
    wrangler.jsonc > wrangler.deploy.jsonc
npx wrangler secret put EDGE_ASSERTION_SECRET -c wrangler.deploy.jsonc   # same value as Vercel
npx wrangler deploy -c wrangler.deploy.jsonc
# → https://qrdining-api.<account>.workers.dev

# 3 (hybrid). Nothing to deploy: Vercel builds the app (step 3 of the first block is for
#    the Cloudflare web Worker and does not run).

# 4 (hybrid). In Vercel → qrdining-web → Settings → Environment Variables:
#      API_ORIGIN            = https://qrdining-api.<account>.workers.dev
#      EDGE_CLIENT_IP_SOURCE = vercel
#      EDGE_ASSERTION_SECRET = the same value, type encrypted
#    API_ORIGIN is baked into the /api rewrite at build time, so redeploy afterwards.

# 5 (hybrid). Prove it — the second argument is now mandatory, not optional.
sh scripts/cloudflare/smoke.sh https://qrdining-web-cyberking.vercel.app \
  https://qrdining-api.<account>.workers.dev
```

A `403` from the API host is the design working, not a fault: without a signed assertion
there is nothing to answer. What you are checking is that it is a `403` and not an answer.

Two things this shape costs, stated plainly:

- **No WAF on `workers.dev`.** Rules live on a zone, and `<account>.workers.dev` is not one,
  so the rate limits in [`waf/rules.md`](waf/rules.md) cannot be attached. If you want them,
  put the API on `api.<your-domain>` with `"routes"` in the rendered config and add the rules
  for that hostname — then the assertion _and_ the edge limits are in front of the container.
- **`EDGE_TRUST_MODE=optional` is not available as a rotation shortcut here.** The step-1
  trick in _Rotating_ below is safe on the binding path because the container has no public
  port. With a public hostname it would briefly accept unsigned traffic from anyone. Rotate
  by deploying the new secret to Vercel and the Worker within the same minute instead, or
  accept a short outage at a time you choose.

## What a first deploy still does not give you

Say these out loud before someone expects them:

- **Uploaded photos do not survive a container restart** (launch blocker #17). The menu, the
  ordering and the payments are all in Postgres; the images are on a disk that goes away.
- **One container, no failover** (ADR CF-8). A crash is a short outage.
- **ClamAV freshness is monitored less well** than on compose (blocker #19).
- **The container policy is deprecated** (ADR CF-13, blocker #22) — it works today.

## Deploying after that

Push a `v*` tag, or run **Deploy (Cloudflare)** from the Actions tab. The workflow deploys
both Workers by default. On the hybrid path set two repository variables instead of editing
it:

| Variable                    | Cloudflare-only | Vercel hybrid                                | Effect                                                  |
| --------------------------- | --------------- | -------------------------------------------- | ------------------------------------------------------- |
| `CLOUDFLARE_API_PUBLIC`     | **unset**       | `true`                                       | renders the API Worker with `workers_dev: true` (CF-14) |
| `CLOUDFLARE_WEB_TIER`       | `worker`        | `vercel`                                     | `vercel` skips building and deploying the web Worker    |
| `CLOUDFLARE_SITE_URL`       | the web URL     | the Vercel URL                               | smoke-test target, and the origin users are told about  |
| `CLOUDFLARE_API_WORKER_URL` | **unset**       | `https://qrdining-api.<account>.workers.dev` | gives the smoke script its one negative check           |

Cloudflare-only is the stricter of the two, and worth stating plainly: with the web tier as a
Worker, `/api/*` arrives over the `API` service binding, so the API needs **no hostname at
all**. Leaving `CLOUDFLARE_API_PUBLIC` unset keeps `workers_dev: false` (ADR CF-2) and the only
route into the container is a request from `qrdining-web`. Unsetting `CLOUDFLARE_API_WORKER_URL`
is then correct rather than lazy: the smoke script reports the "API is not publicly reachable"
check as _skipped_, and there is no public URL for it to test.

Leaving `CLOUDFLARE_API_PUBLIC` unset is not harmless on the hybrid path: a deploy would
flip the API back to private and every `/api/*` call through Vercel would fail. The workflow
asserts that the config still contains the line it flips, so a future edit to
`wrangler.jsonc` fails loudly instead of silently deploying the wrong shape. The workflow does
steps 0–3 and 5 with the digest it built, and is gated on the repository variable
`CLOUDFLARE_DEPLOY_ENABLED=true` so a fork cannot deploy into someone else's account.

Repository variables: `CLOUDFLARE_SITE_URL`, `CLOUDFLARE_API_WORKER_URL`.
Repository secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `DATABASE_URL`.

## Rotating `EDGE_ASSERTION_SECRET`

The web Worker signs, the API verifies. During a rotation both values must be accepted, so:

1. Set `EDGE_TRUST_MODE=optional` on the API Worker (it accepts a missing assertion for the
   length of the change; the container is still unreachable from outside — **only** on the
   binding path; on the hybrid path with a public hostname, do not do this, see the note
   above).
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
