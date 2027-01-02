# Phase 7 — Production Deployment Report

> Scope: `API-Driver.md` §15 Phase 7 and `docs/MIGRATION_PLAN.md` Phase 7.
> Goal: production-ready deployment artifacts and runbooks. **Nothing was deployed and no
> production infrastructure was modified.**
>
> Status: artifacts complete and locally validated where possible; **waiting for explicit
> user approval** before the next action.

---

## 1. Files created

| File | Purpose |
|---|---|
| `Dockerfile` | Multi-stage web + control-plane image (`node:22-bookworm-slim`, corepack `pnpm@12.29.0`, `pnpm install --frozen-lockfile`, `pnpm build`, runtime copies `node_modules` + `.next` + migration/credential tooling, non-root `USER node`, `EXPOSE 3000`, `HEALTHCHECK`, `next start -p 3000`). No secrets; `.env` never copied. |
| `worker/Dockerfile` | Multi-stage standalone worker image (build context = repo root): `tsc -p worker/tsconfig.json`, runtime copies `package.json`, `node_modules`, `worker/dist`, `USER node`, `STOPSIGNAL SIGTERM`, no ports, no web secrets. |
| `docker-compose.example.yml` | Reference topology: `web` (`.env` via `env_file`, production modes `queued`, scheduler enabled, fixture dir empty, healthcheck, log rotation), `worker` (worker-only env whitelist, no `env_file`/ports, `deploy.replicas: 2`, waits for healthy `web`+`redis`), `redis` (`redis:7-alpine`, AOF everysec + RDB, `noeviction`, `requirepass`, healthcheck, named volume, not published), `migrate` (`tools` profile, `pnpm db:migrate`), optional `postgres` (`local-db` profile, loopback port only). Fail-fast `${VAR:?}` interpolation for required secrets. |
| `worker/.env.example` | Dedicated worker-only configuration template (`REDIS_URL`, `INTERNAL_API_URL`, `WORKER_API_KEY`, `WORKER_ID`, `WORKER_*` tuning, optional test fixture dir); no web secrets. Copied to `worker/.env` locally/compose. |
| `.dockerignore` | Excludes root `.env`, `worker/.env`, `.env.*`, `worker/.env.*` (keeps `.env.example`, `worker/.env.example`), `node_modules`, `.next`, `worker/dist`, `fixtures`, `*.log`, `.tmp-*`, `**/*.check.mjs`, docs/IDE/local artifacts. |
| `docs/DEPLOYMENT_RUNBOOK.md` | 14-section runbook: topology, image build, full env reference, DB migrations, worker credential issuance/rotation, Redis deployment, Compose usage, scheduling/recovery/notification cron endpoints, worker scaling & capacity, systemd alternative, reverse proxy/TLS/network exposure, monitoring & alert thresholds, release/rollback/troubleshooting, related docs. |
| `docs/BACKUP_RECOVERY.md` | Backup scope/schedule, PostgreSQL dump/restore/PITR, Redis persistence & recovery + job reconciliation, credential recovery, scenario runbooks A–D, drill checklist. |
| `docs/PRODUCTION_READINESS_CHECKLIST.md` | 16-section go-live checklist mapping every `API-Driver.md` §15/§16 requirement to evidence, with operator items, known limitations, post-deploy verification and sign-off table. |
| `worker/phase7-deployment.check.mjs` | 240-check Phase 7 verification script (static artifact/doc/env-documentation validation + clean runtime-directory worker simulation, including `worker/.env` loading, against a production server). |
| `docs/PHASE7_DEPLOYMENT_REPORT.md` | This report. |

## 2. Files modified

| File | Change |
|---|---|
| `README.md` | Added "Docker / Worker deployment" section listing `Dockerfile`, `worker/Dockerfile`, `docker-compose.example.yml`, `.dockerignore`, the separate `.env` vs `worker/.env` configuration, and linking the runbook, backup doc and readiness checklist; added worker scripts to the scripts table. |
| `.env.example` | Removed worker-only variables (`WORKER_API_KEY`, `WORKER_ID`, `WORKER_CONCURRENCY`, `WORKER_PROVIDER_LIMIT`, `WORKER_POLL_INTERVAL`, `WORKER_SHUTDOWN_TIMEOUT`, `WORKER_JOB_TIMEOUT_MS`, `WORKER_DB_POOL_MAX`, `INTERNAL_API_URL`, `DATABASE_URL`) and points to `worker/.env.example`; keeps web-only settings (`REDIS_URL`, `WORKER_OFFLINE_THRESHOLD_MS`, `WORKER_RESULT_CLOCK_SKEW_MS`, collection/notification switches) and appends commented Compose-only variables. Existing defaults unchanged. |
| `.dockerignore` | Added explicit `worker/.env` / `worker/.env.*` exclusions and `!worker/.env.example` exception; removed `next-env.d.ts` from exclusions after verifying the build contract. |
| `.gitignore` | Explicitly lists `worker/.env` (already matched by `.env`, now documented). |
| `worker/src/config.ts` | `loadWorkerEnvFile()` now loads only the dedicated `worker/.env` (cwd `worker/.env`, compiled `worker/.env`, source fallback) and never reads the website root `.env`; whitelist and env-var precedence unchanged. |
| `worker/scripts/issue-credential.mjs` | `--write-env` now writes `WORKER_API_KEY` to `worker/.env` (creates the file if needed) instead of the website root `.env`; still reads `POSTGRES_URL` from root `.env` for credential provisioning. |
| `worker/phase1-worker-infra.check.mjs`, `phase2-control-plane.check.mjs`, `phase3-collection.check.mjs`, `phase4-monitoring.check.mjs`, `phase6-admin-ui.check.mjs`, `phase7-deployment.check.mjs` | Environment readers prefer `worker/.env` for `WORKER_API_KEY` (fallback to legacy root `.env`); phase7 checks/compose/docs assertions updated for the split configuration. |

Web application/runtime source code was not modified in Phase 7; the only runtime source change is the worker configuration loader (`worker/src/config.ts`) and the credential CLI output path.

## 3. Architecture decisions

1. **No `output: 'standalone'`** — runtime image carries `node_modules` + `.next` and runs `node node_modules/next/dist/bin/next start -p 3000`. Rationale: preserves the exact locally verified production start behavior and keeps `next.config.ts` untouched; `.next/standalone` is not generated.
2. **Builder uses a non-connecting placeholder `POSTGRES_URL`** — verified locally: `next build` exits 0 with `POSTGRES_URL=postgresql://build:build@127.0.0.1:1/build` (unreachable), so image builds need no database access.
3. **Runtime image also ships migration + credential tooling** — `drizzle.config.ts`, `lib/db` (including migrations), `worker/scripts` allow the same image to run one-off `pnpm db:migrate` and `issue-credential.mjs` jobs; migrations never run automatically on boot.
4. **Worker image build context is the repository root** — it compiles shared `lib/` code into `worker/dist`, so the Dockerfile must be built with `docker build -f worker/Dockerfile .`; runtime needs only `package.json`, `node_modules`, `worker/dist`.
5. **Worker isolation in Compose** — worker has no `env_file`, no ports, no fixed `WORKER_ID` (unique per replica), and only worker-scoped variables; DB/Stripe/Resend/OAuth secrets stay with `web`.
6. **Fail-fast secret interpolation** — required Compose variables use `${VAR:?message}` so missing secrets fail before starting.
7. **Redis reference deployment** — `redis:7-alpine` with AOF (`everysec`) + RDB, `maxmemory-policy noeviction` (eviction would silently drop queued jobs), password auth, healthcheck, named volume, no host port; managed Redis/TLS (`rediss://`) is the documented production alternative. Local dev Redis is 6.0.16 (BullMQ recommends ≥6.2; Phase 1+5 scripts already run with the existing warning).
8. **Scheduling/recovery/notifications stay externally driven** — the app has no in-process scheduler; the runbook specifies external cron calling `POST /api/v1/admin/schedules/sync`, `POST /api/v1/admin/monitoring/recovery` (or worker-bearer `/api/internal/workers/recovery`) and `POST /api/v1/admin/notifications/process`.
9. **Phase 7 check uses native runtime simulation** — since no usable Docker engine/registry egress exists locally, the check copies `worker/dist` + `package.json` to a temp directory with no `.env` and worker-only env (with `NODE_PATH` pointing at installed modules), verifies registration/heartbeat/API/JSON logs/graceful shutdown, and cleans up all rows/processes. A second runtime scenario writes a decoy root `.env` (`WORKER_CONCURRENCY=7`, unreachable `INTERNAL_API_URL`) and a real `worker/.env` (`WORKER_CONCURRENCY=3`, valid API URL) and asserts the worker registers with concurrency 3, proving only `worker/.env` is loaded.
10. **Dedicated worker configuration file** — root `.env` is website/control-plane only; `worker/.env` (from `worker/.env.example`) holds worker-only settings. Worker process reads only `worker/.env` or injected env vars, Compose worker uses `env_file: worker/.env` with only container-network overrides (`REDIS_URL`, `INTERNAL_API_URL`), and `issue-credential.mjs --write-env` writes to `worker/.env`.

## 4. Database changes

None. Latest migration remains `0014_notifications.sql`; all migrations 0000–0014 were already applied. `pnpm db:migrate` (`drizzle-kit migrate`) was run against the local database and exited 0 with no pending migrations.

## 5. Dependency changes

None. No package was added, removed or upgraded.

## 6. Tests executed and results

| Check | Result |
|---|---|
| `worker/phase7-deployment.check.mjs` | **240 passed, 0 failed** (exit 0) — static Docker/compose/docs/env-coverage + runtime worker contract (H1–H27, including dedicated `worker/.env` loading) |
| Compose config validation (`docker.cmd compose --env-file .tmp-compose.env -f docker-compose.example.yml config -q`, Podman shim + Docker Compose v5.8.1, dummy values, local `.env` + `worker/.env` present) | **exit 0** |
| `docker compose config` YAML structure parsed with PyYAML 6.0.4 | Valid: services web/worker/redis/migrate/postgres, volumes redis_data/postgres_data |
| `next build` with unreachable DB (`POSTGRES_URL=postgresql://build:build@127.0.0.1:1/build`) | **exit 0** — builder needs no DB |
| `next build` (normal production build) | **exit 0** |
| `tsc --noEmit` (root) / `tsc -p worker/tsconfig.json --noEmit` | **exit 0** both (re-run after worker config split) |
| `node node_modules/drizzle-kit/bin.cjs migrate` (local DB) | **exit 0** — no pending migrations |
| Regression re-run after dedicated `worker/.env` split | phase1 25/0, phase2 83/0, phase3 50/0, phase4 48/0, phase5 61/0, phase6 86/0, phase7 240/0 (all exit 0) |
| `lib/intelligence/i18n.check.mjs` | 28 passed, 0 failed |
| `lib/db/phase1-schema.check.mjs` | 22 passed, 0 failed |
| `lib/billing/phase6-entitlements.check.mjs` | 38 passed, 0 failed |
| `lib/collection/phase3-adapters.check.mjs` | 82 passed, 0 failed |
| `lib/collection/phase5-parsers.check.mjs` | 73 passed, 0 failed |
| `lib/collection/phase5-integration.check.mjs` | 54 passed, 0 failed |
| `worker/phase1-worker-infra.check.mjs` | 25 passed, 0 failed |
| `worker/phase2-control-plane.check.mjs` | 83 passed, 0 failed, 0 skipped |
| `worker/phase3-collection.check.mjs` | 50 passed, 0 failed |
| `worker/phase4-monitoring.check.mjs` | 48 passed, 0 failed |
| `worker/phase5-notifications.check.mjs` | 61 passed, 0 failed |
| `worker/phase6-admin-ui.check.mjs` | 86 passed, 0 failed |
| Additional legacy scripts (not part of the maintained baseline) | `lib/intelligence/translation.check.mjs` 30/0, `lib/intelligence/ui-workbench.check.mjs` 43/0, `lib/intelligence/i18n-drill.check.mjs` 10/0, `lib/pricing/phase3-calculator.check.mjs` 31/0, `lib/auth/s1-public-user.check.mjs` 9/0 |
| Legacy scripts failing on pre-existing data assumptions | `lib/pricing/phase3-db-api.check.mjs` 36/2, `lib/intelligence/phase2-api.check.mjs` 41/1, `lib/intelligence/phase4-pages.check.mjs` 27/5 — failures are cleanup assertions expecting empty provider tables / `remaining=50` (DB baseline has 50 seeded providers/models) plus responsive checks; no test data was left behind. Not regressions from Phase 7 changes (pre-existing legacy scripts vs seeded DB). |

**Runtime worker contract evidence (from Phase 7 check, clean temp runtime dir, no `.env`, no DB/web secrets in env):**

- Worker connected to Redis, registered in `worker_instances` as `active` with concurrency 1.
- Worker sent active heartbeats; `GET /api/internal/workers/health` with worker bearer returned 200 and listed the worker as active; unauthenticated request rejected (401/403).
- All stdout log lines parsed as single-line JSON with `ts`/`level`/`workerId`/`msg`; startup log reports Redis only, no DB URL; logs never contain the raw API key, DB URL, or Redis password.
- Shutdown via the same shutdown handler used by SIGTERM/SIGINT: exit code 0, logs `worker shutting down` + `worker stopped`, DB row marked `offline` with `stopped_at`, final offline heartbeat persisted.
- Idle worker left no new BullMQ job keys.
- Dedicated config file scenario: with a decoy root `.env` (`WORKER_CONCURRENCY=7`, unreachable `INTERNAL_API_URL`) and a real `worker/.env` (`WORKER_CONCURRENCY=3`, valid API URL), the worker registered with concurrency 3 and shut down cleanly (exit 0), proving `worker/.env` is loaded and the website root `.env` is ignored.

**Cleanup / baseline after tests:** no listeners on ports 3000/3101/3102/3104/3105/3106/3107; `collection_jobs=0`, `collection_job_logs=0`, `worker_instances=0`, `worker_heartbeats=0`, `price_monitors=0`, `price_alert_events=0`, `notification_deliveries=0`; `users=4`, `ai_suppliers=50`, `ai_models=50`; Redis only the 5 baseline `bull:ai-collection-jobs:*` keys (`marker,id,pc,events,meta`); temp runtime dir removed.

## 7. Tests not executed and why

1. **Docker image builds (`Dockerfile`, `worker/Dockerfile`)** — not completed locally:
   - Bash/PowerShell `docker` is not a real Docker engine: `which docker` in bash → `no docker in (...)`;
     in PowerShell `docker` resolves to `C:\Users\binge\AppData\Local\Programs\Podman\docker.cmd`
     (Podman 5.8.3 client / Podman Engine 5.7.1 WSL machine).
   - `podman build -f worker/Dockerfile -t ai-pricing-worker:phase7-local .` failed at pull:
     ```
     [1/4] STEP 1/4: FROM node:22-bookworm-slim AS base
     Error: creating build container: unable to copy from source docker://node:22-bookworm-slim: initializing source docker://node:22-bookworm-slim: pinging container registry registry-1.docker.io: Get "https://registry-1.docker.io/v2/": dial tcp 69.171.242.11:443: i/o timeout
     ```
     exit code 125 (registry egress from the Podman VM is blocked; no local `node:22-bookworm-slim` image exists, and modifying Podman VM/global proxy settings is out of bounds per `AGENTS.md` rule 2). No Dockerfile code change was made.
2. **Compose `up` smoke test / live container networking (`web`, `redis`, worker replicas in containers)** — depends on successful image builds; not executed. Compose file was validated with `docker compose ... config -q` (exit 0) and full runtime behavior was validated natively.
3. **Real production deployment** (HTTPS/reverse proxy, managed PostgreSQL/Redis, external cron wiring, alert channel, backup/restore drill, live Stripe/Resend) — explicitly out of scope without user approval; all items are tracked as operator checkboxes in `docs/PRODUCTION_READINESS_CHECKLIST.md`.
4. **`lib/email/email.check.mjs`** — not run (sends real email via Resend).

## 8. Known limitations

- Web and worker image builds are unverified locally (registry/engine unavailable); first CI/staging build is a required gate (checklist §2).
- Worker image currently ships the full `node_modules` (including dev dependencies) for lockfile/parity simplicity; it has no listener and receives no web secrets, but image size is larger than strictly needed.
- Web image runs `next start` with full `node_modules`/`.next` (no standalone tracing) by design; `next-env.d.ts` is not copied to the runtime image (not needed by `next start`; generated during build).
- Scheduling, stale-run recovery and notification processing require an external cron calling the documented endpoints; the app ships no scheduler daemon.
- `WORKER_DB_POOL_MAX` remains only in the worker config whitelist for backward compatibility (not in `worker/.env.example`); `DATABASE_URL` was removed from `.env.example` (project uses `POSTGRES_URL`; workers do not open direct PostgreSQL connections today).
- Compose uses `env_file` long syntax (`path`/`required`), requiring Docker Compose v2.24+; older versions need the simplified `- .env` form.
- Compose reference Redis is a single instance (no high availability); production should use managed Redis or a replicated setup with backups.
- Local Redis is 6.0.16; the docs recommend Redis 7.x (BullMQ recommends ≥6.2).
- `--scale worker=N` overriding `deploy.replicas` behavior should be confirmed on the target Compose version.
- No built-in Prometheus metrics endpoint or alert daemon; alerting must be wired from the documented APIs/healthchecks/logs.
- Legacy check scripts `phase3-db-api`, `phase2-api`, `phase4-pages` still assert an empty provider table and fail against the seeded 50-provider baseline; untouched by Phase 7.

## 9. Residual risks

- First real image build may surface container-only issues (e.g., pnpm/corepack download in build stage, native postinstall allowances, build network); mitigation: run the CI/staging build checklist item before cutover.
- `pnpm db:migrate` inside the runtime image relies on `node_modules/.bin/drizzle-kit` and `drizzle.config.ts` being present as copied; local `drizzle-kit migrate` succeeded, container execution to be confirmed in the first CI/staging run.
- Running Redis without persistence/HA or with an eviction policy would lose queued jobs; mitigated by documented settings and readiness checklist.
- Credential rotation and `AUTH_SECRET` rotation invalidate sessions/workers; procedure documented, needs an owner in production.
- Single web/worker failure domains in the reference compose are acceptable for single-host deployment but production should run ≥2 worker replicas and use a managed database with backups.

## 10. Next steps

- **STOP — waiting for explicit user approval.** No deployment or infrastructure change has been made.
- After approval, execute `docs/PRODUCTION_READINESS_CHECKLIST.md` in order: CI/staging image builds and compose smoke test, pre-migration backup, `migrate`, deploy web (queued modes), issue worker credential and deploy workers, configure external cron, TLS/reverse proxy and internal API blocking, alerts, backup/restore drill, then go-live verification and sign-off.
- Optional follow-ups (separate approval): slim worker runtime image, add CI workflow for image build/compose validation, add metrics export, reconcile legacy env-dependent check scripts with the seeded baseline.
