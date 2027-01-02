# Production Readiness Checklist — AI API Pricing & Cost Intelligence Platform

> Phase 7 deliverable (`API-Driver.md` §15 Phase 7, `docs/MIGRATION_PLAN.md` Phase 7).
> Nothing in this checklist deploys or modifies production infrastructure. Items marked
> **Operator** must be completed by the release owner before (and shortly after) go-live.

**Status legend**

- `[x]` Verified locally in this repository (automated evidence listed).
- `[ ]` **Operator** — must be verified during the release (environment-specific, cannot be
  proven locally; record evidence links in the sign-off table at the bottom).
- `[!]` Known limitation / caveat documented in the Phase 7 report.

**Local validation snapshot (Phase 7)**

- No Docker engine is available in the development environment (`docker: command not found`),
  so image builds and the Compose smoke test **could not be executed locally**. The artifacts
  were validated statically and the runtime contract was validated with native Node runs.
  The first CI/staging build must complete the unchecked container items below.
- The production image build step itself (`next build`) was verified to succeed **without
  database connectivity** using a placeholder `POSTGRES_URL` (exit 0) — matching the
  Dockerfile builder stage.
- Detailed results: `docs/PHASE7_DEPLOYMENT_REPORT.md`.

---

## 1. Architecture & code readiness

- [x] Web app (Next.js 15) hosts UI, `/api/v1/*` public API, `/api/v1/admin/*` admin API
  and `/api/internal/workers/*` internal API.
- [x] Workers are standalone BullMQ consumers (`worker/dist/worker/src/index.js`), never
  connect to PostgreSQL directly, and report results through the internal API with a
  scoped bearer credential.
- [x] Read paths (public pricing pages, catalog, calculator) never depend on Redis or on a
  worker being online; queue outage surfaces as a typed error, not a page crash.
- [x] Collection execution is switchable via `COLLECTION_EXECUTION_MODE` (`queued` in
  production, `inline` as rollback switch).
- [x] Notification delivery is switchable via `NOTIFICATION_DELIVERY_MODE` (`queued` in
  production, `inline` fallback).
- [x] No long-running collection runs inside a Next.js request when `queued` is used.
- [x] Schema migrations 0000–0014 applied and verified (`lib/db/phase1-schema.check.mjs`,
  `worker/phase1-worker-infra.check.mjs`, `worker/phase2-control-plane.check.mjs`).
- [x] Full regression suite green before Phase 7 sign-off (see `phase7-deployment.check.mjs`
  and the report's test matrix).

## 2. Deployment artifacts & image build

- [x] `Dockerfile` (web + control plane) exists: multi-stage, `node:22-bookworm-slim`,
  pinned `pnpm@12.29.0` via corepack, `pnpm install --frozen-lockfile`, `pnpm build`,
  runtime copies `node_modules`, `.next`, migration tooling, runs as non-root `USER node`,
  exposes 3000, has a `HEALTHCHECK`, starts with `next start -p 3000`.
- [x] `worker/Dockerfile` exists: multi-stage, compiles `tsc -p worker/tsconfig.json`,
  runtime copies only `package.json`, `node_modules`, `worker/dist`, non-root `USER node`,
  `STOPSIGNAL SIGTERM`, no ports, no web secrets copied.
- [x] `docker-compose.example.yml` defines `web`, `worker` (with `deploy.replicas` and
  `--scale` instructions; dedicated `env_file: worker/.env`), `redis` (AOF, `noeviction`,
  `requirepass`, healthcheck, named volume, no host port), `migrate` (`tools` profile),
  optional `postgres` (`local-db` profile, loopback port only).
- [x] `.dockerignore` excludes root `.env` and `worker/.env` (keeping `.env.example` and
  `worker/.env.example`), `node_modules`, `.next`, `worker/dist`, `*.log`, `.tmp-*`, test
  check scripts, local fixtures and docs; no credentials can be baked into images via the
  build context.
- [x] Root `.env` and `worker/.env` are separate configuration files: the worker process
  reads only `worker/.env` (or injected env vars), never the web root `.env`;
  `worker/.env.example` documents the worker-only surface with no web secrets.
- [x] Neither Dockerfile contains literal secret values; all secrets arrive at runtime via
  environment / `env_file`.
- [x] Worker service receives only worker-scoped variables (no Stripe / Resend / OAuth /
  DB secrets) — enforced by the compose environment whitelist and separate
  `worker/.env`.
- [ ] **Operator** — build both images in CI/staging:
  `docker build -f Dockerfile -t ai-pricing-web:latest .` and
  `docker build -f worker/Dockerfile -t ai-pricing-worker:latest .`.
- [ ] **Operator** — `docker compose -f docker-compose.example.yml config` succeeds with
  real `.env` + `worker/.env` files present (requires Docker Compose v2.24+ for `env_file`
  `path`/`required`).
- [ ] **Operator** — start the stack and confirm web healthcheck, worker registration and
  one end-to-end queued job through the admin UI.

## 3. Environment configuration & secrets

- [x] Every `process.env.*` variable referenced by web, admin, middleware, worker and
  scripts is documented in `docs/DEPLOYMENT_RUNBOOK.md` §3 (verified by the Phase 7 check).
- [x] `.env.example` (web) and `worker/.env.example` (worker) carry no real secrets;
  `.env.example` documents Compose-only variables (`REDIS_PASSWORD`, `POSTGRES_*`,
  `WEB_PORT`) and does not contain worker-only keys (`WORKER_API_KEY`, `WORKER_ID`,
  `WORKER_CONCURRENCY`, ...), which live in `worker/.env.example`.
- [ ] **Operator** — production root `.env` populated with unique, high-entropy values:
  `AUTH_SECRET` (≥32 bytes), `POSTGRES_URL`, `REDIS_URL` (with password/TLS),
  `BASE_URL` = public HTTPS origin, Stripe live keys + webhook secret, Resend key +
  verified sender, OAuth client secrets if enabled, `UPLOADTHING_TOKEN` if used.
- [ ] **Operator** — production `worker/.env` created from `worker/.env.example` with
  `REDIS_URL`, `INTERNAL_API_URL`, `WORKER_API_KEY` (from
  `node worker/scripts/issue-credential.mjs --name <name> --write-env`) and `WORKER_*`
  tuning; no web secrets; `WORKER_ID` left empty (or unique per replica).
- [ ] **Operator** — `NODE_ENV=production`, `COLLECTION_EXECUTION_MODE=queued`,
  `NOTIFICATION_DELIVERY_MODE=queued`, `COLLECTION_FIXTURE_DIR` empty/unset; worker
  `COLLECTION_FIXTURE_DIR` unset too.
- [ ] **Operator** — `OAUTH_PROXY` empty/unset in production.
- [ ] **Operator** — file permissions restrict `.env` and `worker/.env` (e.g. `chmod 600`,
  owned by deploy user); neither file is committed or baked into images.
- [ ] **Operator** — secret rotation procedure assigned an owner and calendar
  (`AUTH_SECRET` rotation logs everyone out; `WORKER_API_KEY` rotation per runbook §5).

## 4. Database & migration

- [x] Migrations live in `lib/db/migrations/` and are applied with `pnpm db:migrate`
  (`drizzle-kit migrate`); runtime image ships `drizzle.config.ts`, `lib/db`,
  `node_modules` so the same artifact can be run as a one-off job.
- [x] Runbook documents: pre-migration `pg_dump`, migrate command, verification queries,
  rollback/restore path (`docs/DEPLOYMENT_RUNBOOK.md` §4, `docs/BACKUP_RECOVERY.md`).
- [x] `pnpm db:seed` explicitly forbidden in production (default `test@test.com` account).
- [ ] **Operator** — fresh pre-migration backup exists and was verified restorable before
  the deploy window.
- [ ] **Operator** — `drizzle.__drizzle_migrations` matches the expected migration set
  after migrate; row counts for affected tables checked.
- [ ] **Operator** — PostgreSQL reachable only on the private network; SSL required if
  crossing networks; connection budget respected (Next pool `max: 3` per process; workers
  do not open DB connections).
- [ ] **Operator** — initial admin promoted via SQL (`UPDATE users SET platform_role='admin'`),
  default seeded password changed or seed not used.

## 5. Redis & queue

- [x] Runbook documents Redis version requirement (7.x recommended; ≥6.2 required by
  BullMQ features), authentication, TLS (`rediss://`) for managed instances, persistence
  (`appendonly yes`, `appendfsync everysec`, RDB snapshots), `maxmemory-policy noeviction`,
  health checks and managed-service equivalents (`docs/DEPLOYMENT_RUNBOOK.md` §6).
- [x] Compose reference Redis is not published to the host and uses a password-protected
  ping healthcheck.
- [x] Queue data considered rebuildable from PostgreSQL control-plane state; recovery
  runbook covers Redis loss (`docs/BACKUP_RECOVERY.md` §3.2).
- [ ] **Operator** — production Redis requires auth, reachable only from web/worker
  networks, persistence enabled, monitoring for memory/eviction/connections.
- [ ] **Operator** — confirm `maxmemory-policy` is `noeviction` (eviction silently loses
  queued jobs).
- [ ] **Operator** — confirm TLS (`rediss://`) or private network isolation as designed.

## 6. Worker operations

- [x] Worker credentials provisioned via
  `node worker/scripts/issue-credential.mjs` (hash stored in `worker_credentials`,
  raw token only in worker env / secret manager); issued token works against the
  internal API and is revoked/rotated per runbook §5.
- [x] Worker reports `worker_instances` + `worker_heartbeats`, honors `WORKER_ID`
  auto-generation (unique per replica), concurrency, provider rate limit, poll interval.
- [x] Graceful shutdown verified: `SIGTERM` → draining heartbeat → active jobs drain up to
  `WORKER_SHUTDOWN_TIMEOUT` → offline heartbeat → exit 0 (Phase 1/Phase 7 checks).
- [x] Worker logs are single-line JSON with redaction of token/secret/URL-like fields.
- [x] Runbook documents Docker Compose `--scale worker=N` and `deploy.replicas` behavior,
  not pinning `WORKER_ID` across replicas, capacity math
  (`WORKER_CONCURRENCY` × replicas) and provider limits, plus systemd unit templates as
  the non-Docker alternative (`docs/DEPLOYMENT_RUNBOOK.md` §9–§10).
- [ ] **Operator** — at least 2 worker replicas running (or documented single-worker
  acceptance), each `active` with fresh heartbeats on `/admin/monitoring`.
- [ ] **Operator** — test job completes end-to-end from a worker replica; job logs and
  `worker_id` visible in job detail.
- [ ] **Operator** — scale-up / scale-down tested (`--scale worker=3` then back) with no
  lost jobs or duplicate processing.
- [ ] **Operator** — worker containers run with read-only root filesystem if the platform
  supports it; no inbound ports exposed.

## 7. Scheduling, recovery & notifications operations

- [x] No in-process scheduler timer: production requires an external scheduler (cron /
  platform job / sidecar) hitting the documented endpoints
  (`docs/DEPLOYMENT_RUNBOOK.md` §8):
  - `POST /api/v1/admin/schedules/sync` (admin session)
  - `POST /api/v1/admin/monitoring/recovery` (admin session) or
    `POST /api/internal/workers/recovery` (worker bearer)
  - `POST /api/v1/admin/notifications/process` (admin session)
- [x] `COLLECTION_SCHEDULER_ENABLED=1` is required for schedule sync to enqueue work;
  enabled in the compose reference.
- [ ] **Operator** — external cron configured with credentials, verified by observing a
  scheduled job appear after one interval and recovery/notification calls return 2xx.

## 8. Network, TLS & access control

- [x] Middleware guards `/dashboard` and `/admin`; admin APIs require an admin session;
  internal worker APIs require a scoped worker bearer credential (hashed comparison,
  revocation/expiry checks).
- [x] Runbook instructs: terminate TLS at a reverse proxy, never expose
  `/api/internal/workers/*` to the public internet (block at proxy or firewall), keep
  Redis and PostgreSQL on private networks, set `BASE_URL` to the HTTPS origin
  (`docs/DEPLOYMENT_RUNBOOK.md` §11).
- [x] Session cookies are `httpOnly`, `secure`, `sameSite=lax`; invalid cookies are cleared.
- [ ] **Operator** — reverse proxy/TLS configured, HTTP redirects to HTTPS, security
  headers reviewed, request size/timeouts appropriate.
- [ ] **Operator** — `/api/internal/workers/health` reachable from worker/monitoring
  network only; verified blocked (403/404/connection refused) from the public internet.
- [ ] **Operator** — Stripe webhook endpoint registered with the live secret and confirmed
  receiving test events.

## 9. Monitoring & alerting

- [x] Monitoring signals documented with exact endpoints and payload fields
  (`docs/DEPLOYMENT_RUNBOOK.md` §12): `/admin/monitoring` UI, `/api/v1/admin/monitoring/*`,
  `/api/internal/workers/health`, web healthcheck, container logs.
- [x] Baseline alert thresholds documented: web availability, active workers ≥ 1, worker
  heartbeat age, queue availability (`queue.available=false`), queue backlog, failed /
  dead-letter / stalled job counts, average execution time, retries, provider success
  rate, parser/validation failure rates, notification delivery rate, backup freshness.
- [x] No built-in Prometheus endpoint/daemon is claimed; the runbook states alerts must be
  wired from the APIs/logs/healthcheck by the operator.
- [ ] **Operator** — alert delivery path configured and tested (e.g. cron probe → alert
  channel) for at least: web down, zero active workers, queue unavailable, backup failure.
- [ ] **Operator** — log aggregation/rot retention configured for web and worker
  (compose reference uses `json-file` 10 MB × 3; production should ship to central logs).
- [ ] **Operator** — dashboard access reviewed; public status page (optional) not exposing
  admin data.

## 10. Backup & recovery

- [x] `docs/BACKUP_RECOVERY.md` defines backup scope and schedule: daily PostgreSQL
  logical dump + PITR/WAL archiving, Redis AOF/RDB plus snapshot copies, configuration and
  credential inventory, image tags.
- [x] Restore procedures documented and validated by checklists: PostgreSQL restore to a
  new database, row-count/migration verification, connection switch; Redis rebuild and
  queue reconciliation; credential recovery (`AUTH_SECRET`, `WORKER_API_KEY`, Stripe,
  Resend, OAuth); scenario runbooks A–D (DB loss, Redis loss, all workers down, bad
  release rollback).
- [x] Recovery plan defines how queued/active jobs reconcile after Redis loss using
  control-plane state + recovery endpoint.
- [ ] **Operator** — RPO / RTO recorded:
  - RPO target: ______ (default suggestion: ≤ 15 min with PITR; ≤ 24 h with daily dump)
  - RTO target: ______ (default suggestion: ≤ 2 h for web+worker redeploy and DB restore)
- [ ] **Operator** — backup jobs scheduled and first successful backup + restore drill
  performed in staging; result and timestamp recorded.
- [ ] **Operator** — Redis persistence verified (restart a staging Redis and confirm AOF
  replay / queue durability expectations).
- [ ] **Operator** — backup storage access restricted; backups encrypted at rest.

## 11. Release, rollback & troubleshooting

- [x] Runbook defines release order (backup → migrate → deploy web → deploy workers →
  verify), rollback options (redeploy previous image tags; `COLLECTION_EXECUTION_MODE=inline`
  switch; notification mode switch; DB restore from pre-migration dump) and a
  troubleshooting table (`docs/DEPLOYMENT_RUNBOOK.md` §13).
- [x] Migration safety rule: additive-first migrations; pre-migration backup mandatory.
- [ ] **Operator** — previous image tags pinned in the registry for rollback.
- [ ] **Operator** — rollback exercised in staging (web rollback + worker rollback) and
  documented timing.

## 12. Security & non-negotiable constraints (`API-Driver.md` §16)

- [x] Existing auth, subscription and admin functionality preserved; regression suite green.
- [x] Internal worker APIs are authenticated and scoped; no unauthenticated internal route.
- [x] Collection does not run long tasks inside Next.js requests when `queued`; no
  duplicate crawling of a source; worker results are not trusted blindly (validation /
  review gate before publishing prices).
- [x] Unverified prices are not published; historical prices are never overwritten; money
  math stays in integer minor units (existing pricing domain tests).
- [x] Worker concurrency is bounded (`WORKER_CONCURRENCY` 1..32 schema validation,
  `WORKER_PROVIDER_LIMIT` shared limiter); no arbitrary URL fetching (allowlisted provider
  adapters/fetcher).
- [x] No secrets hardcoded in Dockerfiles, compose file, or `.env.example`; images exclude
  `.env*` via `.dockerignore`.
- [x] Failed jobs are never silently discarded (failed / dead_letter states with logs,
  admin retry/cancel, recovery endpoint).
- [x] No new dependencies were added in Phase 7 (no unapproved upgrades).
- [ ] **Operator** — HTTPS/HSTS configured, admin accounts use MFA at the IdP/proxy if
  available, least-privilege DB user for the web runtime (recommended; migrations may use
  a separate owner), database `statement_timeout` / connection limits reviewed.
- [ ] **Operator** — container image scanning and base-image update policy established.

## 13. Known limitations carried into production (`[!]`)

- [!] Docker/Compose was unavailable locally: image builds and a live compose smoke test
  are unverified in this environment. First staging/CI build is a required gate.
- [!] Scheduling, stale-run recovery and notification processing require an external cron
  to call the documented API endpoints; the app ships no scheduler daemon.
- [!] The worker image currently ships the full `node_modules` (including dev
  dependencies) for simplicity and lockfile parity; it does not receive web secrets and
  has no network listener, but image size could be reduced later.
- [!] When built without a standalone Next output config, the runtime image carries
  `node_modules`/`.next` rather than `.next/standalone`; this is intentional to keep
  `next start` behavior identical to local verification.
- [!] `WORKER_DB_POOL_MAX` remains only in the worker config whitelist for backward
  compatibility (not in `worker/.env.example`); `DATABASE_URL` was removed from
  `.env.example` (project uses `POSTGRES_URL`; workers do not open direct PostgreSQL
  connections today).
- [!] Docker Compose `deploy.replicas` vs `--scale`: newer Compose versions treat
  `--scale` as an override of `deploy.replicas`; verify on the target Compose version.
- [!] Admin error pages under PPR may stream HTTP 200 with redirect/not-found markers in
  the body; this is existing Next.js PPR behavior verified in Phase 6 tests, not a security
  regression (sensitive data is not exposed).

## 14. Go-live sequence (operator)

1. Build images in CI; scan; tag version (no `latest` only).
2. Provision PostgreSQL (backup enabled/PITR), Redis (auth + persistence + noeviction),
   secrets in secret manager.
3. Run `migrate` one-off with pre-migration backup; verify migration table & row counts.
4. Deploy web with `COLLECTION_EXECUTION_MODE=queued`, `NOTIFICATION_DELIVERY_MODE=queued`,
   `COLLECTION_SCHEDULER_ENABLED=1`.
5. Issue worker credential; deploy worker replicas with worker-only env; verify active
   workers + heartbeats on `/admin/monitoring`.
6. Configure external cron for schedule sync / recovery / notification processing; run once
   manually and verify.
7. Configure reverse proxy/TLS; block `/api/internal/workers/*` publicly; verify public
   pages and admin login.
8. Configure alerts and confirm one synthetic signal per critical rule.
9. Execute post-deploy verification (below) and record results.

## 15. Post-deploy verification (first 24 h)

- [ ] Public pricing/catalog/models pages return 200 over HTTPS; admin login works.
- [ ] `/api/v1/admin/monitoring/overview` reports `queue.available=true` and healthy rates.
- [ ] At least one scheduled collection enqueued, processed by a worker, result reviewed
  and published through the review queue.
- [ ] Notification delivery processed and email received (or skipped per preferences).
- [ ] Failed/dead-letter counts stable; no unexplained stalled jobs.
- [ ] First post-deploy backup succeeded; restore spot-check scheduled.

## 16. Sign-off & evidence record

| Area | Owner | Evidence link / command output | Date | Result |
|---|---|---|---|---|
| Images built in CI/staging | | | | |
| Compose config + smoke | | | | |
| Migrations applied | | | | |
| Worker replicas + credential rotation | | | | |
| External cron live | | | | |
| TLS + internal API isolation | | | | |
| Alerts live | | | | |
| Backup + restore drill | | | | |
| Rollback rehearsal | | | | |
| Security review | | | | |

**Release approval**

- Release owner: ______________________  Date: ____________
- Platform/admin owner: ________________  Date: ____________
- Note: Phase 7 artifacts are complete and locally validated where possible; actual
  deployment requires explicit user approval per `docs/PRODUCTION_READINESS_CHECKLIST.md`
  and `docs/PHASE7_DEPLOYMENT_REPORT.md`.
