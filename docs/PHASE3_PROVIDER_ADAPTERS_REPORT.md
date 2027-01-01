# Phase 3 — Provider Collection Adapters Report

Date: 2026-08-08 (Windows / Node v22.22.1 / pnpm)
Scope: `API-Driver.md` §15 Phase 3 + `docs/MIGRATION_PLAN.md` Phase 3. Stopped after Phase 3 per §17 (no Phase 4 work started).

## 1. Files created

- `lib/collection/adapters/types.ts` — `ProviderAdapter` interface, `AdapterFetchOptions`, pricing/model collection result types, validation result types.
- `lib/collection/adapters/create-adapter.ts` — shared adapter factory wrapping the existing `getParser(slug)` + `fetchOfficialSource`; no provider parsing logic duplicated.
- `lib/collection/adapters/openai.ts`, `anthropic.ts`, `google-gemini.ts`, `deepseek.ts`, `mistral.ts` — five independent provider adapters.
- `lib/collection/adapters/index.ts` — `ADAPTERS` registry + `getAdapter(slug)`.
- `lib/collection/persistence.ts` — shared collection persistence helpers (`safeRevalidate`, `startCollectionRunForJob`, `persistParsedCandidates`, run/job type sets, trigger mapping). Never writes `ai_price_versions`.
- `worker/src/alias.ts` — CommonJS `Module._resolveFilename` bootstrap that maps `@/...` imports to compiled `worker/dist/lib/...`.
- `worker/src/rate-limiter.ts` — cross-worker provider rate limiter (shared Redis `SET NX PX` 1500 ms interval gate + per-worker concurrency semaphore from `WORKER_PROVIDER_LIMIT`; local fallback when Redis unavailable).
- `worker/src/processors/collection-common.ts` — job context resolution, fetch error mapping, shared worker result builders (candidates/models/snapshot payloads).
- `worker/src/processors/provider-price-collection.ts`
- `worker/src/processors/provider-page-collection.ts`
- `worker/src/processors/model-metadata-collection.ts`
- `worker/src/processors/source-snapshot-creation.ts`
- `worker/src/processors/manual-collection.ts`
- `lib/collection/phase3-adapters.check.mjs` — 82 adapter/fetcher/rate-limiter checks.
- `worker/phase3-collection.check.mjs` — 50 worker → control-plane integration checks.
- `docs/PHASE3_PROVIDER_ADAPTERS_REPORT.md` — this report.

## 2. Files modified

- `lib/collection/fetcher.ts` — hardened:
  - `Content-Length` pre-check before buffering; streaming body read with hard 2 MB byte cap that cancels the stream mid-body (`RESPONSE_TOO_LARGE`), never fully buffering oversized pages.
  - DNS/IP validation (`assertPublicHostname`, `isBlockedIpAddress`; errors `PRIVATE_ADDRESS_BLOCKED` / `DNS_LOOKUP_FAILED`) applied on real network fetches, before robots/fetch, including each redirect hop; fixture mode and injected `fetchImpl` (without `lookupImpl`) stay offline/mocked.
  - Preserved official allowlist, redirect handling (manual, re-validated every hop, max 3), robots.txt fail-closed, 15 s timeout and 1.5 s/host spacing.
- `lib/collection/service.ts` — `runCollection` now reuses `persistParsedCandidates` / `safeRevalidate` from `persistence.ts`; inline behavior unchanged (still the only inline collection path and never touches `ai_price_versions`).
- `lib/jobs/ingest.ts` —
  - `recordJobStarted`: transactional job lock, duplicate-start idempotency, creates a running `ai_collection_runs` row per attempt for collection job types (superseding any stale running run for the same supplier/source), links `collection_jobs.collection_run_id`, logs `started`.
  - `workerJobView` now includes `supplierSlug` and `sourceUrl` so workers receive the official source URL from the control plane instead of trusting payload/URL guesses.
  - `ingestWorkerResult`: after all existing validation (provider match, allowlisted source/candidate URLs, clock skew, HTTP status, parser version allowlist, snapshot integrity, forbidden publication fields, structured-data schemas), inside the same transaction it now persists:
    - collection run finalization (`completed`/`failed`, content hash, changed flag, candidates created, error),
    - `ai_price_snapshots` (`parsed`/`failed`/`skipped` parse status, immutable raw content, parser name/version, 23505-safe by run+hash),
    - pending `ai_change_candidates` only for successful results via shared `persistParsedCandidates` (pending-hash dedup, model linking, new vs `price_changed` comparison against published current versions, DB 23505 dedup),
    - `ai_price_sources.last_fetched_at` update and result-log persistence metadata.
  - `recordJobFailure`: returns the extended worker job view (built outside the transaction).
- `worker/src/api-client.ts` — `WorkerApiError` (HTTP status + code), `WorkerJobContext` / `parseJobStartedResponse` to carry control-plane job context (job type, supplier slug, source URL, source id, collection run id).
- `worker/src/queue.ts` — passes job context/config/rate limiter to processors; deterministic 4xx result rejections become `UnrecoverableError` (`RESULT_REJECTED`) instead of retry loops; extended error-code prefixes (`FETCH_FAILED`, `RESULT_REJECTED`, `JOB_CONTEXT_*`).
- `worker/src/index.ts` — imports alias bootstrap first; creates Redis-backed provider rate limiter; registers Phase 3 job capabilities (`provider_price_collection`, `provider_page_collection`, `model_metadata_collection`, `source_snapshot_creation`, `manual_collection`, `test_job`, phase 3).
- `worker/src/processors/index.ts` — dispatches implemented production job types; remaining types still raise `JOB_TYPE_NOT_IMPLEMENTED` (Phase 4 scope).
- `worker/tsconfig.json` — includes shared collection libs/parsers/adapters/pricing libs in worker compilation; `baseUrl`/`paths` for `@/*`; output remains `worker/dist/`.
- `worker/phase2-control-plane.check.mjs` — worker-flow failure test uses still-unimplemented `monitoring_check` (keeps Phase 2 failure-reporting coverage without collision with now-implemented `manual_collection`); cleanup now removes snapshots/candidates/runs/review logs under `SET LOCAL session_replication_role = 'replica'`.

## 3. Architectural decisions

- Adapters are thin orchestration wrappers: every price candidate still comes from the existing `PARSERS` implementations; adapters only add fetch/parse lifecycle, normalization, validation and model-id metadata derivation (no new price fields, no invented prices, no duplicated parsing rules).
- Worker processes perform fetch + existing parser + bounded raw snapshot + structured result submission only; all validation and persistence remains in the control plane. Workers have no DB access and cannot publish prices (`ai_price_versions` untouched; candidates `pending` only).
- Control-plane persistence reuses the exact inline business rules extracted into `lib/collection/persistence.ts`, keeping inline `runCollection` and queued worker ingestion behaviorally aligned.
- A collection run starts when the worker reports job start (`recordJobStarted`) and is finalized atomically with snapshot/candidate ingestion; starting a new attempt supersedes any stale running run for the same source so the partial unique index cannot deadlock collection.
- Rate limiting is layered: 1.5 s per-host spacing inside `fetcher.ts` plus a cross-worker Redis interval gate and per-worker provider concurrency limit in `rate-limiter.ts`.
- Fetcher DNS/IP hardening validates resolved addresses before real network access; fixture mode and injected mock fetch remain fully offline for tests.
- Worker result rejections with 4xx status are treated as non-retryable at the queue layer (`RESULT_REJECTED`) to prevent retry storms on forged/invalid submissions.

## 4. Database changes

None. No new migration was created; existing `0013` schema tables (`collection_jobs`, `collection_job_logs`, `worker_instances`, `worker_heartbeats`, `worker_credentials`) and existing `ai_*` tables (`ai_collection_runs`, `ai_price_snapshots`, `ai_change_candidates`, `ai_price_sources`) are reused.

## 5. Dependencies added or changed

None. Reused already-approved `bullmq` / `ioredis` and existing packages only (`zod`, `postgres`, etc.).

## 6. Tests executed

All commands run from the project root with Node 22.22.1:

| Check | Command | Result |
| --- | --- | --- |
| TypeScript (root) | `node node_modules/typescript/bin/tsc --noEmit` | pass (exit 0) |
| TypeScript (worker build) | `node node_modules/typescript/bin/tsc -p worker/tsconfig.json` | pass (exit 0) |
| Next production build | `node node_modules/next/dist/bin/next build` | pass (exit 0) |
| Phase 3 adapters | `node lib/collection/phase3-adapters.check.mjs` | 82 passed, 0 failed |
| Phase 3 worker→control-plane | `node worker/phase3-collection.check.mjs` | 50 passed, 0 failed |
| Phase 1 worker infra regression | `node worker/phase1-worker-infra.check.mjs` | 25 passed, 0 failed |
| Phase 2 control-plane regression | `node worker/phase2-control-plane.check.mjs` | 83 passed, 0 failed, 0 skipped |
| Phase 5 parser regression | `node lib/collection/phase5-parsers.check.mjs` | 73 passed, 0 failed |
| Phase 5 inline integration regression | `node lib/collection/phase5-integration.check.mjs` | 54 passed, 0 failed |
| Phase 1 schema regression | `node lib/db/phase1-schema.check.mjs` | 22 passed, 0 failed |
| i18n regression | `node lib/intelligence/i18n.check.mjs` | 28 passed, 0 failed |
| Entitlements regression | `node lib/billing/phase6-entitlements.check.mjs` | 38 passed, 0 failed |

Phase 3 test coverage details:

- `phase3-adapters.check.mjs`: each of the five adapters against its fixture yields exactly the same candidate hashes as the existing parser (`parsePricing`, `collectPricing`, `collectSourcePage`, `collectModels`, `normalizeResult`, `validateResult`); malformed fixture fails safely with no candidates; `openai-page-changed.html` changes content hash without changing candidate hashes; `openai-price-changed.html` changes candidate hashes; allowlist/SSRF/private-IP URL rejection; IP classification; robots disallow fail-closed, robots fetch failure fail-closed, robots 404 allowed; official redirect followed and final URL updated; evil redirect, missing Location, redirect loop and non-2xx rejected; `Content-Length` > 2 MB rejected before body read (stream never pulled); streaming response > 2 MB aborted mid-stream with cancel and < full chunk count; private DNS answer blocked before fetch, DNS failure fail-closed, public DNS allowed; cross-worker limiter shared Redis interval wait (~1 s with 1000 ms override), other providers unaffected, per-worker concurrency serialization.
- `phase3-collection.check.mjs` (real production server on port 3102 in queued mode + real compiled workers): creates fixture suppliers/sources/models for openai/anthropic/google-gemini/deepseek/mistral, runs worker jobs through the queue and validates snapshots, pending candidates (hashes identical to parser output, model linked, `new`), run lifecycle, source `last_fetched_at`, result-log persistence metadata and zero `ai_price_versions` changes; metadata-collection and source-snapshot jobs; duplicate run on same source stores snapshot with `content_changed=false` and creates zero new pending candidates; malformed fixture job fails with `PARSE_ERROR`, failed snapshot + failed run + no candidates + no price changes; forged worker results (provider mismatch, non-allowlisted URL, forged parser version, injected publication field) rejected 400 and leave job/pending candidates unchanged; graceful worker shutdown exit 0.
- Phase 2 regression adjustments were verified by rerunning the full 83-check suite including the queued-mode/outage production-server section.
- `phase5-integration.check.mjs` (inline mode) still passes unchanged, confirming inline collection behavior was preserved.

## 7. Tests not executed / intentionally skipped

- Live collection against real provider websites (openai.com, anthropic.com, ai.google.dev, deepseek.com, mistral.ai) was not executed: tests use the explicit fixture mode / mocked fetch per project security rules and to avoid external network/proxy dependencies. Real-network fetcher paths (robots, redirects, DNS, size limits) are covered with injected mock fetch/DNS implementations.
- No new migration was tested because Phase 3 introduces no schema changes.

## 8. Known limitations

- Implemented worker processors: `provider_price_collection`, `provider_page_collection`, `model_metadata_collection`, `source_snapshot_creation`, `manual_collection`. `scheduled_collection`, `price_change_detection`, `candidate_validation`, `monitoring_check`, and `failed_job_recovery` still return `JOB_TYPE_NOT_IMPLEMENTED` (Phase 4 scope).
- `model_metadata_collection` persists the snapshot/run and returns observed model ids/names in structured data, but does not mutate `ai_models` metadata rows (no automatic model metadata ingestion yet).
- `source_snapshot_creation` payload requires an existing `collectionRunId` FK (from the job contract); the job-start flow creates a new run for the attempt. Tests seed a terminal placeholder run.
- Rate limiter uses a fixed 1500 ms provider interval and per-worker provider concurrency from `WORKER_PROVIDER_LIMIT`; provider-specific intervals are not configured per provider.
- Result ingestion updates `ai_price_sources.last_fetched_at` only (consistent with inline `runCollection`); `last_content_hash` / `last_http_status` columns remain unused.
- DNS/IP validation runs before the request but the HTTP client resolves the hostname again, leaving a small DNS-rebinding TOCTOU window; allowlist remains the primary control.
- Worker result authenticity relies on the worker bearer credential + internal network boundary; results are not cryptographically signed at the payload level.
- Starting a new job attempt marks any existing running run for the same supplier/source as failed (`SUPERSEDED`); full stale-run recovery/timeout semantics arrive in Phase 4.

## 9. Remaining risks

- Worker result validation is strong (Zod schemas, forbidden publication fields, allowlist/URL/parser/clock/snapshot integrity checks) but a compromised worker credential could still submit valid-looking candidates for a configured official source; approval remains admin-only and candidates stay pending.
- Cross-worker rate limiter relies on shared Redis; if Redis is temporarily unavailable the limiter falls back to a local interval gate, so multi-worker spacing degrades during Redis outages (fetch will still proceed).
- Concurrent jobs for the same source are serialized by row locking during run creation; high concurrency across suppliers is bounded by pool `max: 3` and worker concurrency.
- Large real pages near the 2 MB cap can still be memory-heavy per request but are now hard-capped before full buffering.
- No provider-specific parser changes were made; if live provider HTML diverges from fixtures, adapters reuse the existing parsers and will report `PARSE_ERROR` rather than guessing prices (tested via malformed fixture).

## 10. Exact next steps (Phase 4 — wait for approval)

1. Implement `lib/jobs/scheduler.ts` syncing active `ai_price_sources` (`fetch_interval_seconds`) into repeatable/delayed `scheduled_collection` jobs with deterministic ids/dedup/resync.
2. Implement Phase 4 worker processors: `scheduled_collection`, `price_change_detection`, `candidate_validation`, `failed_job_recovery`, `monitoring_check`.
3. Implement stale-run recovery / dead-letter handling and job retry/stalled recovery in control-plane services.
4. Extend review/monitoring integration (approval remains `reviewChangeCandidate`, the only publish path) and verify page changes never become verified price changes.
5. Add `phase4-monitoring.check.mjs` covering scheduled repeatables, duplicate job/result delivery, stale runs, worker crash/retry/stalled recovery, timeout/backoff, queue outage degradation, multi-worker single-source safety, and fixture end-to-end monitoring.
6. Run full regression suite (Phase 1–5 checks, tsc, worker build, next build), write `docs/PHASE4_*_REPORT.md`, then STOP and request approval before Phase 5.

No Phase 4 code has been written. Awaiting explicit approval to proceed.
