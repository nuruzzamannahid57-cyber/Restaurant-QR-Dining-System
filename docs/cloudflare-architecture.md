# Cloudflare architecture

How this system runs when it runs on Cloudflare: which pieces exist, what each one is
allowed to trust, what happens when one of them restarts, and what is still unproven.

The compose stack in [`deployment.md`](deployment.md) stays valid and stays first-class —
it is the path this document's decisions must not break, and the path a single-venue
install with no Cloudflare account can still take. Everything below is additive.

Related: [`security.md`](security.md) (controls and threat model),
[`deployment.md`](deployment.md) §7 (edge configuration),
[`launch-blockers.md`](launch-blockers.md) (what a person still has to do),
[`../infra/cloudflare/README.md`](../infra/cloudflare/README.md) (the commands).

---

## 1. The shape, in one picture

```
                              ┌──────────────────────────────┐
   guest phone ──HTTPS──▶     │ Cloudflare edge               │
   staff tablet               │  WAF · rate limits · TLS      │
                              │  (infra/cloudflare/waf)       │
                              └───────────────┬──────────────┘
                                              │  cf-connecting-ip
                              ┌───────────────▼───────────────────────────┐
                              │ Worker: qrdining-web                      │
                              │  @opennextjs/cloudflare (Next.js 15)      │
                              │  ├ /_next/static, icons, fonts → ASSETS   │
                              │  ├ /api/*  → service binding (see below)  │
                              │  └ everything else → SSR + nonce CSP      │
                              │  middleware.ts signs the client address   │
                              └───────┬───────────────────────┬───────────┘
                       service binding│                       │ IMAGES (next/image)
                     (no public host) │                       ▼
                              ┌───────▼───────────────────┐   ┌──────────────────┐
                              │ Worker: qrdining-api      │   │ Cloudflare Images│
                              │  Durable Object (1 named) │   │ transformations  │
                              │  └ Container: node:22     │   └──────────────────┘
                              │      NestJS + Socket.IO   │
                              │      Prisma ──▶ Postgres  │──┐
                              │      clamd 127.0.0.1:3310 │  │ TLS, public endpoint
                              └───────────────────────────┘  │ (Neon / Supabase / RDS)
                                                             ▼
                                                    ┌──────────────────┐
                                                    │ Managed Postgres │
                                                    └──────────────────┘
     cron */5 ──▶ qrdining-api.scheduled() ──▶ keep-alive on the container
```

Three things are deliberately **not** in the picture:

- **No public hostname for the API container.** `workers_dev` and `preview_urls` are off and
  no route is declared, so `qrdining-api` cannot be called from the internet at all. The
  only caller is the web Worker's service binding.
- **No Redis, no queue, no D1, no R2.** The app has never had one (see
  [`decisions.md`](decisions.md) D-38 and this document's ADR CF-9), and adding one to make
  a diagram look modern would add a component to operate for no control gained.
- **No Cloudflare Access in front of guest routes.** A guest scans a QR code and orders; an
  identity provider in that path is a conversion tax, not a control.

---

## 2. Components

| Piece         | File                                                                                                                        | What it is                                                             | Public?                        |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------ |
| Web Worker    | `apps/web/wrangler.jsonc`, `apps/web/cloudflare-worker.ts`                                                                  | OpenNext build of the Next.js app, plus the `/api/*` interception      | yes (hostname per environment) |
| API Worker    | `infra/cloudflare/api/wrangler.jsonc`, `src/index.ts`                                                                       | Forwards every request to one named container; keeps it warm on a cron | **no**                         |
| API container | `infra/cloudflare/api/src/container.ts`                                                                                     | The released NestJS image + loopback clamd                             | no (binding only)              |
| Edge trust    | `apps/api/src/traffic/edge-assertion.ts`, `edge-trust.middleware.ts`; `apps/web/src/lib/edge-assertion.ts`, `edge-proxy.ts` | The HMAC that tells the API who the client is                          | —                              |
| Edge rules    | `infra/cloudflare/waf/rules.md`                                                                                             | WAF, rate limits, cache rules, TLS                                     | dashboard                      |
| Smoke test    | `scripts/cloudflare/smoke.sh`                                                                                               | Post-deploy proof that the above is actually true                      | —                              |
| Deploy        | `.github/workflows/deploy-cloudflare.yml`                                                                                   | migrate → build → deploy → smoke                                       | —                              |

---

## 3. A request, end to end

**A guest opens the menu.**

1. Edge → `qrdining-web`. WAF rules apply; static assets are answered by the `ASSETS`
   binding without waking the app.
2. `apps/web/src/middleware.ts` mints a CSP nonce, sets the policy on both the request and
   the response, and signs the client address into `x-qrdining-edge` when
   `EDGE_ASSERTION_SECRET` and `cf-connecting-ip` are both present.
3. The page renders server-side, reading the API over the binding like any other fetch.

**The guest's browser calls the API (`/api/menu`, `/api/orders`, …).**

1. `cloudflare-worker.ts` sees `/api/*` before Next does and hands it to
   `proxyApiRequest` (`apps/web/src/lib/edge-proxy.ts`).
2. That function drops any `x-qrdining-edge`, `cf-connecting-ip` and `x-real-ip` the client
   sent, signs the real address, and dispatches through the `API` service binding.
3. `qrdining-api` forwards the request to the container unchanged.
4. `EdgeTrustMiddleware` verifies the assertion, deletes every forwarding header, records
   `request.edgeClientIp`, and lets the request through. In `required` mode an absent or
   invalid assertion is a `403 UNTRUSTED_EDGE` — before routing, before the rate limiter,
   before a session is read.
5. `TrafficService.resolve()` prefers the asserted address (`source: 'edge'`), so the
   venue/off-site split, the per-address velocity ceilings and the audit trail see the
   guest's address, not a Worker's.

**The guest's tracker listens (Socket.IO).**

WebSocket upgrades pass through the same binding chain; `@cloudflare/containers` proxies the
upgrade response back untouched. The deployment runs exactly **one** container instance,
which is the only reason Socket.IO's in-process rooms are sound here (ADR CF-8).

**A photo is uploaded.**

`POST /api/admin/menu/:id/image` → API → re-encode → `clamd` on loopback → store → the
`IMAGES` binding serves the responsive variants (ADR CF-4, CF-6).

**The payment gateway calls back.**

Edge → web Worker → binding → API. The webhook path is the one place a third party is the
caller; it is authenticated by the gateway's own signature and idempotency, not by the edge
assertion — the Worker signs whatever address Cloudflare reported, and that is all it
claims.

**Nothing happens.**

A cron trigger fires every five minutes, calls `/health/live` on the container and renews
its activity timeout, so a quiet service does not pay a cold start when the first guest of
the evening scans a code.

---

## 4. The trust boundary (ADR D-47 in code)

The problem in one sentence: on Cloudflare the API's TCP peer is always a Worker, so an
address taken from the socket is the wrong address, and an address taken from a header is
attacker-controlled text.

The answer is a short HMAC, computed where the address is still known and verified where it
is used:

```
x-qrdining-edge: v1.<unix-seconds>.<ip>.<hex hmac-sha256 of "v1.<unix-seconds>.<ip>">
```

| Property   | Value                                                                                    | Why                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Secret     | `EDGE_ASSERTION_SECRET`, ≥ 32 chars, distinct from `JWT_SECRET` and `MFA_ENCRYPTION_KEY` | a leaked token secret must not become a leaked address secret; boot refuses overlap |
| Window     | 90 s (`EDGE_ASSERTION_MAX_SKEW_SECONDS`, 30–300)                                         | a replay is stale before a cached response could be served twice                    |
| Comparison | `timingSafeEqual` on equal-length buffers                                                | no prefix oracle                                                                    |
| Modes      | `off` (compose), `optional` (migration), `required` (Cloudflare production)              | two deployments, one implementation                                                 |
| Failure    | `403 UNTRUSTED_EDGE` before any handler runs                                             | fail closed, and the failure is a documented code                                   |

Evidence, not assertion:

| Claim                                                                       | Test                                                                                                           |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Sign/verify round-trips, IPv6 intact                                        | `apps/api/src/traffic/edge-assertion.spec.ts`                                                                  |
| A forged address is rejected (`bad-signature`)                              | same file                                                                                                      |
| A signature from another secret is rejected                                 | same file                                                                                                      |
| A header older than the window is rejected (`stale`)                        | same file                                                                                                      |
| The web tier and the API agree **byte for byte**                            | pinned HMAC vector asserted in **both** `edge-assertion.spec.ts` and `apps/web/src/lib/edge-assertion.test.ts` |
| Untrusted forwarding headers are deleted, in every mode                     | `edge-trust.middleware.spec.ts`                                                                                |
| `required` mode refuses a request with no assertion                         | same file                                                                                                      |
| A verified address survives into `TrafficService` and classifies as `VENUE` | same file, last block                                                                                          |
| A client cannot smuggle its own assertion through the web tier              | `apps/web/src/lib/edge-proxy.test.ts`                                                                          |
| The web tier signs nothing when no secret is configured (compose path)      | `apps/web/src/lib/edge-assertion.test.ts`                                                                      |

What it does **not** claim: that the assertion proves the request came from Cloudflare.
It proves the request came from something holding the secret — i.e. our own web Worker, or
an operator who has the secret. The protection against a direct request to the container is
that the container has no public hostname (ADR CF-2); the assertion is the second lock, not
the only one.

---

## 5. Decisions

Each of these was open; each is recorded with the alternative that was rejected, because
"we chose X" without "instead of Y" is not a decision.

### CF-1 — The web tier, not a Cloudflare rule, signs the client address

**Context.** Cloudflare can add headers declaratively (Transform Rules), and a rule is
easier to change than a deploy.

**Decision.** Signing happens in Worker code (`apps/web/src/lib/edge-proxy.ts` and
`middleware.ts`), with the secret held as a Worker secret.

**Rejected.** A Transform Rule: it cannot compute an HMAC, and a secret expressed in a
dashboard rule is readable by anyone who can edit rules — a different population from the
people who hold deploy credentials.

**Consequence.** Rotating the secret is a two-secret deploy (`EDGE_ASSERTION_SECRET` on both
Workers, in that order: API first, then web, then remove the old one — see
[`key-rotation.md`](key-rotation.md)). `optional` mode exists exactly to make that window
safe.

### CF-2 — The API Worker has no public hostname

**Decision.** `workers_dev: false`, `preview_urls: false`, no `routes`, and the web Worker
reaches it through a `services` binding named `API`.

**Rejected.** A `api.<domain>` hostname protected by the assertion alone: it would put the
container's DoS surface on the public internet and make the HMAC the only barrier, where a
binding makes it one of two. **One deployment overrules this**: when the web tier is on
Vercel ([`vercel-architecture.md`](vercel-architecture.md)) there is no binding to use, so
the hostname comes back and the cost named in that rejection is paid deliberately — CF-14.

**Consequence.** `/api/*` is intercepted before Next, so the app's `rewrites()` never runs on
Cloudflare. That is why the interception logic lives in a tested module
(`edge-proxy.ts`) rather than inline in the Worker entry.

### CF-3 — OpenNext on Workers, not a static export or a second platform

**Decision.** `@opennextjs/cloudflare` with `main: .open-next/worker.js`,
`assets.directory: .open-next/assets`, `nodejs_compat`, compatibility date `2026-08-04`.

**Rejected.** A static export (`output: 'export'`): the app needs a per-request nonce for its
CSP, server-side rendering of the venue banner and the `/api` proxy. Losing any of those to
fit a hosting model is a regression, not a port.

**Consequence.** `middleware.ts` stays `middleware.ts`. Next 16 renames middleware to
`proxy.ts` and runs it on the Node runtime; the adapter supports that only recently, and this
app is on Next 15.5.29, so the file name is not incidental — it is what keeps the CSP nonce
path working.

### CF-4 — `next/image` needs the `IMAGES` binding, and that is a paid dependency

**Context.** On Workers, Next's optimiser has no origin filesystem. The adapter provides
optimisation through Cloudflare Images (the `IMAGES` binding): AVIF/WebP, resizing, and
caching, billed per transformation. Without it, images are served as uploaded.

**Decision.** Bind `IMAGES` (already declared in `apps/web/wrangler.jsonc`) and keep the
responsive AVIF/WebP behaviour the guest UI was built around.

**Rejected.** `images.unoptimized = true`: it would ship the single uploaded WebP at every
size, which regresses the round-2 photography requirements (responsive variants, blur-up
budget) and the Lighthouse gate.

**Consequence.** Two real costs: money (per-transformation) and a documented gap — the
adapter ignores `minimumCacheTTL`, so the one-year cache in `next.config.ts` does not apply
on this platform; the API's own `Cache-Control` is what holds. The cost-free alternative is
to pre-generate variants in the upload pipeline and serve them from the API through a custom
loader; that is a backend change (new endpoint, new variants at write time), so it is
recorded as follow-up work, not smuggled into a deployment pass.

### CF-5 — Secrets live on the Worker, and reach the container as environment variables

**Decision.** `wrangler secret put` on `qrdining-api`; `containerEnvironment()` forwards every
string-valued entry to the container and skips bindings by type, so a new secret needs no
code change.

**Rejected.** Baking a `.env` into the image: the image is public in the registry and gets
scanned by Trivy; a secret in a layer is a secret in a manifest.

**Consequence.** The container's environment is only as protected as the Worker's, and
`wrangler` access is therefore equivalent to database access. That is stated in
[`security.md`](security.md) §"Who can hurt us".

### CF-6 — ClamAV runs inside the API container

**Context.** The API's scanner client speaks clamd's INSTREAM protocol over TCP
(`apps/api/src/uploads/clamav.scanner.ts`), production refuses to boot without
`CLAMAV_HOST`, and an unreachable scanner means uploads are **refused**. Cloudflare
Containers cannot address each other over TCP, and a Worker cannot accept raw TCP.

**Decision.** clamd runs beside the API on `127.0.0.1:3310` in the same image
(`infra/cloudflare/api/Dockerfile` + `entrypoint.sh`), listening on loopback only, with
freshclam keeping signatures current. Both processes run as the image's own unprivileged
`node` user: no root at runtime, no privilege drop to get wrong.

**Rejected.** (a) Publishing clamd or wrapping it in a Worker: the first puts a scanner on the
internet, the second needs a new HTTP client in the API — an application change this pass
forbids. (b) A clamd on a VPS reached over the public internet: unauthenticated TCP, so a
man in the middle can turn an infected file into a "CLEAN" verdict. That is worse than no
scanner, because it looks like one.

**Consequence.** The container needs `standard-2` (2 GiB) and a first-boot signature download
(1–3 minutes, once per instance). The image is a Cloudflare-specific build of the released
image, pinned by digest in both directions. Signature freshness is no longer observed by
`deploy/clamav/signature-age.sh` (there is no host to run it on); it is observed by the smoke
script and by clamd's own `/health` probe. **This is the weakest part of the deployment** and
is listed in §10 with the mitigation.

### CF-7 — One long-lived instance, kept warm by cron

**Decision.** `sleepAfter: '2h'`, `max_instances: 1`, a named instance (`primary`), and a
`*/5 * * * *` cron that calls `/health/live`.

**Rejected.** Letting the container sleep between guests: the documented cold start is 1–3 s
plus clamd's signature check on a fresh instance, which lands on the first guest of the
evening and on every reconnect burst. Also rejected: a second instance behind
`getRandom`, which would break Socket.IO (CF-8).

**Consequence.** The container is billed while it is up, roughly around the clock. The knob
to trade money for latency is the cron expression; removing it lets the instance sleep after
two idle hours.

### CF-8 — Socket.IO is sound here only because there is one instance

**Decision.** Document the constraint instead of pretending it away: one named Durable
Object, one container, `max_instances: 1`.

**Consequence.** Horizontal scale would need a Redis adapter (a new component and a new
failure mode) or a move to Durable Object WebSockets (a rewrite of the realtime layer). Until
then, "scale the API" is not a tool in the incident runbook, and the deployment says so.

### CF-9 — Rate limits at the edge are a second layer, not the fairness rules

**Context.** The app's rate-limit store is in memory per process
(`apps/api/src/rate-limit/rate-limit.store.ts`); the decision to keep it that way — with a
restart clearing the window and the durable bounds living in the database — is
[`decisions.md`](decisions.md) D-38. On Cloudflare a restart is not exceptional: a deploy, an
OOM, a sleep all reset it.

**Decision.** Keep the in-memory store (it is the documented design, and the per-session
`enforceFraudLimits` bound is database-backed), and add Cloudflare's own rate-limiting rules
in front of `/api/auth/*`, `/api/payments/webhook` and `/api/*`. Those are stateful outside
the container and survive every restart the container has.

**Rejected.** A Postgres-backed store now: the interface is synchronous (`hit()` returns a
verdict, not a promise) and every guard call site and spec would change — a refactor with a
security-shaped blast radius, in a pass whose brief is "no new features".

**Consequence.** The two layers are documented as different things: the edge limit is a
flood ceiling and survives restarts; the app's limit is per account/device/table and does
not. Anyone reading `Retry-After` from a response is reading the app's number.

### CF-10 — Hyperdrive is not in the request path

**Context.** Hyperdrive accelerates Worker→Postgres. The only component that talks to
Postgres is the API container, which is not a Worker and connects directly over TLS.

**Decision.** No Hyperdrive binding. If the API is ever ported to a Worker (it will not be
in this pass), Hyperdrive becomes the correct tool at that moment.

**Consequence.** Connection pooling is Prisma's, on a managed endpoint — the same as the
compose path through the `db` service. The managed Postgres must accept connections from
Cloudflare's egress ranges, which is a launch-blocker to confirm with the provider.

### CF-11 — Media stays on the API, not in R2

**Decision.** `/media/:id` continues to serve the scanned, re-encoded file from the API, as
it does on compose.

**Rejected.** R2 + a public bucket: it would give cheaper egress but a second copy of
scanned content to reason about, and the API is already the thing that guarantees "only
re-encoded, scanned bytes are ever served".

**Consequence.** Media bytes travel through the container. At this scale (one restaurant,
a menu of tens of dishes, images tens of KB) that is noise next to the API's own traffic. R2
becomes interesting only if photography grows to hundreds of dishes.

### CF-12 — Deploy is a workflow, and a rollback is a command

**Decision.** `.github/workflows/deploy-cloudflare.yml`: migrations from the runner, the
image pinned by digest, the API Worker deployed before the web Worker, then the smoke script.
Rollback: `wrangler rollback qrdining-web`, or re-run the workflow with the previous
`image_digest`.

**Consequence.** The workflow is gated on `vars.CLOUDFLARE_DEPLOY_ENABLED`, so a fork cannot
deploy with someone else's account and an unconfigured repository does not show a red check.

### CF-13 — The container scheduling policy is deprecated, and migrating costs a guarantee

`wrangler deploy --dry-run` reports it plainly: _"wrangler deploy detected deprecated scheduling
in your configuration"_ for `ApiContainer`. The `Container` class this Worker uses sits on the
`default` scheduling policy, which Cloudflare is retiring.

It cannot be fixed by setting a flag. Per Cloudflare's migration guide, moving to the
`durable_object` policy means a **replacement Container application**: a new Durable Object
class written against the Durable Object Container API (not the `Container` class), port
readiness, proxying and sleep timeouts rebuilt by hand, and the image published to
Cloudflare's managed registry instead of GHCR. Two consequences matter more than the work:

- **`max_instances` is not supported** on the new policy. The "exactly one container" property
  that makes Socket.IO's in-process rooms sound (CF-8) stops being a deployment setting and
  becomes something the Worker has to enforce.
- **The instance size moves into code** (`ctx.container.start({ instance: 'standard-2' })`)
  instead of `instance_type` in configuration — so a sizing change becomes a deploy, which is
  fine, but one more thing that is no longer declarative.

**Decision for this pass: ship on the `default` policy, with the warning tolerated and the
migration written down.** The alternative — a half-migrated container whose Socket.IO
behaviour nobody has tested — is worse than a deprecation notice. The migration is launch
blocker #22 with the property it must preserve named in the same row.

**Evidence.** The warning is reproduced by `wrangler deploy --dry-run` in
`infra/cloudflare/api`; the bindings, variables and container reference all validate under it.

### CF-14 — The API Worker gets a hostname when the web tier is not a Worker

CF-2 says the API Worker has no public hostname: the web Worker reaches it through a service
binding, so a request from the internet cannot arrive at all. That property is worth stating
because it is the reason the container does not need its own network defences.

It holds only while the web tier is a Worker. If the web tier is Vercel
([`vercel-architecture.md`](vercel-architecture.md)), the service binding does not exist and
Vercel needs an address to rewrite `/api/*` to — `https://qrdining-api.<account>.workers.dev`,
or a route on a domain you control.

**Decision.** Deploy the API Worker with `workers_dev: true` (or a route) for that shape only.
The committed `wrangler.jsonc` keeps it `false`, so an ordinary Cloudflare deploy stays
private, and the hybrid deploy renders a copy with the flag flipped — the same mechanism
already used to substitute the release digest.

**What is lost.** The network layer. Anyone can now send a request to that hostname, which
means every defence has to be in the request itself.

**What replaces it.** `EDGE_TRUST_MODE=required`, unchanged: the tier that fronts the browser
signs the client address with `EDGE_ASSERTION_SECRET`, the API verifies the HMAC before any
handler runs, and a request without a valid assertion is `403 UNTRUSTED_EDGE`. This was
already the only thing making the peer's address trustworthy; on the binding path it had a
second gate behind it, and on this path it does not. Two consequences:

- **The secret is now the whole perimeter.** Rotate it like one
  ([`key-rotation.md`](key-rotation.md)), keep it in two environment stores and nowhere else,
  and treat any log line that prints it as an incident.
- **The API host cannot be IP-allowlisted to Vercel.** Vercel's egress addresses are not a
  small, publishable, stable set, so a WAF rule saying "only Vercel" would either break on the
  next deploy or be a lie. The assertion is the gate. Edge rate limits are the flood defence
  where they exist ([`../infra/cloudflare/waf/rules.md`](../infra/cloudflare/waf/rules.md)
  §3a) — and on a `<account>.workers.dev` hostname they do not exist at all, because WAF
  rules belong to a zone. On that hostname the app's own per-address limits are the entire
  ceiling.

**Cost, measured in failure modes.** `403 UNTRUSTED_EDGE` now has a likely cause that did not
exist before — the Vercel project's secret and the Worker's secret disagreeing, or Vercel not
forwarding the header — so the runbook entry in §9 is the first thing to read, not the last.

**Also new: the first request after a sleep now has a timeout in front of it.** Vercel's
external rewrites have a response-duration limit, and a cold container downloads clamd
signatures before it answers. The existing `*/5 * * * *` keep-alive cron (§5, CF-7) is what
keeps that window from being hit by a guest; it is now load-bearing for the hybrid, not just a
warmth optimisation.

---

## 6. What survives a restart

The question an operator actually asks. "Restart" here means: a deploy, an OOM kill, a
container sleep, or Cloudflare moving the instance.

| State                                                        | Where it lives                           | Survives a restart?                                   | Evidence                                                            |
| ------------------------------------------------------------ | ---------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------- |
| Accounts, lockouts (`users.lockedUntil`, `failedLoginCount`) | Postgres                                 | **yes**                                               | `apps/api/test/auth-login.e2e-spec.ts` lockout flow; schema `users` |
| Sessions (refresh tokens)                                    | Postgres, hashed                         | yes                                                   | `packages/shared` token helpers + `refresh_tokens`                  |
| Orders, bills, payments                                      | Postgres                                 | yes                                                   | payment idempotency keys are rows                                   |
| Uploaded media                                               | Postgres metadata + container filesystem | **no, and this is a live gap** — see §10              | —                                                                   |
| Rate-limit windows                                           | process memory                           | no, by design (D-38); edge rules cover the flood case | `rate-limit.store.spec.ts` documents the window                     |
| MFA challenges, CSRF nonces                                  | process memory (`MemoryTtlStore`)        | no — the user re-enters a password                    | documented in `rate-limit.store.ts`                                 |
| Socket.IO rooms/connections                                  | process memory                           | no — clients reconnect and re-join by session         | see CF-8                                                            |
| clamd signature database                                     | container filesystem                     | no — re-downloaded on a fresh instance                | `infra/cloudflare/api/entrypoint.sh`                                |

The upload row is the one that matters. In compose, `uploads` is a named volume; on
Cloudflare a container's writable disk is **ephemeral**, so a scanned photo stored on the
filesystem disappears with the instance while its database row survives. That is a data-loss
bug waiting for a deploy to fire it, and it is why §10 lists media storage as a launch
blocker rather than a nice-to-have.

---

## 7. Environments

|                                 | compose (VPS)           | Cloudflare                                                                     |
| ------------------------------- | ----------------------- | ------------------------------------------------------------------------------ |
| `EDGE_TRUST_MODE`               | `off` (unset)           | `required`                                                                     |
| `EDGE_ASSERTION_SECRET`         | unset                   | set on both Workers                                                            |
| `TRUSTED_PROXY_CIDRS`           | `172.28.0.0/24` (Caddy) | `127.0.0.1/32` — satisfies the boot check; the assertion is what authenticates |
| `TRUSTED_PROXY_HOPS`            | `1`                     | `0`                                                                            |
| `CLAMAV_HOST`                   | `clamav` (service name) | `127.0.0.1`                                                                    |
| `COOKIE_SECURE`, `HSTS_ENABLED` | `true`                  | `true`                                                                         |
| `CORS_ORIGINS`                  | the site origin         | the site origin                                                                |
| `DATABASE_URL`                  | the `db` service        | managed Postgres, TLS required                                                 |

Everything else — money in integer paisa, the gateway, the e-bill, the settings — is
identical, because it is the same image and the same schema.

---

## 8. Cost sketch

Order-of-magnitude only; prices change and the point is which line dominates.

| Line                         | Driver                          | Note                                                               |
| ---------------------------- | ------------------------------- | ------------------------------------------------------------------ |
| Workers requests             | every page and API call         | tiny at this scale; the free tier is generous                      |
| Container uptime             | `standard-2`, kept warm         | **the dominant line**, because CF-7 keeps one instance up          |
| Container disk               | image + ephemeral writes        | small; media is the only thing that grows, and it does not survive |
| Cloudflare Images            | transformations per unique size | the second line, and the one CF-4 flags                            |
| Managed Postgres             | provider, plan                  | comparable to the VPS's own database                               |
| Egress to the gateway / SMTP | negligible                      | outbound from the container                                        |

A cheaper shape exists (let the container sleep, pre-generate image variants, move media to
R2). It is not free either: each of those changes a guarantee in this document.

---

## 9. Rollback and incident

| Situation                                | First move                                                                                                                                                                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A bad web deploy                         | `npx wrangler rollback qrdining-web` (keeps the previous version live)                                                                                                                                                                                |
| A bad API deploy                         | re-run the deploy workflow with the previous `image_digest`                                                                                                                                                                                           |
| The container is OOM-looping             | drop to `standard-1` only if clamd is out of the picture; otherwise raise the instance type and check the image scan                                                                                                                                  |
| Guests see `403 UNTRUSTED_EDGE`          | the two tiers disagree about `EDGE_ASSERTION_SECRET`, or the web tier's secret was cleared. Set it on both, or flip the API to `optional` while you fix it — and flip it back (hybrid: also check Vercel forwards the assertion header at all, CF-14) |
| Uploads are refused                      | clamd is not running: `wrangler tail qrdining-api` and look for `clamav:` lines from the entrypoint                                                                                                                                                   |
| Socket.IO reconnects in a loop           | the instance is sleeping mid-service: check the cron trigger exists (`wrangler triggers`)                                                                                                                                                             |
| Everything is 500 and the cron is silent | `wrangler tail qrdining-api`, then the managed Postgres's connection count                                                                                                                                                                            |

The compose runbook in [`oncall.md`](oncall.md) still applies to everything that is not
Cloudflare-specific, because the failure modes inside the container are the same.

---

## 10. Verified, unverified, and the risks that remain

**Verified by running the toolchain (2026-12-05, this checkout):**

- `npx opennextjs-cloudflare build` in `apps/web` — the adapter builds this app, including
  the nonce-CSP middleware, into `.open-next/worker.js`. The build that was only "assumed
  possible" in earlier drafts now has a log line.
- `wrangler deploy --dry-run` for the web Worker — 107 asset files, **5.55 MB total / 1.10 MB
  gzip** upload, with `API` (service binding), `IMAGES`, `ASSETS` and both vars resolved.
- `wrangler deploy --dry-run` for the API Worker — **55 KiB / 13.7 KiB gzip**, one Durable
  Object binding, one container reference, and the six environment variables that matter
  (`EDGE_TRUST_MODE=required` among them).
- `wrangler whoami` — not authenticated, and `wrangler deploy --temporary` fails with
  `fetch failed`: this sandbox has no route to Cloudflare's API and no credentials. **No live
  deploy has happened**, and none can happen from here.

**Verified in this repository (by a test or a script that runs in CI):**

- The edge assertion contract, the modes, header stripping, and that a verified address
  reaches traffic classification — 28 assertions across four test files
  (`edge-assertion.spec.ts`, `edge-trust.middleware.spec.ts`, web `edge-assertion.test.ts`,
  web `edge-proxy.test.ts`).
- The web/API signature agreement, pinned by a shared HMAC vector in both suites.
- The `/api` interception: path rewriting, header hygiene, WebSocket passthrough, and the
  502 fallback — `apps/web/src/lib/edge-proxy.test.ts`.
- The release path still passes: full API suite, web suite, `tsc`, ESLint, the bundle-size
  gate and the Lighthouse configuration (see the handover report for the exact counts).

**Not verified — no Cloudflare account was available while this was written:**

| #   | Unverified                                                           | Why it matters                                                                         | How to close                                                         |
| --- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 1   | `wrangler deploy` of any of it                                       | nothing here has been deployed                                                         | run the deploy workflow once against staging                         |
| 2   | `@opennextjs/cloudflare build` of this app                           | the adapter's Next 15 support is real but this app's nonce CSP has not been through it | build in CI, then the smoke script                                   |
| 3   | Socket.IO through a service binding + container                      | documented as supported; not exercised                                                 | two browsers, one table, watch the tracker                           |
| 4   | WebSocket idle timeout                                               | Cloudflare closes idle connections                                                     | the app already pings; confirm over 10 minutes                       |
| 5   | clamd inside the image (freshclam egress, first-boot timing, memory) | CF-6 is the weakest decision here                                                      | build the image, run it locally, time a cold start                   |
| 6   | Container cold-start time with signatures                            | 1–3 s platform + signature check                                                       | measure the first request after a `wrangler` restart                 |
| 7   | Managed Postgres reachable from Cloudflare egress                    | the container connects directly                                                        | `psql` from a Worker or check the provider's allowlist               |
| 8   | Cloudflare Images cost at real traffic                               | CF-4's per-transformation billing                                                      | watch the first month's dashboard                                    |
| 9   | The WAF rules from `infra/cloudflare/waf/rules.md`                   | they are a dashboard configuration, not code                                           | apply them, then run the smoke script and a two-week log-mode window |
| 10  | The smoke script itself against a live host                          | it has been syntax-checked, not run                                                    | first deploy runs it                                                 |

**Residual risks, named:**

1. **Uploaded media does not survive a container restart** (§6). Until media moves to R2 or
   is stored in the database, a deploy can orphan photo rows. Launch blocker.
2. **One container is one availability domain.** No second instance is possible while
   Socket.IO holds rooms in memory (CF-8), so a container crash is a short outage, not a
   failover.
3. **`wrangler` access is database access** (CF-5): secrets are readable by anyone who can
   read the Worker's secrets. Two-person rule on the Cloudflare account, same as on the VPS.
4. **ClamAV freshness is observed less well than on the VPS** (CF-6): there is no
   `signature-age.sh` and no `ClamavSignaturesStale` alert unless a Worker-side check is
   added. Until then the smoke script's scan check and clamd's own probe are the signal.
5. **In-memory rate limits reset on every restart** (CF-9). Mitigated at the edge for floods;
   a targeted account-attack would meet a fresh window after a deploy.

---

## 11. Migration, if you are moving from compose

Run both for a week; do not cut over on a Friday.

1. Apply the WAF rules in **log** mode.
2. Deploy the API Worker with `EDGE_TRUST_MODE=optional` and a secret set. Nothing calls it
   yet; the boot validation runs, and the container proves it can reach Postgres, SMTP and the
   gateway.
3. Deploy the web Worker on a `staging.` hostname with `EDGE_TRUST_MODE=optional`. Point the
   smoke script at it. Fix what it finds.
4. Flip the API Worker to `required`, then move the real hostname to the web Worker.
5. Keep the compose stack running, un-routed, for a week: it is the rollback.
6. Decommission compose only after a full service on Cloudflare with no smoke failures, and
   move the media files first (see §10, risk 1).

---

## 12. Where the code is

| Concern             | File                                                                               |
| ------------------- | ---------------------------------------------------------------------------------- |
| Signing (web)       | `apps/web/src/lib/edge-assertion.ts`                                               |
| `/api` interception | `apps/web/src/lib/edge-proxy.ts`, `apps/web/cloudflare-worker.ts`                  |
| Verifying (API)     | `apps/api/src/traffic/edge-assertion.ts`, `edge-trust.middleware.ts`               |
| Address resolution  | `apps/api/src/traffic/client-ip.ts`, `traffic.service.ts`                          |
| Worker + container  | `infra/cloudflare/api/src/`                                                        |
| Container image     | `infra/cloudflare/api/Dockerfile`, `entrypoint.sh`, `clamd.conf`, `freshclam.conf` |
| Edge rules          | `infra/cloudflare/waf/rules.md`                                                    |
| Smoke               | `scripts/cloudflare/smoke.sh`                                                      |
| Deploy              | `.github/workflows/deploy-cloudflare.yml`                                          |
