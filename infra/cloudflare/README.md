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

# 5. Prove it.
sh scripts/cloudflare/smoke.sh https://menu.example.com https://qrdining-api.<account>.workers.dev
```

The last argument is optional, and it is the only way to prove the negative that matters
most: that the API is not reachable from the internet. Without it the smoke script reports
that check as _skipped_ rather than passed.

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
