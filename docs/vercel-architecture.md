# Vercel architecture

> **Superseded as the target.** The web tier is moving to the Cloudflare web Worker
> (`qrdining-web`, public at `https://qrdining-web.<account-subdomain>.workers.dev`) with the
> API private behind its service binding; see
> [`deployment-status.md`](deployment-status.md) §1 and
> [`infra/cloudflare/README.md`](../infra/cloudflare/README.md). This document is kept because a
> Vercel deployment from the earlier pass is still live, and because the hybrid arrangement —
> Next.js on Vercel, API on Cloudflare — remains a supported configuration (ADR CF-14).

How this system runs when the web tier runs on Vercel: what Vercel can host, what it
cannot, what the API has to be told so it still knows who a client is, and what has
actually been verified in this checkout.

Vercel is a web-tier host, not a host for this system. That is the whole of this
document: the Next.js app deploys unchanged, and the NestJS API needs a container
somewhere else. Both halves are described below, and
[`deployment.md`](deployment.md) stays the authority for the API itself.

Related: [`cloudflare-architecture.md`](cloudflare-architecture.md) (the other edge
deployment), [`deployment.md`](deployment.md) §7 (edge configuration),
[`launch-blockers.md`](launch-blockers.md), [`security.md`](security.md).

---

## 1. The shape

```
                              ┌───────────────────────────────────────┐
   guest phone ──HTTPS──▶     │ Vercel                                │
   staff tablet               │  ├ TLS, CDN, next/image optimiser     │
                              │  └ Next.js 15 (apps/web)              │
                              │      middleware.ts: nonce CSP,        │
                              │      signs the client address         │
                              └───────────────┬───────────────────────┘
                                              │ /api/*  (external rewrite)
                                              │ x-qrdining-edge: HMAC
                              ┌───────────────▼───────────────────────┐
                              │ Cloudflare Containers                 │
                              │  Worker: qrdining-api (public host)   │
                              │  └ Container: NestJS + Socket.IO      │
                              │      clamd 127.0.0.1:3310             │
                              │      in-process timers (see §2)       │
                              └───────────────┬───────────────────────┘
                                              │ TLS
                                              ▼
                                    ┌──────────────────┐
                                    │ Postgres         │
                                    │ (Supabase / RDS) │
                                    └──────────────────┘
```

One origin for the browser. `/api/*` is a rewrite, not a redirect and not a second
domain: the refresh cookie stays first-party, `__Host-` prefixes keep working, and the
CSP's `connect-src 'self'` stays true.

The API half is [`cloudflare-architecture.md`](cloudflare-architecture.md): the API Worker
owns one container, and because the web tier is no longer a Worker it needs a hostname —
decision **CF-14**, the one place in this repository where "the API is not addressable from
the internet" stops being true. `EDGE_TRUST_MODE=required` holds the line instead: a request
without a signed assertion is refused before any handler runs. Know the cost before deploying
it — the assertion secret becomes the entire perimeter, and Vercel's egress cannot be
allowlisted because it is not a fixed set of addresses.

## 2. Why the API cannot also live on Vercel

Each of these is a hard requirement of code that already exists, not a preference:

| The API does this                                                                                                                              | Vercel Functions cannot                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Scans every upload with clamd over TCP (`CLAMAV_HOST`, `UPLOAD_SCANNER=clamav`, refused at boot otherwise)                                     | run a sidecar process next to the function |
| Stores uploads under `UPLOAD_DIR` and serves `/media/:id` from that directory                                                                  | give two instances the same writable disk  |
| Runs `setInterval` work: e-bill dispatch, maintenance sweep, reconciliation (`billing/ebill.dispatcher.ts`, `maintenance/`, `reconciliation/`) | keep a process alive between requests      |
| Serves Socket.IO at `/rt` for game rooms (`realtime/`)                                                                                         | accept a WebSocket upgrade into a function |

A Vercel deployment that "worked" by disabling the scanner, writing to `/tmp`, and
dropping the socket would not be this product. So the split is not a compromise to
document away — it is the deployment.

## 3. A request, end to end

1. The browser fetches `https://<web-domain>/t/<token>/menu`. Vercel serves the Next.js
   app; `middleware.ts` mints the CSP nonce and, because `EDGE_ASSERTION_SECRET` is set,
   signs the client address into `x-qrdining-edge`.
2. The page's client code calls `/api/...` on the same origin. `next.config.ts` rewrites
   it to `${API_ORIGIN}/...`; the signed header travels with it.
3. The API verifies the HMAC (`apps/api/src/traffic/edge-assertion.ts`), replaces
   `x-forwarded-for` with the signed address, and classifies the request as venue or
   off-site exactly as it does behind Caddy or a Cloudflare Worker.
4. Anything without a valid assertion is refused with `UNTRUSTED_EDGE` when
   `EDGE_TRUST_MODE=required`.

`API_ORIGIN` never reaches the browser: it is a server-side rewrite target, so the API
host is not something a guest can discover from the page source, and the API itself does
not need a public, guessable hostname — only one Vercel's proxy can reach.

## 4. The trust boundary: which header holds the address

`apps/web/src/lib/edge-assertion.ts` reads exactly one header, chosen by
`EDGE_CLIENT_IP_SOURCE`:

| `EDGE_CLIENT_IP_SOURCE` | Header read              | Who overwrites it |
| ----------------------- | ------------------------ | ----------------- |
| `cloudflare` (default)  | `cf-connecting-ip`       | Cloudflare        |
| `vercel`                | `x-vercel-forwarded-for` | Vercel            |

The setting exists so a client cannot choose its own identity. "Use whichever header is
present" would let a request to Vercel carry a forged `cf-connecting-ip`, be signed under
it, and walk past the per-address rate limits and the admin IP allowlist. Vercel
documents `x-forwarded-for` as overwritten and `x-vercel-forwarded-for` as the copy a
fronting proxy cannot touch; that is why the second one is used.

An unrecognised value falls back to `cloudflare`, which on Vercel reads a header Vercel
never sets: no assertion, and a `required` API answers 403. The failure is a refused
request, not a believed address.

The API strips `x-vercel-forwarded-for` in every mode, alongside `cf-connecting-ip` and
`x-real-ip`, so an unsigned copy can never influence it.

## 5. Decisions

### VD-1 — Vercel hosts the web tier only, and the API runs on Cloudflare Containers

The container host chosen for this deployment is Cloudflare Containers
([`infra/cloudflare/api`](../infra/cloudflare/api)), because it is the only one of the
candidates this repository already carries a reviewed configuration for: the image is
pinned by digest, clamd runs on loopback inside it, and the Worker around it is the
`qrdining-api` the Cloudflare documents describe. What it does **not** give is a
persistent disk — a container's writable filesystem is ephemeral, so uploaded photos
survive a restart only until the next deploy (launch blocker #17, unchanged by this
document).

The alternatives stay valid and are no worse: any host that runs the root `Dockerfile`
with a volume and a clamd sidecar, or the single-VPS compose stack in
`docker-compose.prod.yml` where the volume, the database and the backups are all on one
machine.

### VD-2 — `/api/*` stays a same-origin rewrite

No `NEXT_PUBLIC_API_BASE` pointing at another host, no CORS relaxation. The alternative
(API on `api.example.com`, called directly) would force `SameSite=None` cookies, an
`__Host-` prefix that no longer means anything, a CSP `connect-src` exception, and a
public API hostname. The rewrite costs one hop and keeps every one of those controls
intact.

Vercel's external rewrites have a response-duration limit and do not carry WebSocket
upgrades, so the browser-facing product must keep using its polling hooks
(`apps/web/src/lib/hooks.ts`). The web client does not open a socket today; this
constraint is what would stop it starting to.

### VD-3 — the client address is signed from the platform header, by configuration

§4. One environment variable, fail-closed default. No detection heuristics.

### VD-4 — builds run from the repository root

`apps/web/vercel.json` sets:

```
installCommand: cd ../.. && npm ci --ignore-scripts
buildCommand:  cd ../.. && npm run build -w @qrdining/shared && npm run build -w @qrdining/web
```

The project's Root Directory is `apps/web`, but the workspace lives at the repository
root and `@qrdining/shared` has to be compiled before Next can import it. `--ignore-scripts`
matches every other build in this repository: no dependency's install hook runs.

### VD-5 — previews are not production

Every preview URL is a new hostname, so `CORS_ORIGINS`, `PAYMENT_RETURN_BASE_URL` and the
`__Host-` cookie story must be configured for the production domain. A preview is for
looking at the build, not for taking an order.

## 6. Environment variables

On the **web** project (Vercel → Project → Settings → Environment Variables):

| Variable                | Type      | Value                                                                    | Needed by                       |
| ----------------------- | --------- | ------------------------------------------------------------------------ | ------------------------------- |
| `API_ORIGIN`            | plain     | `https://qrdining-api.<account>.workers.dev` — the API Worker's hostname | the rewrite, at build time      |
| `EDGE_CLIENT_IP_SOURCE` | plain     | `vercel`                                                                 | the middleware, at request time |
| `EDGE_ASSERTION_SECRET` | encrypted | the same value the API has                                               | the middleware, at request time |

`EDGE_ASSERTION_SECRET` must be at least 32 characters, and the API refuses to start if
it equals `JWT_SECRET` or `MFA_ENCRYPTION_KEY`
(`apps/api/src/config/env.schema.ts`). Use `encrypted`, not `sensitive`: sensitive
variables are not readable while building, and this one must be readable at request
time.

On the **API** host, the production refusals in `env.schema.ts` are the checklist:
`COOKIE_SECURE=true`, `LOG_LEVEL=info` or higher, `MAIL_TRANSPORT=smtp`,
`UPLOAD_SCANNER=clamav`, `CLAMAV_HOST`, https `CORS_ORIGINS` and
`PAYMENT_RETURN_BASE_URL`, plus:

| Variable                  | Value                                                                 |
| ------------------------- | --------------------------------------------------------------------- |
| `EDGE_TRUST_MODE`         | `required` — the API has no other caller                              |
| `EDGE_ASSERTION_SECRET`   | identical to the web project's                                        |
| `TRUSTED_PROXY_CIDRS`     | the container platform's private CIDR (or `172.28.0.0/24` on compose) |
| `CORS_ORIGINS`            | `https://qrdining-web-cyberking.vercel.app` (the web origin)          |
| `PAYMENT_RETURN_BASE_URL` | the same origin                                                       |
| `DATABASE_URL`            | session-mode pooler URL, `sslmode=require`                            |

`TRUSTED_PROXY_CIDRS` stays required because it is the compose path's control; with
`EDGE_TRUST_MODE=required` the signed address wins over it, so it only has to be the
network the platform's own proxy sits on.

## 7. Deploying

1. **Import the repository** into Vercel (team `cyberking`), Root Directory `apps/web`,
   framework preset Next.js. `apps/web/vercel.json` supplies the install and build
   commands; do not override them in the dashboard.
2. **Set the three web variables** from §6. `API_ORIGIN` is baked into the rewrite at
   build time, so changing it needs a redeploy.
3. **Deploy the API first** (`infra/cloudflare/README.md`, hybrid branch), then confirm
   `GET https://qrdining-api.<account>.workers.dev/health/ready` answers **403** without an
   assertion header. That is the correct answer to a request that did not come through
   Vercel, and it is the only thing between a stranger and the container — read CF-14
   before deciding it is inconvenient.
4. **Deploy the web project**, then check in this order:
   ```
   curl -sS https://<web-domain>/healthz                       # {"status":"ok",...}
   curl -sSI https://<web-domain>/t/<some-token> | grep -i content-security-policy
   curl -sS -o /dev/null -w '%{http_code}\n' https://<web-domain>/api/health/ready
   ```
   The third should be 200 _through Vercel_ and impossible to reach directly on the API
   host without the signed header.
5. **Point the domain** at the web project only. The API host keeps its `workers.dev`
   hostname; nothing in the browser is told it.

**If you keep the `*.vercel.app` alias instead of a domain** — the current choice — the
team's deployment protection answers it with a Vercel login page, and a guest cannot log in.
Turn it off for this project before anyone scans a table card: Vercel → Project → Settings →
Deployment Protection. It is on by default for a reason: the alias is public and guessable
once it is off (which is what a guest menu is), and every preview build of this project
becomes public with it.

## 8. Verified, unverified, and what to watch

Observed on the platform on 2026-12-05, project `qrdining-web`
(`prj_ufRUecmEO7xL35vEq8vkFLB4T5qR`), deployment `dpl_DKWZfY5Ezd4q4wvUBnGogUDXrACe`
of commit `a8d436d`, branch `arena/114f6c63-restaurant-qr-dining-system`:

- **The build succeeds on Vercel.** `npm ci --ignore-scripts` at the repository root
  installed 873 packages in 15 s; the shared package compiled; `next build` compiled in
  8.9 s; the whole build took 55 s and the deployment reached `READY`. The route table
  Vercel printed matches the local build exactly: 23 dynamic routes plus
  `ƒ Middleware 34.8 kB`.
- **The Node.js version is not the one this repository pins.** The build ran on
  `v26.13.1`, and npm printed `EBADENGINE ... required: { node: '>=22.11.0 <23' }`.
  Vercel's project default (`nodeVersion: 26.x`) wins over the `engines` field for a
  range this specific. The build passed, but the runtime then differs from the
  `node:22.22.3` the images use. Set **Settings → General → Node.js Version** to `22.x`
  before going live, or the two deployments of the same commit are not the same runtime.
- **Deployments are behind Vercel Authentication.** The team's default protection is
  `all_except_custom_domains`, so a request to the `*.vercel.app` alias is answered with
  a Vercel login page, not with the app. That is a sane default and it was left alone;
  it is also why the runtime checks in §7 step 4 could not be run from here. Attaching a
  custom domain exempts it, which is the point at which those checks become possible.
- One advisory warning: `The Next.js plugin was not detected in your ESLint
configuration` — the repository lints with its own root config, so this is expected
  and not a failure.

Verified in this checkout (2026-12-05):

- `next build` of `apps/web` succeeds against a workspace build of `@qrdining/shared`,
  with `API_ORIGIN` pointing at a non-existent host: every route is dynamic (`ƒ`), so a
  build never depends on a live API. 23 routes + middleware, 34.8 kB middleware.
- `npx vitest run` for the touched modules: 19 tests in `edge-assertion` and
  `edge-proxy`, including the new Vercel-path cases; `npx jest` for
  `edge-trust.middleware.spec.ts`: 5 tests.
- The Vercel project is linked to this repository and a preview deployment of this
  branch built from `apps/web/vercel.json`. See §9 for what the preview does and does
  not prove.

Not verified here:

- **That Vercel forwards a middleware-set request header to an external rewrite.** The
  header is set on the request before routing, and Next documents request-header
  propagation, but the only proof is a live `GET /api/...` returning 200 while the API
  host refuses the same request without the header. Check this before go-live; if it
  fails, the fix is to proxy `/api` in the middleware (`apps/web/src/lib/edge-proxy.ts`
  already does exactly that on the Cloudflare path) rather than to weaken
  `EDGE_TRUST_MODE`.
- Response-duration ceiling of external rewrites: a slow report request could hit it.
  The API's own timeouts are lower, so this should not surface, but it is unmeasured.
- `next/image` optimisation of `/media/:id` through the rewrite under real traffic.
- Anything about the API host: no deployment exists yet.

## 9. What the preview deployment proves

The deployment that exists today proves the build, the route table and the middleware
bundle; it is **not** a working restaurant. Two things are missing, and both are
deliberate rather than broken:

- no `API_ORIGIN`, so `/api/*` rewrites to `127.0.0.1:3001` and every data-backed page
  fails until an API host is set and the project redeployed (the value is baked into the
  rewrite at build time);
- the Vercel Authentication gate described in §8, so the `*.vercel.app` alias answers
  with a login page until a custom domain is attached.

What it does prove is the part that could have gone wrong: a workspace monorepo builds
on Vercel with the commands in `apps/web/vercel.json`, the middleware is edge-compatible
(including `Buffer` and Web Crypto in the CSP and assertion code), and nothing in the app
needs a live API at build time.

## 10. Cost

Vercel Hobby is free and explicitly non-commercial; a restaurant using it to take orders
is commercial use and needs Pro (per-user pricing). The API host is the smaller line
item — a $5 container with a volume and a clamd sidecar next to it, or the VPS in
`docker-compose.prod.yml` that also holds Postgres and backups.

## 11. Where the code is

| Path                                            | What it is                                                                 |
| ----------------------------------------------- | -------------------------------------------------------------------------- |
| `apps/web/vercel.json`                          | root directory, install and build commands                                 |
| `apps/web/src/lib/edge-assertion.ts`            | signs the platform's client address (`EDGE_CLIENT_IP_SOURCE`)              |
| `apps/web/src/lib/edge-proxy.ts`                | the Cloudflare path's `/api` proxy — the fallback if rewrites drop headers |
| `apps/api/src/traffic/edge-trust.middleware.ts` | verifies the assertion, strips unsigned forwarding headers                 |
| `Dockerfile`                                    | the API image any container host can run                                   |
| `infra/cloudflare/api/`                         | the same image wrapped for Cloudflare Containers                           |
