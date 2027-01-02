# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
# Web image: Next.js app + control-plane API (/api/v1/*, /api/internal/workers/*)
#
# Build (from repository root):
#   docker build -f Dockerfile -t ai-pricing-web:latest .
# Run:
#   docker run --env-file .env -p 3000:3000 ai-pricing-web:latest
#
# Never bake secrets into the image. Inject all configuration at runtime.
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable \
    && corepack prepare pnpm@12.29.0 --activate \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build-time placeholder only: lib/db/drizzle.ts validates POSTGRES_URL when the
# module is loaded. No database connection is needed during `next build`;
# the runtime stage receives the real POSTGRES_URL from the deployment env.
ENV POSTGRES_URL=postgresql://build:build@127.0.0.1:5432/build
RUN pnpm build

FROM base AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/.next ./.next
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=builder --chown=node:node /app/.npmrc ./.npmrc
COPY --from=builder --chown=node:node /app/next.config.ts ./next.config.ts
COPY --from=builder --chown=node:node /app/tsconfig.json ./tsconfig.json
# Migration and credential tooling (run as one-off commands, not on boot):
#   pnpm db:migrate
#   node worker/scripts/issue-credential.mjs --name prod-worker
COPY --from=builder --chown=node:node /app/drizzle.config.ts ./drizzle.config.ts
COPY --from=builder --chown=node:node /app/lib/db ./lib/db
COPY --from=builder --chown=node:node /app/worker/scripts ./worker/scripts
RUN mkdir -p /app/.next/cache && chown -R node:node /app/.next
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then((r) => process.exit(r.status < 500 ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "node_modules/next/dist/bin/next", "start", "-p", "3000"]
