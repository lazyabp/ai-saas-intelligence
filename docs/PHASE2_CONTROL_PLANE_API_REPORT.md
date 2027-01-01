# Phase 2 — Control Plane API Report

Date: 2026-08-09 (session continuation)
Scope: `API-Driver.md` §15 Phase 2 + `docs/MIGRATION_PLAN.md` Phase 2
Status: **Completed — awaiting explicit approval before Phase 3**

## 1. Files created

- `app/api/v1/admin/collection-jobs/route.ts` — admin job list (`GET`) + create (`POST`)
- `app/api/v1/admin/collection-jobs/[id]/route.ts` — job detail (`GET`, logs + BullMQ state)
- `app/api/v1/admin/collection-jobs/[id]/retry/route.ts` — retry failed/dead_letter/cancelled job
- `app/api/v1/admin/collection-jobs/[id]/cancel/route.ts` — cancel queued job
- `app/api/v1/admin/monitoring/overview/route.ts` — workers/queue/jobs/rates overview
- `app/api/v1/admin/monitoring/providers/route.ts` — per-provider job stats
- `app/api/v1/admin/monitoring/workers/route.ts` — worker health + running job counts
- `app/api/v1/admin/monitoring/failed-jobs/route.ts` — failed/dead_letter jobs list
- `app/api/internal/workers/jobs/route.ts` — worker job-start reporting (`worker:jobs`)
- `app/api/internal/workers/results/route.ts` — worker result submission (`worker:results`)
- `app/api/internal/workers/failures/route.ts` — worker failure reporting (`worker:failures`)
- `lib/jobs/service.ts` — job create/list/detail/retry/cancel + audit logging + serialization
- `lib/jobs/ingest.ts` — worker-claimed job/result/failure validation + idempotent state transitions
- `lib/jobs/queries.ts` — monitoring overview/providers/workers/failed-jobs aggregates
- `lib/jobs/execution-mode.ts` — `COLLECTION_EXECUTION_MODE=inline|queued` switch
- `worker/phase2-control-plane.check.mjs` — Phase 2 integration check suite (83 checks)
- `docs/PHASE2_CONTROL_PLANE_API_REPORT.md` — this report

## 2. Files modified

- `lib/jobs/contracts.ts` — added `worker:jobs` scope, `workerJobStartedSchema`/`WorkerJobStartedInput`, optional `attempt` on `workerResultSchema`, optional `retryable` on `workerFailureSchema`
- `lib/jobs/queue.ts` — added `getQueueJobState(bullJobId)` and `removeQueueJob(bullJobId)` (lazy producer, 3s timeouts, 503 mapping)
- `worker/scripts/issue-credential.mjs` — `ALL_SCOPES` now includes `worker:jobs`
- `app/api/intelligence/admin/collection-runs/route.ts` — queued mode creates a `manual_collection`/`scheduled_collection` job and returns `202 { mode: 'queued', job, deduplicated }`; inline remains the default and unchanged
- `app/(admin)/admin/collection-actions.ts` — same switch for server-action trigger; inline default unchanged
- `worker/src/api-client.ts` — added `jobStarted`, `submitResult`, `submitFailure` calls
- `worker/src/queue.ts` — production job start/result/failure reporting to control plane; `test_job` remains reporting-free; failure reporting is best-effort so it cannot mask the original job outcome
- `worker/src/index.ts` — passes `apiClient` into queue worker; capability metadata phase 2
- Local `.env` / `worker_credentials` (dev data only, not committed): local Phase 1 credential scopes updated to include `worker:jobs`

## 3. Architectural decisions

- **Route layout**: admin APIs under `/api/v1/admin/*`, worker APIs under `/api/internal/workers/*` (consistent with Phase 0 proposal and existing `/api/v1/[...path]` customer API). Static admin routes take precedence over the catch-all; verified by regression test (`GET /api/v1/models` still requires customer API key even with admin session cookie).
- **Auth separation**: admin APIs use `requireAdminApi()` (session cookie); worker APIs use `requireWorkerApi(request, scope)` (Bearer `wk_*` token, hash lookup, revoke/expiry/scope checks). Session cookies and worker tokens are mutually rejected on the other surface.
- **Job creation**: server resolves supplier/source/model from DB (`ai_suppliers`/`ai_price_sources`/`ai_models`); no arbitrary URLs or client-supplied IDs are trusted. Payloads are validated with the strict per-type Zod contracts. Idempotency uses DB unique `idempotency_key` + deterministic BullMQ `jobId`; duplicate requests return the existing job (`200 deduplicated: true`), conflicting keys return `409 IDEMPOTENCY_CONFLICT`.
- **Queue failure handling**: if enqueue fails, the job row is marked `failed` with `QUEUE_UNAVAILABLE`, an `enqueue_failed` log is written, and the API returns `503 QUEUE_UNAVAILABLE` — never false success. Public pages remain DB-only and return `200` during Redis outage (verified).
- **Job lifecycle**: `queued -> active -> completed | failed | dead_letter` (+ `cancelled`). Retry allowed only from `failed`/`dead_letter`/`cancelled`, resets attempts, generates a new idempotency key + BullMQ id. Cancel allowed only for `queued` jobs; removes the BullMQ job first and marks `cancelled` with audit log.
- **Worker result ingestion** (untrusted input): validates registered worker, job/provider match, official URL allowlist (`OFFICIAL_HOSTS`) + configured source URL, timestamp skew (default ±10 min, `WORKER_RESULT_CLOCK_SKEW_MS`), 2xx HTTP status, per-provider parser version allowlist, server-recomputed SHA-256 of snapshot content, snapshot byte-size consistency/2.5MB cap, bounded `structured_data` per job type using existing `parsedCandidateSchema`, candidate/model/change `sourceUrl` allowlist checks, and deep rejection of publication/verification/approval fields. Rejected submissions are logged (`result_rejected`) and keep the job active. Duplicate identical result returns `200 duplicate: true` without extra rows/logs; conflicting result for a finalized job returns `409 JOB_ALREADY_FINALIZED`.
- **Failure reporting**: retryable attempt below `max_attempts` returns job to `queued` with error recorded and `attempt_failed` log; retries exhausted -> `dead_letter`; non-retryable -> `failed`. Duplicate failure delivery is idempotent. Failures are never dropped silently.
- **Phase 2 persistence scope**: ingestion persists job state + audit log only; snapshot/candidate/collection-run persistence remains the Phase 3/4 ingestion hooks per `docs/MIGRATION_PLAN.md`. No path touches `ai_price_versions`; price publication remains exclusively admin `reviewChangeCandidate`.
- **Execution mode**: `COLLECTION_EXECUTION_MODE` defaults to `inline`; queued mode triggers job creation and returns `202`; invalid values fail explicitly (`INVALID_COLLECTION_EXECUTION_MODE`).
- **Worker integration**: control-plane reporting applies to the 10 production job types only; `test_job` remains Phase 1 infrastructure and is not written to `collection_jobs`. Unknown job types/invalid payloads still fail via BullMQ `UnrecoverableError`.

## 4. Database changes

- **None beyond migration 0013** (already applied in Phase 1). No new migration, no schema alteration.
- Reuses existing tables: `collection_jobs`, `collection_job_logs`, `worker_instances`, `worker_heartbeats`, `worker_credentials`, `ai_suppliers`, `ai_price_sources`, `ai_models`.
- Dev data change only: local `worker_credentials` row `phase1-local-worker` scopes updated to include `worker:jobs`.

## 5. Dependencies added or changed

- **None.** No packages installed or upgraded in Phase 2. Uses existing `bullmq`, `ioredis`, `zod`, Drizzle and existing parser/validation modules.

## 6. Tests executed

| Command / script | Environment | Result |
|---|---|---|
| `node node_modules/typescript/bin/tsc --noEmit` | root | exit 0 |
| `node node_modules/typescript/bin/tsc -p worker/tsconfig.json` | worker | exit 0 |
| `node node_modules/next/dist/bin/next build` | production build | exit 0 (all new routes compiled) |
| `node worker/phase2-control-plane.check.mjs` | production server on 3000 + temporary queued/redis-down server on 3101 | **83 passed, 0 failed, 0 skipped** |
| `node worker/phase1-worker-infra.check.mjs` | dev server + 3 real worker processes | **25 passed, 0 failed** |
| `node lib/db/phase1-schema.check.mjs` | DB | **22 passed, 0 failed** |
| `node lib/collection/phase5-parsers.check.mjs` | pure parser fixtures | **73 passed, 0 failed** |
| `node lib/intelligence/i18n.check.mjs` | build/chunks | **28 passed, 0 failed** |
| `node lib/billing/phase6-entitlements.check.mjs` | production server 3000 + DB | **38 passed, 0 failed** |

Additional verification: after the Phase 2 run, cleanup check showed `collection_jobs=0`, `collection_job_logs=0`, `worker_instances=0`, `worker_heartbeats=0`, `ai_suppliers(openai)=0`, `worker_credentials=1` (pre-existing Phase 1 local credential), Redis queue `waiting=0`; test servers/child workers were stopped.

Not executed in this phase:
- `lib/collection/phase5-integration.check.mjs` — requires `COLLECTION_FIXTURE_DIR` configured on the running server (not present in local `.env` in this session). Existing inline path logic was not modified (`runCollection` untouched); route mode default stays `inline`.
- Live provider collection adapters (OpenAI/Anthropic/Gemini/DeepSeek/Mistral) — intentionally Phase 3; production job types currently fail explicitly with `JOB_TYPE_NOT_IMPLEMENTED`.

## 7. Test results summary (`phase2-control-plane.check.mjs`, 83 checks)

- Auth segmentation: admin APIs reject unauthenticated (401), non-admin (403), worker token (401); monitoring auth; route precedence for existing `/api/v1/[...path]` customer API.
- Worker endpoint auth: missing/invalid scope 403, revoked 401, admin cookie rejected on jobs/results/failures, schema 400, oversized result body 413, invalid failure body 400.
- Job lifecycle: create valid job (201 queued, auto-resolved source/model), idempotent duplicate (200), idempotency conflict (409), list filters, detail with logs + queue state, unknown detail 404, delayed job cancel + log, cancel non-queued 409, retry failed job with new BullMQ id, retry completed 409.
- Failure state machine: intermediate retryable failure -> queued, exhausted retries -> dead_letter, non-retryable -> failed, duplicate failure idempotent, conflicting failure 409, unknown job 404, cancelled job 409.
- Result ingestion: valid result accepted + job completed + single audit log + metadata; duplicate result idempotent (single log); conflicting hash 409; unregistered worker 404; all 13 invalid variants rejected with expected codes (`PROVIDER_MISMATCH`, `SOURCE_URL_NOT_ALLOWED`, `COLLECTED_AT_IN_FUTURE`, `COLLECTED_AT_TOO_OLD`, `HTTP_STATUS_NOT_SUCCESS`, `PARSER_VERSION_NOT_ALLOWED`, `CONTENT_HASH_MISMATCH`, `SNAPSHOT_BYTE_SIZE_MISMATCH`, `INVALID_STRUCTURED_DATA`, `FORBIDDEN_FIELD`, `CANDIDATE_SOURCE_URL_NOT_ALLOWED`), rejected submissions logged while job stays active; `validation_status=invalid` marks job failed with error.
- Real worker communication: child worker picks production job, reports start (`started` log, active/worker/attempt persisted), fails explicitly with `JOB_TYPE_NOT_IMPLEMENTED`, failure endpoint transitions job to `failed`, retry re-enqueues and worker executes/logs second attempt, graceful shutdown exit 0.
- Monitoring: overview workers/queue/jobs/rates shape and no secret/redis URL leakage; provider stats; worker heartbeat age/offline/active jobs; failed-jobs filtering.
- Queued mode + queue outage (temporary production server with `COLLECTION_EXECUTION_MODE=queued`, `REDIS_URL=redis://127.0.0.1:1/0`): site `/` 200; admin job create returns 503 `QUEUE_UNAVAILABLE` with failed row + `enqueue_failed` log; `/api/intelligence/admin/collection-runs` routes to queue and returns 503 without inline fetch; failed queue-job row persisted.

## 8. Known limitations

- Production job types (`provider_page_collection`, ..., `manual_collection`, etc.) are accepted/queued/tracked but the worker still throws `JOB_TYPE_NOT_IMPLEMENTED`; real execution is Phase 3 adapters.
- Result ingestion does **not** yet persist `ai_price_snapshots` / pending candidates / `ai_collection_runs`; it validates and records job state + audit log only. Phase 3/4 will add transactional persistence hooks (snapshot/candidate/run updates) using the now-tested validation layer.
- `structured_data` schemas for non-candidate job types (`model_metadata_collection`, `price_change_detection`, `source_snapshot_creation`, `monitoring_check`, `failed_job_recovery`) are Phase 2 baselines and may need expansion in Phase 3/4.
- Cancel applies only to `queued` jobs; cancelling an actively executing job returns `409 JOB_NOT_CANCELLABLE` (recovery/lease handling Phase 4).
- Retry creates a new idempotency key and BullMQ id; the original failed BullMQ job remains in Redis (`removeOnFail: false`) for audit/failed-job inspection.
- `removeQueueJob` maps any BullMQ remove error (e.g. active-job lock race) to `503 QUEUE_UNAVAILABLE`; finer error mapping can follow.
- Worker result body limit is 5 MB and snapshot content cap 2.5 MB; body size is checked after reading when no `Content-Length` is sent (streaming pre-check is Phase 3 hardening).
- Queued mode trigger does not transport a fixture path; worker-side `COLLECTION_FIXTURE_DIR` config will control fixture runs in Phase 3.
- No Admin UI for jobs/workers/failed jobs yet (API only); queued mode is behind env flag, default remains `inline`.
- Local Redis is 6.0.16; BullMQ prints a minimum-recommended-version warning (6.2.0) but worked for all tests.

## 9. Remaining risks

- Data poisoning is reduced by strict validation, but until Phase 3/4 persistence is wired, valid worker results only complete jobs/log metadata; candidate/price persistence must re-validate in the same ingestion path.
- Result submission does not yet perform a database transaction spanning snapshot/candidate/run writes (only job + log transaction in Phase 2). Phase 3/4 must keep this atomic and idempotent under 23505.
- Queue outage test verified explicit failure and website independence, but not Redis reconnection recovery under sustained outage; worker reconnect behavior remains to be tested in Phase 4 deployment/hardening.
- Active-job cancellation and stalled-job recovery rely on BullMQ locks/stalled checks; no recovery job processor exists yet (Phase 4 `failed_job_recovery`).
- `useFixture` in queued mode depends on worker environment; documenting/operationalizing this is needed for Phase 3 tests.

## 10. Exact next steps (Phase 3 — Provider Collection Adapters, pending approval)

1. Implement `lib/collection/adapters/` wrapping existing five parsers + fetcher (no duplicated parsing rules; no invented prices):
   - `ProviderAdapter` interface (`providerSlug`, `collectPricing`, `collectModels`, `collectSourcePage`, `parsePricing`, `parseModelMetadata`, `normalizeResult`, `validateResult`).
   - OpenAI, Anthropic, Google Gemini, DeepSeek, Mistral adapters using existing `lib/collection/parsers/*` and `lib/collection/fetcher.ts`.
2. Worker processors for production job types (`manual_collection`, `provider_page_collection`, `provider_price_collection`, `scheduled_collection`, etc.) that fetch/parse via adapters, return `WorkerResultInput` (including bounded snapshot), and let `worker/src/queue.ts` submit results to `/api/internal/workers/results`.
3. Harden `lib/collection/fetcher.ts` (bounded/streaming response reading, existing allowlist/redirect/robots/timeout preserved) and provider rate limiting/concurrency (`WORKER_PROVIDER_LIMIT`).
4. Extend result ingestion validation/storage for real provider structured data while keeping all Phase 2 validation gates; then wire Phase 4 snapshot/candidate/run persistence per plan (still never publishing prices).
5. Tests: per-provider adapter tests with existing fixtures + malformed/changed fixtures; worker end-to-end collection against local fixtures; result validation for real structured payloads; regression of Phase 1 (25) + Phase 2 (83) + parser (73) + entitlements (38).
6. Write `docs/PHASE3_PROVIDER_ADAPTERS_REPORT.md` and **stop for approval** before Phase 4.

**STOP — Phase 2 complete, waiting for explicit approval to proceed to Phase 3.**
