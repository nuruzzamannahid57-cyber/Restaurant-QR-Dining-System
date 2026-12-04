# ─────────────────────────────────────────────────────────────────────────────
# Restaurant QR Dining System — API image
#
# Three stages, one artefact: the runtime holds compiled JS, the generated
# Prisma client and the migrations — no source, no dev dependencies, no secrets.
# The process runs as the unprivileged `node` user (uid 1000) and is expected to
# be started with a read-only root filesystem (see docs/deployment.md).
# ─────────────────────────────────────────────────────────────────────────────

FROM node:26.14.0-bookworm-slim AS base
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NODE_ENV=development \
    PRISMA_SKIP_POSTINSTALL_GENERATE=true

# ── dependencies ─────────────────────────────────────────────────────────────
# `--ignore-scripts` everywhere: no package's install hook runs in our build.
# The Prisma client is generated explicitly in the build stage instead.
FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --ignore-scripts

# ── build ────────────────────────────────────────────────────────────────────
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build -w @qrdining/shared \
 && npx prisma generate --schema apps/api/prisma/schema.prisma \
 && npm run build -w @qrdining/api

# Keep only what the runtime needs (the generated client is inside node_modules).
RUN npm prune --omit=dev --ignore-scripts

# ── runtime ──────────────────────────────────────────────────────────────────
FROM node:26.14.0-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    NPM_CONFIG_UPDATE_NOTIFIER=false

# openssl is required by the Prisma engine; ca-certificates for outbound TLS
# (breach check, mail, payment gateways).
#
# The base tag freezes whatever Debian had when it was published, so the image is
# also brought up to the current security updates here. Without the upgrade the
# container scan keeps reporting CVEs (libpcre2, libpam, apt) that Debian fixed
# weeks ago — findings a rebuild on our side can clear, unlike the base image's own
# state. This makes the image move with the Debian point release rather than the
# Node tag; the SBOM and the scan are regenerated on every build, so that drift is
# visible in CI rather than hidden.
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/api/dist ./dist
COPY --from=build --chown=node:node /app/apps/api/prisma ./prisma
COPY --from=build --chown=node:node /app/apps/api/package.json ./package.json

USER node
EXPOSE 3000

# The container is healthy only when the readiness probe passes — it checks the
# database, so a broken pool is visible in `docker ps` instead of in a 500.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["node", "dist/main.js"]
