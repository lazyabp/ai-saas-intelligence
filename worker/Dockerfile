# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
# Worker image: standalone BullMQ consumer.
# No public ports; receives only worker-scoped environment variables
# (REDIS_URL, INTERNAL_API_URL, WORKER_API_KEY, WORKER_* tuning). Never pass
# Stripe/Resend/OAuth/DB secrets to this container.
#
# Configuration: in production inject env vars (compose `env_file: worker/.env`,
# see worker/.env.example) or systemd EnvironmentFile. No `.env` file is copied
# into the image (.dockerignore excludes root `.env` and `worker/.env`).
#
# Build context MUST be the repository root:
#   docker build -f worker/Dockerfile -t ai-pricing-worker:latest .
# Run:
#   docker run --env-file worker/.env ai-pricing-worker:latest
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
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.json ./
COPY worker ./worker
COPY lib ./lib
RUN node node_modules/typescript/bin/tsc -p worker/tsconfig.json

FROM base AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/worker/dist ./worker/dist
USER node
STOPSIGNAL SIGTERM
# Graceful shutdown drains active jobs up to WORKER_SHUTDOWN_TIMEOUT.
CMD ["node", "worker/dist/worker/src/index.js"]
