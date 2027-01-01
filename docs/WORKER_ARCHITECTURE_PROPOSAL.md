# Phase 0 — Worker Architecture Proposal

Target design following `API-Driver.md` §2–§13, grounded in the audit in `docs/WORKER_ARCHITECTURE_AUDIT.md`. This is a proposal only; nothing in this document has been implemented. All new dependencies, database migrations, and runtime components require explicit approval before implementation (Phase 1 onward).

## 1. Target topology

Four logical layers, two deployable processes plus PostgreSQL and Redis:

```
Browser / admin / API clients
            │ HTTPS
            ▼
┌─────────────────────────────────────────────┐
│ Layer A+B: Next.js Web App + Control Plane  │
│  - UI, auth, Stripe, dashboards, review UI  │
│  - /api/v1/admin/*  (admin session auth)    │
│  - /api/internal/workers/* (worker auth)    │
│  - job creation, status, retry, cancel      │
│  - result validation + persistence          │
│  - revalidatePath after persistence         │
└───────────────┬─────────────────┬───────────┘
                │ enqueue/consume │ read/write (small pool)
                ▼                 ▼
        ┌──────────────┐   ┌──────────────────┐
        │ Redis+BullMQ │   │  PostgreSQL      │
        │ queue/locks  │   │  system of record│
        └──────┬───────┘   └────────▲─────────┘
               │ jobs                │ results (HTTP)
       ┌───────┴────────┐            │
       │ Worker N       │────────────┘
       │ worker-1..N    │  fetch provider pages (allowlisted)
       └───────┬────────┘
               ▼
       Provider official pricing pages
```

- **Layer A (Web)** only renders UI, handles auth/subscriptions, submits requests, and polls/displays status. It never fetches provider pages, never runs parsers, never loops monitoring, never waits for collection completion.
- **Layer B (Control Plane)** is implemented as Next.js route handlers in the existing app (per `API-Driver.md` §2 "Use the existing Next.js backend infrastructure if appropriate"). Audit found no concrete reason for a separate backend service: DB, auth, validation, and email infrastructure already live here, and collections are low-frequency (5 providers, interval default 24h). Splitting into a separate service would add deployment/auth/duplication cost without a current scaling need. This decision should be revisited only if control-plane request volume or isolation requirements change.
- **Layer C (Queue)**: Redis + BullMQ (preferred candidate in `API-Driver.md` §2). Requires approval to install `bullmq` and `ioredis` (exact versions to be pinned at install time; no upgrades of existing dependencies). PostgreSQL is **not** used as a polling queue.
- **Layer D (Workers)**: standalone Node.js process(es) under a new repo-root `worker/` directory (no monorepo migration). Multiple instances (`worker-1`, `worker-2`, …) with independent identities. Workers have no public HTTP server and no user/billing business logic.

Object storage (S3-compatible) is **not required initially**: raw snapshots are capped at 2 MB and already stored in `ai_price_snapshots.raw_content` with an existing unique index. If snapshot volume grows, raw HTML can later move to object storage with a metadata-only DB pointer; that is out of scope for initial phases (see `docs/DATABASE_IMPACT_ANALYSIS.md`).

## 2. Architectural decisions

| Decision | Choice | Rationale / constraints |
|---|---|---|
| Control plane location | Existing Next.js app, new route handlers under `app/api/...` | Reuses auth/DB/Zod; no separate service needed per audit; handlers must stay fast (DB + queue only, no outbound provider fetch) |
| Queue | Redis + BullMQ | Supports delayed/repeatable jobs, priorities, retries with backoff+jitter, timeouts, lock/lease, stalled-job recovery, DLQ; new dependencies need approval |
| Worker packaging | Repo-root `worker/` app with its own entry, config, env validation, logging, Dockerfile; reuses shared `lib/collection` parsers/fetcher/validation via relative imports | Avoids monorepo migration; single source of parser logic; no duplication |
| Worker runtime | Preferred: `tsx` to run TypeScript directly, or compile with existing `typescript` to `worker/dist` and run with plain `node` (both options documented in `MIGRATION_PLAN.md`; approval needed for `tsx` if chosen) | Repo already invokes `npx tsx` for db scripts but has no direct dependency; compiled-JS option needs no new dep beyond typescript already present |
| Worker internal API path | `/api/internal/workers/*` (register, heartbeat, results, failures), **not** `/api/v1/internal/*` | Avoids overlap with existing customer catch-all `app/api/v1/[...path]/route.ts` (see audit P12); worker APIs still live in Next.js and self-authenticate |
| Admin job/monitoring API path | `/api/v1/admin/collection-jobs*` and `/api/v1/admin/monitoring/*` as suggested by `API-Driver.md`, with explicit route-precedence tests against the catch-all, or fallback under `/api/intelligence/admin/*` if coexistence proves problematic | Existing admin API convention is `/api/intelligence/admin/*`; final choice requires verification in Phase 2 |
| Authentication | Admin job APIs: existing admin session (`requireAdminApi`); internal worker APIs: separate worker credentials (`WORKER_API_KEY` / DB credential records), never admin cookies or customer API keys | Strong service auth, rotation/revocation; see security doc |
| System of record | PostgreSQL remains the source of truth for runs, snapshots, candidates, prices, jobs, workers | Existing constraints and immutability triggers remain authoritative |
| Job payload size | Queue messages contain identifiers and small parameters only (job id, supplier/source/model ids, parser version hint, fixture flag hint); **never** HTML or raw content | Per `API-Driver.md` §2 Layer C |
| Snapshot transport | Worker fetches + parses, submits bounded structured result **and** the bounded raw page (≤ 2 MB) to `/api/internal/workers/results`; control plane validates and persists `ai_price_snapshots` + candidates | Preserves validation-before-persistence and existing snapshot table; request body limit must accommodate ~2 MB + overhead (e.g. 4 MB with explicit guard) |
| Publishing authority | Workers can never write `ai_price_versions`, `ai_price_conditions`, `ai_change_candidates.status`, or `review_logs`; they only submit parsed candidates; candidates remain `pending` until admin approval | Preserves existing human review gate and immutability |
| Fixture mode | Worker supports `COLLECTION_FIXTURE_DIR` only for explicit test/CI runs; never exposed to user input; production default off | Reuses `fixtures/collection/*` and existing parser tests |
| Scheduling | BullMQ repeatable/delayed `scheduled_collection` jobs per active `ai_price_source`, driven by `fetch_interval_seconds`; deterministic job IDs per source; control plane syncs schedules when sources change | Centralized shared schedule; watchlists never create crawls |

## 3. Typed job system

### 3.1 Job envelope (`collection_jobs` + BullMQ payload)

Required fields per `API-Driver.md` §3: `job_id`, `job_type`, `provider_id` (maps to `ai_suppliers.id`; slug retained in payload), `model_id?`, `source_page_id?` (maps to `ai_price_sources.id`), `priority`, `payload`, `created_at`, `scheduled_at`, `attempt_count`, `status`, `timeout`, `idempotency_key`. Additional operational fields: `max_attempts`, `bull_job_id`, `collection_run_id?`, `worker_id?`, `started_at`, `finished_at`, `error_code`, `error_message`, `created_by_user_id?`.

All contracts are Zod schemas in a shared module (e.g. `lib/jobs/contracts.ts`) with explicit TypeScript types; no unrestricted `any`.

### 3.2 Job types and payloads

| Job type | Purpose | Payload (Zod-validated, identifiers only) | Result |
|---|---|---|---|
| `provider_page_collection` | Fetch one official page and produce raw snapshot metadata | `{ supplierSlug, sourceId, url? (from DB only), fixtureDir? (server-only), collectionRunId? }` | `{ sourceUrl, finalUrl, httpStatus, contentType, contentHash, byteSize, fetchedAt, rawContent? }` |
| `provider_price_collection` | Full price collection for one source: page collection → parse → candidate extraction | `{ supplierSlug, sourceId, collectionRunId?, parserVersionHint? }` | `{ parserName, parserVersion, contentHash, candidates[] }` validated by `parsedCandidateSchema` |
| `model_metadata_collection` | Extract model metadata (IDs/names/context window when present in source) | `{ supplierSlug, sourceId, collectionRunId? }` | `{ models: [{ rawModelId, rawModelName?, contextWindow? }] }` (no invented values) |
| `price_change_detection` | Compare a parsed result against latest applicable verified price | `{ supplierSlug, sourceId, snapshotId, collectionRunId, candidates[] }` | `{ changes: [{ rawModelId, changeType, currentVersionId?, candidateHash }] }` |
| `source_snapshot_creation` | Persist/record an immutable snapshot for a fetch result (idempotent per run + hash) | `{ sourceId, collectionRunId, snapshot: { contentHash, rawContent, contentType, httpStatus, byteSize, fetchedAt, parserName, parserVersion } }` | `{ snapshotId, created/duplicate }` |
| `candidate_validation` | Server-side validation/normalization of parsed candidates before candidate persistence | `{ supplierSlug, sourceId, snapshotId, collectionRunId, candidates[] }` | `{ valid: [...], invalid: [{ index, errors }] }`; candidates never auto-approved |
| `manual_collection` | Admin-triggered collection orchestration | `{ supplierSlug, sourceId?, triggeredByUserId, requestId? }` | Enqueues/coordinates `provider_price_collection` (or pipeline) + run linkage |
| `scheduled_collection` | Scheduled collection trigger for a source | `{ supplierSlug, sourceId, scheduledAt }` | Enqueues collection pipeline; skips if a run is already active |
| `monitoring_check` | Periodic health monitor: stale jobs, worker heartbeats, source schedule due checks | `{}` (repeatable) | Summary + triggers `failed_job_recovery` if needed |
| `failed_job_recovery` | Detect stalled/expired/abandoned jobs and stale `running` runs; recover or fail them | `{ scope?: 'stalled' | 'stale_runs' | 'all' }` | `{ recovered, failed, staleRunsClosed }` |

Design constraint: pipeline semantics for a single collection must remain equivalent to current `runCollection`. The worker may execute one composite `provider_price_collection` job that internally performs fetch (with robots/rate limits), hashing, parsing, and normalization; it submits snapshot + candidates to the control plane, which performs validation, dedup, current-price comparison, candidate insertion, and run completion. The finer-grained job types above are supported contracts and are used for staged work / recovery / validation where useful; no provider prices are stored or published by workers.

### 3.3 Lifecycle, retries, priority, idempotency

- Statuses: `queued → active → completed | failed | cancelled | dead_letter` (job table mirrors BullMQ state), with `attempt_count` incremented per attempt.
- Queue: BullMQ with Redis; per-job `timeout` (e.g. fetch ≤ 30 s total, parser ≤ 5 s, job default 60 s), `attempts` (default 3 with exponential backoff + jitter: base 2 s, factor 2, max 60 s, jitter 0–30 %), priority levels (`high=1` manual admin, `normal=5` scheduled, `low=9` metadata/validation; exact integer mapping defined in contracts).
- Idempotency: every job has a deterministic `idempotency_key` (e.g. `manual:<requestId>`, `source:<sourceId>:price:<scheduledBucket>`, `run:<runId>:snapshot:<contentHash>`), enforced by a DB unique index and BullMQ `jobId` where safe. Duplicate enqueue returns the existing job instead of creating a new one. Results are persisted in DB transactions guarded by existing uniqueness constraints (`ai_price_snapshots_run_hash_unique`, `ai_change_candidates_pending_hash_unique`, `ai_collection_runs_active_unique`), making at-least-once delivery idempotent.
- Stalled jobs: BullMQ lock duration + stalled interval; `failed_job_recovery` plus a repeatable `monitoring_check` closes stale `ai_collection_runs(status='running')` rows older than their lease/timeout so the partial unique index cannot block a source forever.
- Dead letter: after `max_attempts`, job marked `dead_letter` in DB (never silently dropped); admin can inspect and retry (new attempt with preserved history) or cancel.
- Cancellation: admin cancel removes waiting/delayed BullMQ job and marks DB job `cancelled`; an active job cannot be forcibly aborted immediately and will be resolved via cooperative cancellation flag/timeout.
- Graceful decomposition: queue outage must not crash the website; enqueue attempts are bounded with Redis connect timeout and return a clear 503 `QUEUE_UNAVAILABLE` (never fake success). Workers shut down on SIGTERM/SIGINT: stop accepting new jobs, wait up to `WORKER_SHUTDOWN_TIMEOUT` for active jobs, mark instance `draining` then `offline`.

## 4. Provider adapter architecture

Refactor the existing parser registry (`lib/collection/parsers/index.ts`) into an isolated adapter layer, preserving the single-source parser implementations and fixture coverage:

```
ProviderAdapter {
  providerSlug: CollectionSupplierSlug;
  collectPricing(ctx): Promise<RawPageResult[]>;       // uses shared allowlisted fetcher
  collectModels(ctx): Promise<RawModelInfo[]>;
  collectSourcePage(ctx): Promise<RawPageResult>;
  parsePricing(raw, ctx): ParserResult;                 // delegates to existing parser
  parseModelMetadata(raw, ctx): RawModelInfo[];
  normalizeResult(parsed): NormalizedCollectionResult;  // canonical ordering, hashing
  validateResult(result): ValidationOutcome;            // schema + provider/url/unit checks
}
```

- Initial adapters: OpenAI, Anthropic, Google Gemini, DeepSeek, Mistral — reusing `lib/collection/parsers/{openai,anthropic,google-gemini,deepseek,mistral,shared}.ts` and `fetcher.ts`. Existing logic is not duplicated; adapters wrap it and add metadata collection/normalization/validation hooks.
- Adapter layer is independent of BullMQ and Next.js; both web test scripts and worker import it.
- Billing units supported by existing domain (`RATE_TYPES` in `lib/pricing/domain.ts`, validation in `lib/collection/validation.ts`): input/output/cached input/cache write tokens, image/audio/video/characters/requests/GPU seconds/other; token rates require `billingUnit='token'`; non-token units never coerced into token pricing.
- Conditions preserved as structured `PricingCondition[]` and included in `candidateHashOf` / `conditionsDigest`; missing values remain absent/null, never zero or invented.
- Result validation in worker is advisory; control plane re-validates with `parsedCandidateSchema`, URL allowlist, currency/numeric format, provider/model identity, timestamp freshness/parser version before persistence (see security doc).

## 5. Worker process design

Entry point: `worker/src/index.ts` (or `worker/index.ts`), plus `worker/config.ts` (Zod env validation), `worker/logger.ts` (structured JSON logs), `worker/registry.ts` (register/heartbeat HTTP client), `worker/processors/*` per job type.

Environment (placeholders added to `.env.example` only, no secrets committed):

| Variable | Purpose | Notes |
|---|---|---|
| `WORKER_ID` | Unique instance identity (e.g. `worker-1`, or generated `hostname-pid-<rand>` if unset) | Independent identity per instance |
| `WORKER_CONCURRENCY` | Max concurrent jobs per process (default 2–4) | Bounded; validated integer |
| `WORKER_PROVIDER_LIMIT` | Max concurrent jobs per provider per worker/global (default 1–2) | Enforced via BullMQ worker limiter / Redis lock |
| `WORKER_POLL_INTERVAL` | Poll/heartbeat cadence (default e.g. 5000 ms) | Used for heartbeat/health reporting |
| `WORKER_SHUTDOWN_TIMEOUT` | Grace period for graceful shutdown (default e.g. 30000 ms) | Signal handling |
| `REDIS_URL` | Redis connection | Required for queue; validated |
| `DATABASE_URL` (or reuse `POSTGRES_URL`) | Worker DB access if needed for schedule/config reads only | Recommend `POSTGRES_URL` alias `DATABASE_URL` for consistency; bounded pool `WORKER_DB_POOL_MAX` |
| `INTERNAL_API_URL` | Control-plane base URL for register/heartbeat/results/failures | Local default `http://localhost:3000` |
| `WORKER_API_KEY` | Worker service credential sent to internal endpoints | Rotatable; never exposed to browser; hashed lookup in DB |
| `COLLECTION_FIXTURE_DIR` | Optional deterministic offline fixture directory (tests only) | Existing convention |

Worker flow: connect queue → register identity/capabilities (`POST /api/internal/workers/register`) → start heartbeat interval (`POST /api/internal/workers/heartbeat` with active job count/status) → process jobs via BullMQ Worker with configured concurrency and provider limiter → on each result POST structured result to control plane (`POST /api/internal/workers/results`) and on terminal failure `POST /api/internal/workers/failures` → handle SIGTERM/SIGINT gracefully → update status offline.

Logging: JSON lines with `workerId`, `jobId`, `jobType`, `provider`, `attempt`, `durationMs`, `status`; secrets/headers/raw page bodies never logged.

Health: worker exposes no HTTP port (per API-Driver §2 Layer D); health is observed by the control plane through heartbeat rows and job activity (`worker_instances.status`, `last_heartbeat_at`).

## 6. Control-plane API

Envelope conventions stay consistent with existing intelligence APIs: `{ data }` on success, `{ error: { code, message } }` on failure (`lib/intelligence/http.ts`). New endpoints require explicit auth and request-size/rate limits. Final path prefix to be confirmed in Phase 2 (see decision table).

### 6.1 Admin collection jobs (admin session auth)

| Method & path | Purpose |
|---|---|
| `POST /api/v1/admin/collection-jobs` | Create job(s): body `{ jobType, supplierSlug, sourceId?, modelId?, priority?, scheduledAt?, payload? }`; validates Zod, resolves supplier/source, enforces active-run dedup/idempotency, enqueues BullMQ job, writes `collection_jobs`; returns `202` with job id/status (never waits for fetch) |
| `GET /api/v1/admin/collection-jobs` | List/filter by status/type/provider/time, pagination |
| `GET /api/v1/admin/collection-jobs/:id` | Job detail + attempts/logs |
| `POST /api/v1/admin/collection-jobs/:id/retry` | Re-enqueue failed/dead-letter/cancelled job (admin) |
| `POST /api/v1/admin/collection-jobs/:id/cancel` | Cancel queued/delayed job (admin) |

### 6.2 Internal worker communication (worker credential auth only)

| Method & path | Purpose |
|---|---|
| `POST /api/internal/workers/register` | Register/update worker identity, capabilities, concurrency, version; returns worker id/status |
| `POST /api/internal/workers/heartbeat` | Update `last_heartbeat_at`, active job count, status (`active`/`draining`); detect offline after timeout |
| `POST /api/internal/workers/results` | Submit structured result: `{ job_id, worker_id, provider_slug, source_url, collected_at, http_status, content_hash, parser_version, structured_data, validation_status, error? }` plus bounded raw snapshot payload where applicable; control plane validates schema/URL/provider/currency/numeric/timestamp/parser version, persists idempotently, completes run/candidates, triggers revalidation and notification jobs |
| `POST /api/internal/workers/failures` | Report terminal failure/attempt failure with error code/message/attempt; updates job attempt state, may transition to `dead_letter` and close run |

### 6.3 Monitoring (admin auth)

`GET /api/v1/admin/monitoring/overview` (totals/rates: active/offline workers, active/pending/completed/failed/stalled jobs, avg execution time, retry count, provider success rate, parser failure rate, validation failure rate, notification delivery success rate), `GET /api/v1/admin/monitoring/providers`, `GET /api/v1/admin/monitoring/workers`, `GET /api/v1/admin/monitoring/failed-jobs`. These read from DB tables/aggregates; no secrets or internal network details returned.

### 6.4 Existing admin trigger compatibility

`POST /api/intelligence/admin/collection-runs` and `triggerCollectionAction` currently run collection inline. During migration, add a `COLLECTION_EXECUTION_MODE=inline|queued` switch: inline remains default until the queue/worker pipeline is verified (Phase 3/4), then default switches to queued and the route returns `202` with job id while keeping GET list/overview compatible. The monitoring page form will submit and show job status, not block. Final removal of inline mode requires approval.

## 7. Monitoring schedules, watchlists, notifications

- **Centralized schedule**: `ai_price_sources.fetch_interval_seconds` becomes the single schedule source. Control plane (or a scheduler routine inside worker using Redis leader lock) registers BullMQ repeatable/delayed jobs per active source with deterministic job ids. Changes to sources resync schedules. No per-user crawler; `price_monitors` only determines notifications.
- **Collection result processing**: after snapshot/candidate persistence, control plane updates run status (`completed/failed/skipped`), `last_fetched_at`, and calls `revalidatePath` (Next.js context). Candidate approval remains an admin-only synchronous DB transaction (fast) and is the only path that publishes a collected price.
- **Price change workflow**: fetched → parsed → validation_pending → review_pending (pending candidate) → approved → published → historical (when superseded); rejected terminal. Page content hash difference alone creates no notification; only verified published price changes trigger alerts. Existing state distinguishes `contentChanged` vs parsed price comparison vs candidate approval.
- **Notifications**: centralize in control plane after publish: check entitlement (`priceAlerts`), deduplicate events by unique `(price_version_id, monitor_id)`, create in-app event + email notification jobs in a notification queue/delivery table, send via a notification worker or control-plane job processor, track status (`queued|sent|failed|skipped`). `reviewChangeCandidate` approval path must also enqueue alerts (closing audit gap P8). User watchlists keep existing plan limits (`priceMonitors`: 0/10/100 for Free/Plus/Pro; team sharing; csv etc. unchanged).
- **Notification dedup**: DB unique constraint prevents duplicate in-app events and duplicate deliveries per event/channel; email short-window duplicate check remains as a secondary guard.

## 8. Reliability and graceful degradation

- Website read paths (public pages, pricing DB, dashboards) depend only on PostgreSQL, never on Redis/workers.
- Redis/queue client initialized lazily with short connect/command timeouts; failures are caught; job creation returns explicit `503 QUEUE_UNAVAILABLE` (or admin error) and never reports success; no crash on Redis outage.
- Worker outage: queued jobs remain in Redis/DB until workers return or recovery marks stale runs failed; website unaffected.
- Retry storm prevention: bounded attempts, exponential backoff + jitter, per-provider concurrency/rate limits, duplicate idempotency keys.
- DB pools bounded: web `max: 3` unchanged; each worker pool sized explicitly via `WORKER_DB_POOL_MAX` (default small, e.g. 2) and total connection budget documented.
- Timeouts on fetch/parse/db operations; response size guard; queue job timeout/lock duration; graceful shutdown.

## 9. Observability and admin dashboard (Phase 6 UI)

Metrics required by `API-Driver.md` §12: active workers, offline workers, heartbeat age, active/pending/completed/failed/stalled jobs, average job duration, retries, provider collection success rate, parser failure rate, price validation failure rate, notification delivery success rate. UI additions: workers overview, queue/job overview, job detail with attempts/logs, failed jobs list with retry/cancel, provider collection history, review queue (already exists). UI never displays secrets or internal network details; admin labels added to both `lib/locales/en.json` and `zh.json` per project convention.

## 10. Testing strategy

Per `API-Driver.md` §14, tests are added incrementally and reported per phase:

| Test area | Phase | Approach |
|---|---|---|
| Job creation/validation/submission | 2 | Node check script exercising admin APIs (admin JWT pattern from existing `phase5-integration.check.mjs`) + direct DB assertions, cleaning up rows |
| Multiple concurrent workers | 1, 3 | Integration test spawning worker-1/worker-2/worker-3 against local Redis; verify parallel processing, distinct identities, no duplicate records |
| Worker heartbeat / crash recovery / stale run recovery / job timeout | 1, 4 | Kill worker mid-job; verify job re-queued/stalled recovery, heartbeat marked offline after threshold, stale `running` run closed |
| Retry behavior / duplicate delivery / idempotent result ingestion | 1, 2, 4 | Force failures, simulate duplicate `results` POSTs, assert single snapshot/candidate/price version |
| Provider rate limiting | 3 | Worker limiter + shared per-host interval test with concurrent workers hitting fixture/mock host |
| Parser failure / invalid price data | 3 | Existing fixtures (`openai-malformed.html`, `openai-page-changed.html`, `openai-price-changed.html`) + invalid schema payloads rejected by control plane |
| Price history versioning / review / notification dedup | 4, 5 | Approve candidate → version append-only + effective_to closure; page-hash-only change creates no verified alert; duplicate publish/retry creates one alert event per monitor |
| Worker auth / unauthorized result submission | 2, 5 | Missing/invalid/revoked token → 401/403; worker payload attempting to publish/modify verified fields rejected; admin-only review preserved |
| Queue outage / DB connection failure | 2, 4 | Stop Redis / simulate DB error; website pages still 200 from DB; job creation returns clear error, no false success; worker reconnect behavior |
| Legacy regression | every phase | `tsc --noEmit`, `next build`, `i18n.check.mjs`, `phase5-parsers.check.mjs`, `phase5-integration.check.mjs`, `phase6-entitlements.check.mjs` (38 checks), plus new `phase*-worker.check.mjs` scripts; fixture mode for deterministic runs |

Test evidence requirement: every implemented function claims completion only after executing the corresponding check; tests that cannot run (e.g., missing Redis) must be reported explicitly with reasons.

## 11. Dependencies and infrastructure requiring approval

| Item | Purpose | Approval needed |
|---|---|---|
| `bullmq` (npm) | Queue with retries/backoff/delayed/repeatable jobs, lock, stalled recovery | Yes (AGENTS.md rule 1); install only after approval |
| `ioredis` (npm) | Redis client used by BullMQ/workers/control plane | Yes |
| `tsx` (dev, optional) | Run TypeScript worker directly; alternative is compiling with existing `typescript` to `worker/dist` | Yes if chosen; otherwise no new package |
| Redis server | Local/dev (e.g. Docker or native install) + production deployment | Yes — audit found no local Redis; needs decision (local install vs Docker Compose) |
| Migration `0013_worker_architecture.sql` (generated via `drizzle-kit generate --name=worker_architecture` then `migrate`) | New worker/job/credential/notification tables and indexes | Yes |
| `.env.example` additions (`REDIS_URL`, `WORKER_*`, `WORKER_API_KEY`, `INTERNAL_API_URL`, `COLLECTION_FIXTURE_DIR`, `COLLECTION_EXECUTION_MODE`) | Configuration documentation with placeholders only | Included in implementation phase after approval |
| Docker assets (Dockerfile, docker-compose example) | Phase 7 deployment deliverables | Yes at Phase 7 |

No framework version upgrades or downgrades are proposed.

## 12. Known limitations and remaining risks

- Redis is a new infrastructure dependency on Windows development; local setup and CI availability must be confirmed.
- Worker TypeScript execution approach (tsx vs compiled JS) affects build tooling and CI; decide before Phase 1.
- Proposal to serve worker result+snapshot (≤ 2 MB) over HTTP requires request-body limits and parsing care; alternative direct-DB snapshot write would blur trust boundary and is not recommended.
- Existing `ai_price_snapshots` immutability trigger forbids DELETE; retention/archiving of old raw snapshots requires a future explicit migration decision.
- Endpoint coexistence of `/api/v1/admin/*` with catch-all `/api/v1/[...path]` must be verified in Phase 2; fallback to `/api/intelligence/admin/*` or `/api/internal/...` is available.
- Notification delivery worker boundary (no user-facing logic in workers) needs an approved design: entitlement/template selection stays in control plane, delivery can be a worker or control-plane job.
- Existing phase3/phase4/phase2 historical test data noise is unrelated; new tests should create and clean their own rows.
- This document contains no implementation; Phase 1 starts only after explicit approval of the dependency, Redis, migration, and runtime decisions listed in §11 and `docs/MIGRATION_PLAN.md` §9.
