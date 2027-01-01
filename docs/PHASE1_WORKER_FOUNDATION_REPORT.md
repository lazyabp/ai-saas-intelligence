# Phase 1 — Queue and Worker Foundation Report

Phase 1 implements the queue and distributed worker foundation for `API-Driver.md` §2–§5, §11, §14–§17. Scope was limited to infrastructure: no provider collection adapters/processors were migrated yet (Phase 3), and no admin job management API (Phase 2) or admin UI (Phase 6) was added.

## 1. Files created

- `lib/db/worker-schema.ts` — Drizzle schema for `collection_jobs`, `collection_job_logs`, `worker_instances`, `worker_heartbeats`, `worker_credentials` (additive tables approved for migration 0013).
- `lib/db/migrations/0013_worker_architecture.sql` + `lib/db/migrations/meta/0013_snapshot.json` — generated additive migration (5 tables, indexes, checks, FKs).
- `lib/jobs/contracts.ts` — shared worker-safe contracts: queue name, 10 production job types + infrastructure-only `test_job`, job statuses/worker statuses/scopes, Zod payload schemas per job type, register/heartbeat/result/failure schemas, priority/timeout/backoff defaults, exponential backoff with jitter helper, idempotency key helper.
- `lib/jobs/queue.ts` — lazy fail-fast BullMQ producer queue (`ai-collection-jobs`), payload validation before enqueue, deterministic job IDs from idempotency keys, `getQueueHealth()` returning `QUEUE_UNAVAILABLE` instead of crashing.
- `lib/jobs/worker-auth.ts` — worker service credential authentication (`Authorization: Bearer`, SHA-256 hash lookup in `worker_credentials`, revoked/expired checks, scope enforcement, `last_used_at` update), limited-size JSON body parser.
- `lib/jobs/worker-registry.ts` — worker register upsert, heartbeat persistence + history, effective offline status by heartbeat age, sanitized health overview.
- `app/api/internal/workers/register/route.ts` — `POST` worker registration (scope `worker:register`, 16 KB body limit).
- `app/api/internal/workers/heartbeat/route.ts` — `POST` worker heartbeat (scope `worker:heartbeat`, 16 KB body limit).
- `app/api/internal/workers/health/route.ts` — `GET` basic health overview (scope `worker:health`): workers/effective status/heartbeat age + queue counts.
- `worker/tsconfig.json` — worker build config using existing `typescript` (CommonJS output to `worker/dist`, rootDir repo root so shared `lib/jobs/contracts.ts` is included).
- `worker/src/config.ts` — Zod env validation; loads only allowlisted worker/queue keys from repo `.env` (does not inject web-only secrets); defaults and bounds for concurrency/provider limit/poll/shutdown/job timeout.
- `worker/src/logger.ts` — structured JSON logging with sensitive-key redaction and error serialization.
- `worker/src/api-client.ts` — control-plane HTTP client with timeout, worker credential header, explicit errors.
- `worker/src/heartbeat.ts` — heartbeat loop with registration retry, active-job/status reporting, final heartbeat sender.
- `worker/src/processors/test-job.ts` + `worker/src/processors/index.ts` — job dispatch with Zod validation, `test_job` processor, timeout wrapper, permanent errors mapped to `UnrecoverableError`; production job types return explicit `JOB_TYPE_NOT_IMPLEMENTED` until Phase 3.
- `worker/src/queue.ts` — BullMQ `Worker` with configurable concurrency, lock/stalled settings, custom `exponential-jitter` backoff strategy, structured job lifecycle logs.
- `worker/src/index.ts` — standalone worker entry point: Redis connect, registration, heartbeat loop, queue consumption, graceful shutdown (SIGTERM/SIGINT + IPC shutdown for Windows test harness), active job tracking, final offline heartbeat, exit handling.
- `worker/scripts/issue-credential.mjs` — worker credential provisioning/list/revoke helper (`--write-env` writes `WORKER_API_KEY` into local `.env` only; raw secret is not printed when written to env).
- `worker/phase1-worker-infra.check.mjs` — Phase 1 integration checks (25 assertions, self-cleaning).
- `docs/PHASE1_WORKER_FOUNDATION_REPORT.md` — this report.

## 2. Files modified

- `package.json` — dependencies `bullmq@^6.9.11`, `ioredis@^6.2.0` (installed `6.9.11` / `6.2.0` after explicit approval); scripts `worker:build`, `worker:start`, `worker:credential`.
- `pnpm-lock.yaml` — lockfile update for the two approved dependencies.
- `drizzle.config.ts` — added `./lib/db/worker-schema.ts` to schema list so migration generation includes worker tables.
- `lib/db/migrations/meta/_journal.json` — updated by `drizzle-kit generate` for migration 0013.
- `.env.example` — placeholder documentation for `REDIS_URL`, `WORKER_API_KEY`, `INTERNAL_API_URL`, `WORKER_*` tuning, `DATABASE_URL` alias note, `COLLECTION_FIXTURE_DIR`, `COLLECTION_EXECUTION_MODE` (no real secrets).
- `.gitignore` — ignore generated `worker/dist/`.
- Local untracked `.env` (not committed) — added `REDIS_URL` (approved Redis 192.168.0.103:6379 with password), `INTERNAL_API_URL=http://localhost:3000`, `WORKER_OFFLINE_THRESHOLD_MS=15000`, and `WORKER_API_KEY` written by credential script.

## 3. Architectural decisions

- Control plane remains inside the existing Next.js app; Phase 1 only adds authenticated internal worker registration/heartbeat/health endpoints under `/api/internal/workers/*` (avoids the existing `/api/v1/[...path]` customer catch-all route).
- Queue is Redis + BullMQ on queue name `ai-collection-jobs`; job name = job type, job data = Zod-validated payload containing identifiers/small parameters only.
- Worker runtime uses the existing `typescript` compiler to emit CommonJS under `worker/dist` and plain `node` to run (`pnpm worker:build && pnpm worker:start`); no `tsx` dependency added.
- Worker configuration is parsed/validated with Zod; required keys: `REDIS_URL`, `WORKER_API_KEY`; defaults: `WORKER_CONCURRENCY=2`, `WORKER_PROVIDER_LIMIT=1`, `WORKER_POLL_INTERVAL=5000`, `WORKER_SHUTDOWN_TIMEOUT=30000`, `WORKER_JOB_TIMEOUT_MS=60000`; optional `WORKER_ID` auto-generated with host/pid/random suffix if unset.
- Worker credentials live in `worker_credentials` (hash only), scoped (`worker:register`, `worker:heartbeat`, `worker:results`, `worker:failures`, `worker:health`), with revoked/rotated/expired columns; local credential provisioned via script (`phase1-local-worker`, prefix `wk_c6d9591`, id=1).
- Worker heartbeat writes `worker_instances.last_heartbeat_at` plus `worker_heartbeats` history; effective offline status is computed from heartbeat age (`WORKER_OFFLINE_THRESHOLD_MS`, default 30000, local `.env` 15000).
- `test_job` is an infrastructure test type only and is not in the `collection_jobs` DB CHECK constraint (production job types only). Test jobs are enqueued directly via BullMQ for Phase 1; DB job-ledger population belongs to Phase 2 job APIs.
- Graceful shutdown: draining heartbeat → `worker.close()` with timeout → force close on timeout → offline heartbeat with `stopped_at` → disconnect Redis → exit 0 (or 1 on forced timeout). Windows test harness triggers shutdown via IPC because SIGTERM handling differs on Windows; Linux production uses SIGTERM/SIGINT.

## 4. Database changes

- Migration `0013_worker_architecture.sql` applied successfully via `drizzle-kit migrate` to local `saas_starter` PostgreSQL (additive only; existing tables/triggers/views unchanged):
  - `collection_jobs` (23 columns, 5 indexes, 5 FKs, checks for type/status/priority/attempts/timeout, unique `idempotency_key`).
  - `collection_job_logs` (FK to jobs cascade, level/attempt checks, job+created index).
  - `worker_instances` (unique `worker_id`, status check, concurrency check, status+heartbeat index).
  - `worker_heartbeats` (heartbeat history; worker+time and time indexes; status/active_jobs checks).
  - `worker_credentials` (unique `key_hash`, revoked index, FK to users).
- Verified post-test DB state: all 5 tables exist; `collection_jobs`/`collection_job_logs`/`worker_instances`/`worker_heartbeats` = 0 rows after cleanup; `worker_credentials` = 1 row (local provisioned credential).

## 5. Dependencies added or changed

- Added (approved): `bullmq` `^6.9.11` (resolved `6.9.11`), `ioredis` `^6.2.0` (resolved `6.2.0`).
- No existing dependency upgraded/downgraded; no `tsx` added.
- Infrastructure: Redis connection verified (`PING` → `PONG`, set/get OK) at approved host; Redis reports version `6.0.16` (BullMQ prints a recommendation for ≥6.2.0; functions work, upgrading Redis should be considered in Phase 7 deployment docs).

## 6. Tests executed

1. `node node_modules/typescript/bin/tsc --noEmit` (root project + worker typecheck) — exit 0.
2. `node node_modules/typescript/bin/tsc -p worker/tsconfig.json` (worker build to `worker/dist`) — exit 0.
3. `node node_modules/next/dist/bin/next build` — exit 0 (production build, all routes compiled).
4. `node worker/phase1-worker-infra.check.mjs` — 25 passed, 0 failed.
5. `node lib/db/phase1-schema.check.mjs` — 22 passed, 0 failed.
6. `node lib/collection/phase5-parsers.check.mjs` — 73 passed, 0 failed.
7. `node lib/intelligence/i18n.check.mjs` — 28 passed, 0 failed.
8. `node lib/billing/phase6-entitlements.check.mjs` — 38 passed, 0 failed (regression including existing `/api/v1/[...path]` customer API auth/quota and admin pages).
9. Read-only DB verification of migration tables/row counts/credentials via postgres.js — passed as described in §4.

Phase 1 integration assertions covered: missing/invalid/revoked worker token rejection; missing scope 403; invalid register schema 400; oversized body 413; valid register; heartbeat accepted/persisted; unregistered heartbeat 404; stale heartbeat effective offline; 3 worker instances register and persist heartbeats; 6×500 ms test jobs completed across workers in under 2.6 s with ≥2 distinct worker IDs; invalid payload rejected as `UnrecoverableError`; unknown job type rejected; worker continues after failures; graceful shutdown exit 0 + offline/stopped_at; health summary/queue counts; job timeout (`JOB_TIMEOUT`) enforced; invalid env config fails fast; unreachable Redis fails fast with explicit error; public page returns 200 independently of workers.

## 7. Test results

All executed checks passed; see counts in §6. No tests were skipped silently. Not executed in Phase 1 (scope): queue outage during control-plane job creation (job creation API arrives in Phase 2), provider rate limiting/provider concurrency behavior (Phase 3), stalled-job/crash recovery of in-flight jobs and stale `collection_jobs` recovery (Phase 4), worker result/failure submission validation (Phase 2), notification/alert tests (Phase 5).

## 8. Known limitations

- Production job types have contracts but no processors yet; attempting to execute them returns `JOB_TYPE_NOT_IMPLEMENTED` (unrecoverable failure) rather than silently succeeding.
- `collection_jobs` and `collection_job_logs` tables exist and are ready but are not yet written by the control plane; Phase 1 test jobs only exercise BullMQ/worker execution and worker registry/heartbeat tables.
- No admin-facing job/worker APIs or UI yet (Phase 2/6); health endpoint is internal and requires worker credential scope `worker:health`.
- Worker credential is fleet-scoped (any worker ID can register/heartbeat with the token, subject to scopes); per-worker ID binding can be added in Phase 2 if required.
- `WORKER_PROVIDER_LIMIT` is validated and logged but provider-level scheduling/rate limiting is not enforced until Phase 3; only per-process concurrency is active now.
- Worker `test_job` timeout wrapper cannot cancel underlying user code; current test processor's timer finishes independently (bounded by payload max 30 s). Real fetch processors in Phase 3 must honor timeouts/abort signals.
- Graceful shutdown on Windows is tested via IPC message; production signals (`SIGTERM`/`SIGINT`) are wired for Linux/containers.
- Heartbeat history and job tables have no retention/pruning policy yet (Phase 6/7).
- Local `.env` contains the approved Redis password and generated worker token; they are not committed (`.env` ignored; `.env.example` has placeholders only).

## 9. Remaining risks

- Redis single instance at `192.168.0.103:6379` is a shared dependency for the queue; its availability/version (6.0.16) and durability/backup should be addressed in deployment planning. Web pages read only PostgreSQL and should remain available if Redis fails, but this needs a full integration test once job-creation APIs exist.
- Shared worker token rotation/revocation is implemented at DB level, but operational rollout (overlap window, key distribution) needs documentation in Phase 7.
- Active job crash recovery (worker dies mid-job) depends on BullMQ stalled recovery (`lockDuration`/`stalledInterval` 30 s) plus the Phase 4 `failed_job_recovery` job and stale `ai_collection_runs` sweep; not yet tested end-to-end.
- Worker API endpoints are application-authenticated only; production should also restrict network exposure of `/api/internal/*` (reverse proxy/private network), as noted in the security analysis.
- Next.js build duration in this environment was ~7.5 minutes; CI timeouts should account for it.

## 10. Exact next steps

Phase 1 stops here, pending explicit approval for Phase 2 (Control Plane API):

1. Implement admin collection job APIs (`POST/GET /api/v1/admin/collection-jobs`, detail, retry, cancel) with admin session auth, idempotency, DB job ledger (`collection_jobs`/`collection_job_logs`), and feature-flagged transition of existing inline trigger (`COLLECTION_EXECUTION_MODE`, default `inline`).
2. Implement internal worker result/failure submission endpoints with worker scopes, result schema validation (provider/URL/parser/timestamp/hash/structured data), request-size limits, and idempotent persistence hooks; keep admin-only review publication unchanged.
3. Add monitoring overview endpoints and Phase 2 integration checks (API + worker communication, auth/scope/revocation, duplicate/idempotent result submission, queue outage behavior), then stop for approval before Phase 3 provider adapters.
