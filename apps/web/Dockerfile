# ─────────────────────────────────────────────────────────────────────────────
# Restaurant QR Dining System — web image (Next.js 15, standalone output)
#
# Build from the repository root so the npm workspace graph resolves:
#   docker build -f apps/web/Dockerfile -t qrdining-web .
#
# No secret reaches the image: `API_ORIGIN` is a build-time value pointing at the
# API container's name on the internal network, and everything else the browser
# needs is public. The runtime filesystem is read-only (see docker-compose.prod.yml).
# ─────────────────────────────────────────────────────────────────────────────

FROM node:22.22.3-bookworm-slim AS deps
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --ignore-scripts

FROM deps AS build
WORKDIR /app
# `vite` is a devDependency of the web workspace and vitest is hoisted to the root;
# neither is needed here, so only the manifests and sources are copied.
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
ARG API_ORIGIN=http://api:4000
ENV API_ORIGIN=${API_ORIGIN} \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production
RUN npm run build -w @qrdining/shared \
 && npm run build -w @qrdining/web

FROM node:22.22.3-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# The standalone server bundles the traced node_modules subtree; static assets and
# the public directory are served from beside it.
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/web/server.js"]
