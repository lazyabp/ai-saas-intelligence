# Phase 4 — Price Monitoring and Validation Report

Date: 2027-01-02 (Windows / Node v22.22.1 / pnpm)
Scope: `API-Driver.md` §15 Phase 4 + `docs/MIGRATION_PLAN.md` Phase 4. Stopped after Phase 4 per §17 (no Phase 5 work started).

## 1. Files created

- `lib/jobs/scheduler.ts` — shared-schedule monitoring service:
  - `collectionSchedulerEnabled()` (`COLLECTION_SCHEDULER_ENABLED` truthy = operator opt-in; default off).
  - `syncSourceSchedule(sourceId, reason)` — row-locks the source, evaluates eligibility (`supplier` must be one of the 5 collection providers, `isActive`, `sourceType='pricing_page'`, valid `fetch_interval_seconds`, URL passes `assertAllowedOfficialUrl`), and ensures exactly one queued `scheduled_collection` job with deterministic idempotency prefix `schedule:<sourceId>:<slug>:i<interval>:a<anchor>` (anchor = max(source `lastFetchedAt`, latest finished scheduled job, `createdAt`), delayed to anchor + interval; cancels stale queued schedule rows (both DB status `cancelled` + BullMQ removal) and recreates when config changes; leaves an already-active job alone.
  - `syncAllSchedules({reason?, sourceId?})` — sweeps every pricing source of the 5 collection providers, cancels orphaned schedules whose source was deleted (`source_id IS NULL`), returns per-source `created/updated/cancelled/unchanged/skipped/failed` summary.
  - `getScheduleOverview()` — per-source eligibility, next job id/status/scheduled time, summary counters (`totalSources`, `eligibleSources`, `scheduledQueued`, `scheduledActive`, `nextScheduledAt`).
  - Fire-and-forget hooks `resyncSourceScheduleSafe` / `captureSourceScheduleJobs` + `cancelCapturedScheduleJobs` / `cancelSourceSchedulesSafe`; queue outage never blocks source CRUD (records a `failed` schedule row + `enqueue_failed` log instead).
- `lib/jobs/recovery.ts` — stale-run and stalled-job recovery:
  - `recoverStaleRuns()` closes `ai_collection_runs` stuck `running` past `COLLECTION_STALE_RUN_MS` (default 300000 ms, min 1000 ms) as `failed` with `STALE_RUN_RECOVERED`.
  - `recoverStalledJobs()` finds `active` jobs whose `started_at + timeout_ms < now`, row-locks each, marks them `dead_letter` (`JOB_STALLED` / `STALLED_JOB_RECOVERED`), closes the linked running collection run, and writes a `stalled_recovery` warn log.
  - `runJobRecovery({scope: 'stalled'|'stale_runs'|'all'})`, `closeRunningRunForJob()`, `countStaleRuns()` (used by monitoring overview).
- `app/api/v1/admin/schedules/route.ts` — admin `GET` schedule overview (admin only).
- `app/api/v1/admin/schedules/sync/route.ts` — admin `POST` manual schedule sync (optional `sourceId`, `reason`).
- `app/api/v1/admin/monitoring/recovery/route.ts` — admin `POST` recovery sweep (`scope`).
- `app/api/internal/workers/recovery/route.ts` — internal worker `POST` recovery trigger (`worker:jobs` scope) used by the `failed_job_recovery` processor.
- `worker/src/processors/scheduled-collection.ts` — reuses `resolveCollectionTarget` + adapter `collectPricing`, submits candidates to the control plane.
- `worker/src/processors/candidate-validation.ts` — re-fetches the official source and submits normalized candidates; optional `candidateIndexes` subset (out-of-range indexes become warnings, never invented prices).
- `worker/src/processors/price-change-detection.ts` — re-fetches/parses via adapter and submits `changes` entries (`rawModelId`, `rateType`, `newAmount` = parsed amount, currency/unit/conditions/sourceUrl). `previousAmount` is intentionally omitted because workers have no DB access.
- `worker/src/processors/monitoring-check.ts` — reads control-plane health (`workers`, `queue`, `schedules` summaries) and returns `{status, details, warnings}` (`ok`/`degraded`/`failed`).
- `worker/src/processors/failed-job-recovery.ts` — calls the control-plane recovery endpoint and reports `{recoveredJobIds, warnings}`; 4xx (non-429) becomes `UnrecoverableError`.
- `worker/phase4-monitoring.check.mjs` — 48-check end-to-end Phase 4 evidence suite (spawns its own production server on port 3104 in queued mode with `COLLECTION_SCHEDULER_ENABLED=1`, `COLLECTION_STALE_RUN_MS=1000` and real workers, temp fixture dir, isolated fixture rows, full cleanup).
- `docs/PHASE4_MONITORING_REPORT.md` — this report.

## 2. Files modified

- `lib/jobs/ingest.ts` —
  - `ingestWorkerResult`: operational job types without a collection source/run (`monitoring_check`, `failed_job_recovery`) no longer require a `job.sourceId` source row; `price_change_detection` `changes` entries are mapped into `parsedCandidateSchema` candidates (entries without `newAmount` or failing validation become warnings, never invented prices) and persisted through `persistParsedCandidates` (pending only, hash dedup, published-price comparison). After a non-duplicate `scheduled_collection` result, calls `resyncSourceScheduleSafe` so the next recurring cycle is generated (or resynced on failure).
  - `recordJobFailure`: closes the attempt's `collection_run_id` running run (status `failed`, message `${errorCode}: ${errorMessage}`, `finishedAt`), records `collectionRunId`/`closedRunId` in the failure log metadata, and resyncs the source schedule on terminal failure of a `scheduled_collection` job.
- `lib/jobs/queries.ts` — `getMonitoringOverview()` adds `runs: { runningRuns, staleRuns }` from `countStaleRuns`.
- `app/api/internal/workers/health/route.ts` — worker health response now also exposes `schedules: schedules.summary` (used by `monitoring_check`).
- `app/api/intelligence/admin/sources/route.ts` / `sources/[id]/route.ts` — source create/update/DELETE hooks: resync schedule after create/update; on delete capture queued schedule refs before deletion and cancel them after (`SOURCE_DELETED`), so queue outage or validation errors never block source CRUD.
- `app/(admin)/admin/intelligence-actions.ts` — same schedule resync/cancel hooks for admin server actions `saveSourceAction` / `deleteSourceAction`.
- `app/(admin)/admin/monitoring/page.tsx` — minimal "Scheduled collection" card (scheduler auto-sync state, eligible sources, queued/active, next run) using `getScheduleOverview()`; full monitoring dashboard remains Phase 6.
- `worker/src/api-client.ts` — `runRecovery` client method (`POST /api/internal/workers/recovery`, 10 s timeout).
- `worker/src/processors/collection-common.ts` — `ProcessorContext` carries `apiClient`; `collectPricingWorkerResult` supports `candidateIndexes`; new `collectPriceChangeDetectionWorkerResult` and `buildOperationalWorkerResult` (schema-compatible result for operational jobs built from job context provider/parser/default official URL + content hash of structured data).
- `worker/src/queue.ts` — passes `apiClient` into `ProcessorContext`.
- `worker/src/processors/index.ts` — dispatches `scheduled_collection`, `price_change_detection`, `candidate_validation`, `monitoring_check`, `failed_job_recovery`; no production job type remains unimplemented.
- `worker/src/index.ts` — registers all 10 production job types + `test_job`; capabilities `phase: 4`.
- `worker/phase2-control-plane.check.mjs` — worker-flow failure test now uses `manual_collection` with a child worker whose `COLLECTION_FIXTURE_DIR` points to a directory without provider fixtures, producing deterministic offline `FETCH_FAILED` (previously relied on `monitoring_check` being unimplemented, which is no longer true in Phase 4).
- `.env.example` — documents optional Phase 4 tuning placeholders `COLLECTION_SCHEDULER_ENABLED=0`, `COLLECTION_STALE_RUN_MS=300000`.
- `worker/phase4-monitoring.check.mjs` — assertion fixes only (bigint columns return as strings in `postgres.js`: numeric id/amount/parent comparisons cast with `Number(...)`; DELETE immutability trigger message is `append-only: DELETE is forbidden`, not the word "immutable").

## 3. Architectural decisions

- Scheduler is a deterministic single-job-per-source chain implemented in the control plane, not BullMQ repeatable schedulers: each eligible source has at most one queued/delayed `scheduled_collection` `collection_jobs` row + BullMQ job; completion/failure ingestion resyncs the next cycle, and every source mutation / manual sync / operational check resyncs as well. Determinism comes from the idempotency key prefix `(source, slug, interval, anchor)`; a short random suffix only distinguishes re-creations after cancellations so historical rows never collide on the unique `idempotency_key`.
- Automatic scheduling hooks are opt-in via `COLLECTION_SCHEDULER_ENABLED` (enabled in the Phase 4 test server). This preserves Phase 1–3/5 test determinism (source creation in those suites must not leave delayed jobs in Redis) while allowing production to enable monitoring explicitly; the overview API and monitoring page clearly report `schedulerEnabled`.
- Workers stay DB-free. `price_change_detection` therefore reports freshly parsed amounts as `changes`; the control plane maps them to parsed candidates and performs the same published-price comparison + pending dedup used for collection jobs. `previousAmount` is never fabricated.
- Operational jobs (`monitoring_check`, `failed_job_recovery`) still submit a strict `WorkerResultInput`: the worker builds a schema-compatible result using the job's supplier context, its parser version, the source URL (or the provider's official default URL) and a SHA-256 hash of its structured data. Control-plane validation remains unchanged and strict; no snapshot/run/candidate side effects occur because these job types are not in `RUN_TRACKED_JOB_TYPES`/`CANDIDATE_PERSISTING_JOB_TYPES`.
- Review workflow unchanged: `reviewChangeCandidate` remains the only publish path (`ai_price_versions` writes only happen there and only on admin approval). Collection/scheduled/change-detection jobs can only create `pending` candidates; page-hash-only changes produce snapshots/runs with zero candidate changes.
- Recovery is pull-based (`recoverStaleRuns`, `recoverStalledJobs`, admin/worker recovery endpoints, `failed_job_recovery` job) and also event-driven on worker failure reports (close running run + schedule resync), keeping the `ai_collection_runs` active partial unique index from deadlocking a source.

## 4. Database changes

None. No new migration was created or applied; all Phase 4 features reuse existing tables and indexes (`ai_price_sources`, `ai_collection_runs`, `ai_price_snapshots`, `ai_change_candidates`, `ai_price_versions`, `ai_review_logs`, `collection_jobs`, `collection_job_logs`, `worker_*`). Existing immutability triggers on `ai_price_versions` (`immutable` UPDATE guard + `append-only: DELETE is forbidden`) were verified in the Phase 4 test rather than modified.

## 5. Dependencies added or changed

None. Reused already-approved `bullmq` / `ioredis` and existing packages only.

## 6. Tests executed

All commands run from the project root with Node 22.22.1:

| Check | Command | Result |
| --- | --- | --- |
| TypeScript (root) | `node node_modules/typescript/bin/tsc --noEmit` | pass (exit 0) |
| TypeScript (worker build) | `node node_modules/typescript/bin/tsc -p worker/tsconfig.json` | pass (exit 0) |
| Next production build | `node node_modules/next/dist/bin/next build` | pass (exit 0) |
| Phase 4 monitoring (new) | `node worker/phase4-monitoring.check.mjs` | 48 passed, 0 failed |
| Phase 1 worker infra regression | `node worker/phase1-worker-infra.check.mjs` | 25 passed, 0 failed |
| Phase 2 control-plane regression | `node worker/phase2-control-plane.check.mjs` | 83 passed, 0 failed, 0 skipped |
| Phase 3 adapter regression | `node lib/collection/phase3-adapters.check.mjs` | 82 passed, 0 failed |
| Phase 3 collection regression | `node worker/phase3-collection.check.mjs` | 50 passed, 0 failed |
| Phase 5 parser regression | `node lib/collection/phase5-parsers.check.mjs` | 73 passed, 0 failed |
| Phase 5 inline integration regression | `node lib/collection/phase5-integration.check.mjs` | 54 passed, 0 failed |
| Phase 1 schema regression | `node lib/db/phase1-schema.check.mjs` | 22 passed, 0 failed |
| i18n regression | `node lib/intelligence/i18n.check.mjs` | 28 passed, 0 failed |
| Entitlements regression | `node lib/billing/phase6-entitlements.check.mjs` | 38 passed, 0 failed |

Servers used for regressions: temporary production server on port 3000 with `COLLECTION_EXECUTION_MODE=inline`, `COLLECTION_FIXTURE_DIR=fixtures/collection` (stopped afterwards); Phase 2/3/4 suites spawn and stop their own servers (3101/3102/3104) and workers.

Phase 4 test coverage details (`worker/phase4-monitoring.check.mjs`):

- **Scheduler**: source create generates one delayed `scheduled_collection` row (deterministic idempotency prefix, payload supplier/source, future `scheduled_at`) + BullMQ delayed job with `exponential-jitter` backoff; overview API returns 403 for normal user / 401 anonymous / 200 admin with queued schedule and summary counts; repeated sync reports `unchanged`/`SCHEDULE_CURRENT` and keeps a single job; source interval update cancels old job (DB `cancelled` + removed from BullMQ) and creates a new interval job; deactivation cancels schedule and overview reports `SOURCE_INACTIVE`/`nextJobId=null`; reactivation with 2 s interval creates a due job.
- **Scheduled collection end-to-end** (real prod server + two real workers + temp fixtures): job completes with worker id + `result` log; run has `triggerType=scheduled`, parsed snapshot + baseline content hash; parsed candidates persisted as pending only; `ai_price_versions` stays empty; `last_fetched_at` updated; completed scheduled job automatically generates the next recurring cycle; interval update quiets the recurring chain to a single future job; workers shut down gracefully (exit 0).
- **Review + change detection**: baseline candidate linked to model and pending; approval creates published/verified open-ended v1; `openai-page-changed.html` changes content hash (`content_changed=true`) but creates **0** candidates / **0** price versions; `openai-price-changed.html` creates exactly one pending `price_changed` candidate (model linked, not published); approving it creates v2 with `parent_version_id=v1` and closes v1 `effective_to`; DB triggers still block version overwrite and delete; rejecting a candidate creates no version and logs one rejected review.
- **Duplicate delivery idempotency**: duplicate job start is idempotent; duplicate result submission creates a single snapshot, candidate, result log and one snapshot row for the run; a second job with the same content adds no duplicate pending candidate.
- **Operational jobs**: `monitoring_check` completes with validated result and no run/snapshot side effects (worker reports health summary); `failed_job_recovery` triggers control-plane recovery and completes.
- **Recovery**: monitoring overview reports stale running runs; `recoverStaleRuns` closes them with `STALE_RUN_RECOVERED`; simulated crashed worker (active job past timeout + running run) is moved to `dead_letter` (`JOB_STALLED`), linked run closed and `stalled_recovery` warn log written; retried dead-letter job executes with a fresh completed run.
- **Timeout + backoff**: deterministic exponential base/cap/bounded-jitter checks; simulated `JOB_TIMEOUT` attempt returns job to `queued` with backoff config, closes the attempt's run, logs `attempt_failed`.
- **Queue outage degradation**: on an outage-configured server, website remains 200, monitoring overview degrades without crashing, admin job creation returns explicit 503 `QUEUE_UNAVAILABLE`, source update still succeeds and records the failed schedule row + log, schedule sync reports per-source failure without throwing.
- **Multi-worker same-source concurrency**: two concurrent collection jobs executed by two workers complete, never violate the active-run partial unique index, leave zero running runs, zero duplicate pending candidate hashes, and exactly +2 snapshots.
- **Cleanup verification**: after the suite, all fixture rows/workers/jobs were removed; DB returned to the Phase 3 baseline (`ai_*` seed tables 50 each, `collection_jobs`/`collection_job_logs`/`worker_instances`/`worker_heartbeats` 0, `worker_credentials` 1, running runs 0); Redis has no pending BullMQ queue entries or rate-limiter keys; `fixtures/collection` restored intact; no lingering server/worker processes.

## 7. Tests not executed / intentionally skipped

- Live collection against real provider websites (openai.com, anthropic.com, ai.google.dev, deepseek.com, mistral.ai) was not executed: all suites use fixture mode / mocked fetch (offline, no proxy dependency), consistent with Phase 3.
- No external scheduler daemon / wall-clock multi-day recurring schedule was tested; recurring cycles were verified deterministically via 2 s interval jobs and manual sync.
- No new migration was tested because Phase 4 adds no schema changes.
- Browser/UI interaction for the monitoring schedule card was not exercised with a browser tool; the page was verified via `next build` and the authenticated API endpoints (admin authorization checks covered for schedules endpoint).

## 8. Known limitations

- `COLLECTION_SCHEDULER_ENABLED` is opt-in (must be set to a truthy value such as `1`); with the default off, source create/update does not auto-create schedules and scheduled jobs do not auto-chain, though manual sync/recovery APIs still work and the monitoring page shows `disabled`. This keeps lower-phase regression suites free of background delayed jobs; production rollout needs the flag enabled (see next steps).
- Schedules are per source with fixed provider-level rate limiting (1500 ms per host across workers); `fetch_interval_seconds` has no enforced minimum beyond `> 0`, so operators could configure aggressive intervals (rate limiter still throttles actual fetches).
- `price_change_detection` reports `newAmount` only; `previousAmount` is always absent from worker payloads and the control plane derives change type by comparing against current published prices during candidate persistence (so `changes[].previousAmount` is not populated).
- `candidate_validation` re-fetches and re-parses the source server-side (no stored candidate re-validation path); out-of-range `candidateIndexes` are warnings, not errors.
- `monitoring_check` / `failed_job_recovery` require a job context whose supplier slug is one of the 5 collection providers (they submit strict operational results under that provider); they do not create runs/snapshots/candidates. There is no background auto-recovery interval — recovery runs on demand (admin API, `failed_job_recovery` job) and on failure-report hooks.
- Stale threshold default 5 minutes (`COLLECTION_STALE_RUN_MS` override, minimum 1 s) is independent of per-job `timeout_ms`; a long legitimate job could be marked stale if the threshold is configured below its runtime.
- `ai_collection_runs` active uniqueness is protected by source row locking in `startCollectionRunForJob`; a concurrent admin manual retry of a stalled job before recovery completes still supersedes the old run (`SUPERSEDED`) rather than waiting.
- Worker bearer credential remains the only authenticity control for results; no payload signing.

## 9. Remaining risks

- If `COLLECTION_SCHEDULER_ENABLED` is forgotten in a production environment, monitoring silently never runs automatically (overview reports `schedulerEnabled=false`); operators must enable it deliberately.
- Queue outage marks a newly planned schedule row `failed` and records `enqueue_failed`; it is not retried automatically until the next sync/completion hook or manual sync call.
- BullMQ delayed jobs removed via DB cancel depend on Redis availability at cancellation time; on outage, DB rows are `cancelled` (worker start would be rejected), but stale Redis delayed entries may persist until retention expiry and would fail harmlessly if popped.
- `price_change_detection` jobs persist candidates through the same pending dedup hash rules; if a parsed candidate was already rejected for the same hash, a re-detected identical change will create a new pending row only when content/hash differs from existing pending rows (same behavior as collection jobs today).
- Recovery sweeps are on-demand; a crashed worker without a failure report leaves its job `active` and run `running` until a recovery sweep/`failed_job_recovery` job runs (bounded by stale threshold for runs, timeout for jobs).
- Existing DB triggers allow closing an open published version's `effective_to`; the application keeps all version writes inside `reviewChangeCandidate`, but direct DB access could still close an open version early (by design of the immutability trigger).

## 10. Exact next steps (Phase 5 — wait for approval)

1. Review Phase 4 report and approve (or request changes) before any Phase 5 work.
2. Decide production default for `COLLECTION_SCHEDULER_ENABLED` (recommended: document required env in deployment docs and set `=1` in staging/production `.env`; keep tests deterministic).
3. Phase 5 per `docs/MIGRATION_PLAN.md` / `API-Driver.md`: public intelligence experience, notifications/alerts from verified price changes (pending → approved only, never from page hash changes), and any remaining monitoring/API workflow hardening.
4. If monitoring needs periodic background sweeps/auto-sync, evaluate a lightweight scheduler tick (e.g. a repeatable `monitoring_check`/`failed_job_recovery` job or cron endpoint) without adding new dependencies unless approved.
5. Run full regression suite (Phase 1–5 checks, tsc root/worker, worker build, next build) for Phase 5, write `docs/PHASE5_*_REPORT.md`, then STOP and request approval.

Verification status after Phase 4: root & worker TypeScript pass, worker build pass, Next production build pass; Phase 4 48/48 and all Phase 1–3/5 regressions pass; DB/Redis/fixtures/processes clean. Awaiting explicit approval before starting Phase 5.
