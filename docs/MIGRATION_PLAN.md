# Phase 0 — Migration Plan (API + Distributed Worker Architecture)

Phased migration plan following `API-Driver.md` §15–§17, based on `docs/WORKER_ARCHITECTURE_AUDIT.md`, `docs/WORKER_ARCHITECTURE_PROPOSAL.md`, `docs/DATABASE_IMPACT_ANALYSIS.md`, and `docs/SECURITY_IMPACT_ANALYSIS.md`.

Ground rules for every phase:

- Stop and wait for explicit user approval after each phase; report files created/modified, architectural decisions, DB changes, dependency changes, tests executed/results, known limitations, remaining risks, exact next steps (`API-Driver.md` §17).
- Preserve existing authentication, teams, Stripe/billing, plans, i18n, admin panel, and public pages.
- No dependency installation/upgrade/downgrade without prior approval naming package and versions (`AGENTS.md` rule 1).
- No schema changes without a generated migration; no edits to existing migrations `0000`–`0012`.
- No real secrets committed; `.env.example` placeholders only; all files within the project directory; no global configuration changes.
- Existing invariants preserved: pending-only collection candidates, admin-only publication, immutable price history, `NUMERIC` money, official domain allowlist/SSRF controls, robots/rate limits, fixture mode server-only, no invented prices.
- Existing check scripts must keep passing (with any contract-change updates explicitly documented/approved).

## 1. Phase overview

| Phase | Goal | Key deliverable | Approval gate |
|---|---|---|---|
| 0 | Architecture audit | This document set (5 docs); no code/schema/deps | **Awaiting approval** |
| 1 | Queue and worker foundation | Redis + BullMQ, typed job contracts, `worker/` app, registration, heartbeat, logging, graceful shutdown, health, simple test job, multi-worker integration test | After test report |
| 2 | Control Plane API | Job create/list/detail/retry/cancel, internal worker auth + result/failure submission + validation, monitoring overview | After API/worker tests |
| 3 | Provider collection adapters | Migrate collection logic into 5 provider adapters in worker (reuse existing parsers/fetcher, no duplication) | After per-adapter tests |
| 4 | Price monitoring and validation | Scheduled collection from `fetch_interval_seconds`, snapshots, hashing, change detection, candidates, review workflow, historical versioning, recovery | After end-to-end tests |
| 5 | Watchlists and notifications | Model watchlists (no duplicate crawling), entitlement limits, preferences, in-app notifications, email queue/status, dedup; fix missing alert trigger on review approval | After tests |
| 6 | Admin dashboard | Worker management, queue/job management, collection logs, failures, monitoring metrics, review queue UI + i18n | After UI/API tests |
| 7 | Production deployment | Dockerfile(s), docker-compose example, env config, migrations, Redis docs, backup/recovery, monitoring/alerting, readiness checklist | Do not deploy without explicit approval |

Phase 0 status: **complete, read-only**. No application code, database schema, dependency, or configuration was modified. `git status` shows only untracked `API-Driver.md` plus the five new `docs/WORKER_ARCHITECTURE_*.md` / `docs/DATABASE_IMPACT_ANALYSIS.md` / `docs/SECURITY_IMPACT_ANALYSIS.md` / `docs/MIGRATION_PLAN.md`.

## 2. Current → target mapping

| Component | Current | Target | Phase |
|---|---|---|---|
| Collection trigger (UI) | Server Action runs `runCollection` inline | Submits job via admin API; UI shows job status; no blocking | 2, 6 |
| Collection trigger (API) | `POST /api/intelligence/admin/collection-runs` blocks and returns run result | Enqueues job, returns `202` + job id (feature-flagged transition) | 2/4 |
| Fetch + parse | In Next.js process (`lib/collection/service.ts`, `fetcher.ts`, `parsers`) | Worker process reusing shared fetcher/parsers through `ProviderAdapter` | 1–3 |
| Scheduler | None (`fetch_interval_seconds` unused) | BullMQ repeatable/delayed `scheduled_collection` per active source | 4 |
| Candidate persistence | Inserted directly by `runCollection` | Control plane validates worker result and inserts pending candidates idempotently | 2–4 |
| Review/approval | Admin transaction in Next.js | Unchanged (stays admin-only control-plane transaction); triggers notification job after publish | 4, 5 |
| Price alerts | Inline in `createPrice`/`publishPriceChange`; no dedup; not called on review approval | Hybrid: synchronous/inline integration remains compatible, delivery moved to notification queue + delivery tracking; review approval triggers alerts | 5 |
| Monitoring UI | `/admin/monitoring` lists runs/snapshots; manual trigger form | Add workers/queue/jobs/failures/retry/cancel/metrics; keep runs/snapshots/review queue | 6 |
| DB | `ai_*` tables + `price_monitors`/`price_alert_events` | Add `collection_jobs`, `collection_job_logs`, `worker_instances`, `worker_heartbeats`, `worker_credentials` (0013); alert dedup/deliveries in Phase 5 | 1, 5 |
| Deployment | Single Next.js process | Next.js process + N worker processes + Redis + PostgreSQL; Docker assets in Phase 7 | 1, 7 |

## 3. Detailed phase plans

### Phase 1 — Queue and Worker Foundation (next phase, pending approval)

Goal: prove queue + multi-worker infrastructure with a simple test job; do **not** implement provider parsers yet.

Planned files (created):
- `lib/jobs/contracts.ts` — typed job envelope, 10 job types, Zod payload/result schemas, priority/timeouts/idempotency key helpers.
- `lib/jobs/queue.ts` — lazy BullMQ queue/client factory with connection timeout/error handling, job id mapping, dedup helper (no provider logic).
- `lib/jobs/worker-registry.ts` — control-plane functions for worker register/heartbeat upsert, offline detection, heartbeat history.
- `worker/` standalone app: `worker/src/index.ts` (entry + signal handling), `worker/src/config.ts` (Zod env validation), `worker/src/logger.ts`, `worker/src/queue.ts` (BullMQ Worker with concurrency/provider limiter), `worker/src/heartbeat.ts`, `worker/src/processors/test-job.ts` (or `worker/README.md`), `worker/package.json` or root script integration, `worker/tsconfig.json` depending on approved runtime option.
- `lib/db/migrations/0013_worker_architecture.sql` (generated) + Drizzle schema updates in `lib/db/intelligence-schema.ts` for `collection_jobs`, `collection_job_logs`, `worker_instances`, `worker_heartbeats`, `worker_credentials`.
- Check script: `lib/jobs/phase1-worker-infra.check.mjs` (or `worker/phase1...check.mjs`) — submits test jobs, starts multiple worker instances (`worker-1`, `worker-2`, `worker-3`), asserts concurrent processing, distinct identities, heartbeats recorded, graceful shutdown marks offline, simple health summary.

Planned files (modified):
- `package.json` — scripts for worker (`worker:dev`, `worker:start` or compiled variant) and approved dependencies; `.env.example` placeholders (`REDIS_URL`, `WORKER_*`, `WORKER_API_KEY`, `INTERNAL_API_URL`, `COLLECTION_FIXTURE_DIR`, `COLLECTION_EXECUTION_MODE` maybe deferred to Phase 2).
- Minimal internal endpoints may be added in Phase 1 for registration/heartbeat if needed to test worker identity (`/api/internal/workers/register|heartbeat`) with authentication stub/full auth using `worker_credentials`; or Phase 1 can validate registry via direct DB? `API-Driver.md` Phase 1 includes worker registration and basic health monitoring; implement minimal authenticated register/heartbeat now and extend with results/failures in Phase 2.
- `README.md` / docs note for local Redis + worker run instructions (with user approval for doc update scope).

DB changes: migration `0013` additive tables as specified in `DATABASE_IMPACT_ANALYSIS.md` §3 (job/worker/credential tables; notification tables deferred to Phase 5). No changes to existing tables beyond optional additions decided in approval.

Dependencies: `bullmq`, `ioredis` (exact versions pinned at install), optional `tsx` if chosen; Redis server must be available (decision below).

Tests/evidence: `tsc --noEmit`; `next build`; Phase 1 check script with 3 worker instances processing test jobs concurrently; heartbeat/offline/graceful shutdown assertions; unauthorized worker endpoint rejection (basic auth); existing regression scripts (`i18n`, `phase1-schema`, etc.) unaffected. Report any tests not runnable (e.g., Redis unavailable) with exact errors/stacks.

Exit criteria: test job succeeds with multiple workers; workers register/heartbeat/heartbeats observable; graceful shutdown works; queue outage does not crash Next app; no provider parsers implemented; wait for approval.

### Phase 2 — Control Plane API

Goal: job lifecycle APIs and worker result ingestion with strong auth/validation.

Planned files (created/modified):
- Admin API routes: `app/api/v1/admin/collection-jobs/route.ts` (POST/GET), `app/api/v1/admin/collection-jobs/[id]/route.ts` (GET), `.../[id]/retry/route.ts`, `.../[id]/cancel/route.ts`; `app/api/v1/admin/monitoring/{overview,providers,workers,failed-jobs}/route.ts` — or `/api/intelligence/admin/*` fallback depending on route-precedence verification. All use `requireAdminApi()`/`jsonOk`/`jsonError`.
- Internal worker API routes: `app/api/internal/workers/{register,heartbeat,results,failures}/route.ts` with worker credential verification (`lib/auth/worker-auth.ts` or `lib/jobs/worker-auth.ts`): hash lookup in `worker_credentials`, scopes, revoked/expired checks, timing-safe compare, request size limits, rate limiting.
- `lib/jobs/service.ts` — create/list/get/retry/cancel job, enqueue with idempotency, resolve supplier/source from DB, validate payloads, write `collection_job_logs`.
- `lib/jobs/ingest.ts` — validate worker result payload (`resultSubmissionSchema`), verify job/worker/provider/source/parser/timestamp/hash, transactional persistence hooks (snapshot/candidate/run updates finalized in Phase 4; in Phase 2 can persist validated test/job results in safe tables/run linkage), idempotent duplicate handling.
- `lib/jobs/queries.ts` — monitoring overview/worker/job stats queries.
- Feature flag `COLLECTION_EXECUTION_MODE` integrating existing admin trigger route/action: queued mode enqueues job and returns `202`/job id; inline mode preserved during transition. Update `components/collection/admin-forms.tsx` and monitoring page minimally to show job status if enabling queued mode, or keep flag `inline` default until Phase 4.

Modified: `app/api/intelligence/admin/collection-runs/route.ts`, `app/(admin)/admin/collection-actions.ts` (only behind approved mode switch), `lib/db/intelligence-schema.ts` if any small column additions needed (should be none beyond 0013), docs/env.

DB changes: none beyond 0013 unless result ingestion requires additional indexes/columns discovered during implementation (would require approval/new migration).

Dependencies: none new beyond Phase 1.

Tests/evidence: `phase2-worker-api.check.mjs` using admin JWT pattern from `phase5-integration.check.mjs`: create/list/detail/retry/cancel jobs; worker register/heartbeat/results/failures with valid token; unauthorized/missing/revoked token rejected; admin cookie cannot submit worker results; worker token cannot access admin APIs; Zod invalid payloads rejected; duplicate result POST idempotent; queue outage returns clear 503; route precedence regression for existing `/api/v1/[...path]` customer API (`phase6-entitlements` R7/R8/R9 or targeted checks). Clean up created rows.

Exit criteria: API + worker communication verified with evidence; existing customer/admin APIs unchanged; wait for approval.

### Phase 3 — Provider Collection Adapters

Goal: move existing collection logic into independent provider adapters executed by workers; reuse existing parsers (no duplication); do not invent prices.

Planned files:
- `lib/collection/adapters/` (or `lib/providers/`): `types.ts` (`ProviderAdapter` interface), `openai.ts`, `anthropic.ts`, `google-gemini.ts`, `deepseek.ts`, `mistral.ts`, `index.ts` — wrap existing `ProviderParser` implementations and shared `fetcher.ts`; add `collectSourcePage`, `collectPricing`, `collectModels`/metadata extraction, `normalizeResult`, `validateResult`; no duplicate parsing rules.
- Harden `lib/collection/fetcher.ts`: stream/pre-check `Content-Length` + bounded response reading before buffering > 2 MB; optional DNS/IP validation using existing `undici`; keep allowlist/redirect/robots/timeout behavior; cross-worker rate limiter via Redis/BullMQ limiter (provider-specific concurrency/interval) — preserve 1.5 s/host behavior.
- Worker processors: `worker/src/processors/provider-price-collection.ts`, `provider-page-collection.ts`, `model-metadata-collection.ts`, `source-snapshot-creation.ts` (submit structured result + bounded raw snapshot to control plane; no direct price publishing).
- Control-plane ingestion updates: persist snapshot + candidate validation + candidate creation (pending only) + run lifecycle updates for collection jobs; move/refactor `runCollection` logic into service functions reusable by ingestion (keep legacy `runCollection` wrapper working for inline mode/tests until approved removal); ensure run completion `revalidatePath` happens in Next context.
- Fixture support for worker tests (`COLLECTION_FIXTURE_DIR`), using existing `fixtures/collection/*.html`.

DB changes: none beyond 0013 (existing `ai_*` tables reused); if worker result persistence needs small columns, propose migration with approval.

Tests/evidence: `phase5-parsers.check.mjs` must still pass (parser logic unchanged); new per-adapter unit checks (`phase3-adapters.check.mjs`): each adapter against its fixture produces same candidates as current parser tests; invalid/malformed fixture (`openai-malformed.html`) fails safely; page-changed/price-changed fixtures distinguish content hash change vs price change; cross-worker rate limiter test; SSRF/allowlist/redirect/robots tests; oversized response test (no >2 MB buffering); worker result with forged provider/URL/parser rejected by control plane; existing `phase5-integration.check.mjs` behavior maintained or updated with approval depending on mode default.

Exit criteria: all five adapters verified individually through worker→control-plane flow; no parser logic duplicated; no prices invented; wait for approval.

### Phase 4 — Price Monitoring and Validation

Goal: recurring shared-schedule monitoring, snapshots, change detection, candidate creation/review/history end-to-end, with page changes never automatically verified.

Planned files:
- `lib/jobs/scheduler.ts` — sync active `ai_price_sources` with `fetch_interval_seconds` into BullMQ repeatable/delayed `scheduled_collection` jobs (deterministic ids, dedup, resync on source create/update/deactivate); triggered from control-plane startup/on source mutations and/or `monitoring_check` repeatable job.
- Worker processors: `scheduled-collection.ts`, `price-change-detection.ts`, `candidate-validation.ts`, `failed-job-recovery.ts`, `monitoring-check.ts`; recovery closes stale `running` runs (> timeout/lease) so partial unique index cannot deadlock a source; dead-letter handling.
- Control-plane: result validation/ingestion integrated with `ai_change_candidates` pending dedup/current-price comparison (reusing `lib/collection/service.ts` business rules and `lib/collection/validation.ts`), run completion/failure updates, `last_fetched_at` updates, `revalidatePath` in Next context; stale-run recovery in `lib/jobs/service.ts`; admin review/approval remains `reviewChangeCandidate` (unchanged behavior, now the only publish path).
- Monitoring UI minimal addition for scheduled/job status if needed (full dashboard Phase 6).

DB changes: none required beyond 0013; possibly additional index for job recovery/stale-run queries determined during implementation (migration with approval).

Tests/evidence: scheduled repeatable job generation and source resync; page-hash-only change creates no price change/notification; parsed price change creates one pending candidate per hash; duplicate result/job delivery creates single snapshot/candidate; approve → new version + close previous `effective_to` + immutable history (verify DB triggers still block overwrite/delete); reject → no price change; stale run recovery; worker crash mid-job → job retried/stalled recovery and stale run closed; timeout + retry backoff+jitter behavior; queue outage graceful degradation; multi-worker collection run on same source does not violate active unique index or duplicate candidates; fixture end-to-end test (`phase4-monitoring.check.mjs`).

Exit criteria: end-to-end collection/monitoring through queue/workers with human review enforced and recovery verified; wait for approval.

### Phase 5 — Watchlists and Notifications

Goal: user watchlists determine subscriptions only (no per-user crawling), notifications queued/deduplicated with delivery status; close audit gaps P8/P9.

Planned files:
- DB migration `0014_notifications.sql` (generated): partial unique index `price_alert_events_version_monitor_unique` on (`price_version_id`, `monitor_id`); `notification_deliveries` table as in `DATABASE_IMPACT_ANALYSIS.md` §3.6 (or extend existing conventions if user prefers; approval).
- Control-plane notification service: replace inline email sending in `lib/billing/alerts.ts` with: entitlement check → idempotent event insert (`ON CONFLICT DO NOTHING`) → create delivery rows → enqueue notification jobs (queue/deliveries) → keep existing in-app event summary; `reviewChangeCandidate` approval path calls alert dispatch after publish (fix P8); `createPrice`/`publishPriceChange` also use queue (with configurable inline fallback if queue down? Requirement: don't silently lose notifications; if queue unavailable, record failed/pending delivery row and retry or log clearly — decide detail with approval).
- Notification worker/processor: only sends prepared notification payloads via Resend/email service primitives; no entitlement/composition logic in worker (or if control plane processes queue job itself, keep worker free of Resend secrets). Update `email/service.ts` integration only as needed for delivery status/attempt logging; keep generic auth/billing emails unchanged behavior.
- Watchlists API: existing dashboard monitor actions remain; add/verify API endpoints matching proposal (`/api/v1/watchlists` optional if required by API-Driver §10; implement only if not conflicting with existing functionality — existing UI actions + entitlement limits already exist; document decision).
- Notification preferences (`emailEnabled`) already on `priceMonitors`; ensure dedup per delivery.

Tests/evidence: `phase5-notifications.check.mjs`: duplicate publish/retry creates one `price_alert_events` row per monitor and one delivery per recipient/channel; unverified/pending candidates trigger no notification; plan entitlement (Free no alerts, Plus/Pro yes, team sharing owners) verified; email failure recorded with status/attempts; monitor deactivate/delete stops future deliveries; review approval triggers alerts; existing `phase6-entitlements.check.mjs` 38 checks still pass.

Exit criteria: notification pipeline tested and deduplicated; wait for approval.

### Phase 6 — Admin Dashboard

Goal: full worker/queue/job monitoring and controls in admin UI.

Planned files:
- `app/(admin)/admin/monitoring/page.tsx` (or split pages/components): workers overview (active/offline/heartbeat age), queue/job overview (pending/active/completed/failed/stalled counts, avg duration, retries), job detail with attempts/logs, failed jobs list with retry/cancel actions, provider collection history, parser/validation/notification success rates, review queue link; polling/refresh strategy for status.
- Admin components: `components/collection/admin-forms.tsx` update trigger form to submit job and show job status/result separately; job action forms (retry/cancel); worker/job tables.
- New admin actions/routes as needed (`app/(admin)/admin/collection-actions.ts` additions) with `validatedActionWithAdmin`.
- i18n keys added to both `lib/locales/en.json` and `zh.json`; all labels consistent; no secrets or internal network details shown.
- Navigation entry updates if new sections added.

DB changes: none unless UI requires query indexes (migration with approval).

Tests/evidence: page access as admin vs non-admin; status rendering with seeded test jobs/workers; retry/cancel from UI updates DB/queue; i18n check (`node scripts/i18n.check.mjs` or existing check script), `tsc --noEmit`, `next build`; existing admin pages and `phase6-entitlements.check.mjs` still pass; UI does not expose worker tokens/Redis/DB secrets (HTML inspection test).

Exit criteria: admin can inspect health/failed jobs and operate retry/cancel; wait for approval.

### Phase 7 — Production Deployment

Goal: production-ready deployment artifacts and runbooks; **do not deploy or modify production infrastructure without explicit approval** (`API-Driver.md` §15).

Planned files:
- `Dockerfile` (Next.js web) and `worker/Dockerfile` (or multi-target Dockerfile) using existing Node 22/pnpm conventions; `.dockerignore`.
- `docker-compose.example.yml` (web, worker replicas/scale example, Redis, optional local PostgreSQL; no real secrets; env placeholders).
- Deployment docs: worker scaling (`worker-1..N`, `WORKER_CONCURRENCY`, provider limits), env configuration reference, database migration instructions, Redis deployment (auth/TLS), backup/recovery procedures (PostgreSQL + Redis persistence/queue durability notes), monitoring/alerting instructions, production readiness checklist.
- Worker health/ops: log rotation/structured logs, systemd/process manager alternative notes, TLS/reverse proxy notes for internal worker API and Redis.

Dependencies: none new (unless deployment base images/tools outside npm, no repo dependency changes).

Tests/evidence: build Docker images (if Docker available in environment; otherwise report inability with exact error/stack), run compose smoke test if possible, verify worker scaling behavior, run full regression checks; production readiness checklist evidence. Do not deploy.

Exit criteria: deployment artifacts and docs complete and locally validated where possible; wait for approval.

## 4. Dependencies and environment proposals

| Item | Type | Purpose | Status |
|---|---|---|---|
| `bullmq` | npm dependency | Queue: delays, repeatable, retries/backoff, priorities, locks, stalled recovery, DLQ | **Approval required**; exact latest stable version pinned at install |
| `ioredis` | npm dependency | Redis client for queue/shared rate limiting/worker connection | **Approval required**; exact version pinned |
| `tsx` (optional dev dependency) | npm devDependency | Direct TypeScript execution of `worker/`; alternative: compile with existing `typescript` to `worker/dist` and run with `node` | **Approval required if chosen** |
| Redis server | Infrastructure | Queue backend, shared rate limiting | **Decision + approval required** (no local Redis detected; local install vs Docker vs managed service) |
| `docker`/Docker Compose | Local tooling | Local Redis for dev/test and Phase 7 deployment artifacts | Confirm available/preferred; no repo dependency |

`.env.example` additions (placeholders only, no secrets):

```
# Queue / worker (new in Phase 1+)
REDIS_URL=redis://:change-me@localhost:6379/0
WORKER_API_KEY=
INTERNAL_API_URL=http://localhost:3000
WORKER_ID=
WORKER_CONCURRENCY=2
WORKER_PROVIDER_LIMIT=1
WORKER_POLL_INTERVAL=5000
WORKER_SHUTDOWN_TIMEOUT=30000
WORKER_DB_POOL_MAX=2
# Existing project uses POSTGRES_URL; workers may use POSTGRES_URL or DATABASE_URL alias
DATABASE_URL=postgresql://***
# Existing collection fixture mode (test only)
COLLECTION_FIXTURE_DIR=
# Transition switch (Phase 2-4): inline | queued
COLLECTION_EXECUTION_MODE=inline
```

No framework version upgrades/downgrades. No `db:push`.

## 5. Backward compatibility and cutover

1. **Phase 1–3**: keep existing inline collection path (`runCollection`, server action, `POST /api/intelligence/admin/collection-runs`) functioning so current admin UI and `phase5-integration.check.mjs` keep working while worker pipeline is built behind a flag (`COLLECTION_EXECUTION_MODE`, default `inline`).
2. **Phase 4**: verify worker pipeline against all existing tests/checks; then switch default to `queued` after explicit approval; existing admin API POST returns `202` with job id/status (contract change documented and UI updated to poll/display job status); inline path retained only as rollback switch until a later approved removal.
3. **Data compatibility**: additive migrations only; existing `ai_collection_runs`/snapshots/candidates/prices remain readable; existing rows lack `collection_jobs` links (nullable); `ai_collection_runs_active_unique` stays; recovery sweep reconciles stale `running` rows.
4. **Public pages**: unchanged; no dependency on Redis/workers; `revalidatePath` remains in control plane (after result persistence) so cache invalidation behaves as before.
5. **Tests**: existing check scripts (`phase5-parsers`, `phase5-integration`, `phase6-entitlements`, i18n, etc.) must pass at each phase; assertions that depend on synchronous POST (200 + run result) updated only when mode switch approved and documented.

## 6. Data migration and rollback strategy

- Each phase adds a migration generated via Drizzle from schema changes; review SQL before applying; apply to local `saas_starter` DB after approval. No data backfill required for additive tables.
- Rollback per phase in dev: revert code + manually drop newly added tables/objects (reverse dependency order) from a saved dev backup; never drop existing business tables or alter triggers. For production, use DB backup + forward-fix migrations; no destructive rollback scripts without approval.
- Transition switch `COLLECTION_EXECUTION_MODE=inline` provides immediate functional rollback from queued mode to existing synchronous collection without schema/data rollback.
- Queue durability: BullMQ/Redis persistence config documented in Phase 7; DB `collection_jobs`/`collection_job_logs` provide audit/retry basis even if Redis data is lost.

## 7. Test and verification approach

Existing conventions in this repo (validate in each phase):

- Typecheck: `node node_modules/typescript/bin/tsc --noEmit` (with Node 22.22.1 PATH configured on Windows).
- Build: `node node_modules/next/dist/bin/next build`.
- Existing check scripts (run with dev server where needed; follow existing env/fixture conventions): `lib/collection/phase5-parsers.check.mjs`, `lib/collection/phase5-integration.check.mjs`, `lib/billing/phase6-entitlements.check.mjs` (38 checks), `lib/db/phase1-schema.check.mjs`, i18n check, etc. Known historical failures unrelated to this migration are documented separately; new work must not introduce new failures.
- New phase check scripts (Node `.mjs` using real DB, admin JWT pattern from existing integration script, independent rows cleaned up after tests): `phase1-worker-infra`, `phase2-worker-api`, `phase3-adapters`, `phase4-monitoring`, `phase5-notifications`, `phase6-admin-ui`.
- Multi-worker integration tests require local Redis and spawned worker processes (distinct `WORKER_ID`s) with fixture mode (`COLLECTION_FIXTURE_DIR`) for deterministic provider pages.
- Map all 20 tests from `API-Driver.md` §14 to phases as in `docs/WORKER_ARCHITECTURE_PROPOSAL.md` §10; explicitly report any test not executed (e.g., Redis unavailable, Docker unavailable) with full error/stack per `AGENTS.md` rule 4.

## 8. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Redis dependency availability on Windows dev / CI | Decide local install vs Docker early; lazy connection with clear error; queue outage does not break site; test fixtures for worker logic where possible |
| Worker runtime/build complexity (TS, path aliases, shared `lib/` imports) | Choose tsx or compiled `worker/dist` with plain `node`; configure relative/shared imports early in Phase 1; verify build in CI-like command |
| Route conflict `/api/v1/admin/*` vs existing `/api/v1/[...path]` | Verify Next.js route precedence in Phase 2; fallback to `/api/intelligence/admin/*` and `/api/internal/workers/*`; regression tests for customer API auth/quota |
| Snapshot raw content over HTTP (≤2 MB) | Enforce request-size limit and stream checks; existing 2 MB cap; test oversized rejection; object storage deferred |
| Stale `running` runs blocking source | Recovery job closes stale runs; job lease/timeout; tests for crash recovery |
| Duplicate delivery / retry storms | Idempotency keys + DB unique constraints + bounded backoff/jitter + alert dedup index |
| Connection pool exhaustion with multiple workers | Explicit `WORKER_DB_POOL_MAX`, document budget, bounded job concurrency; `statement_timeout` consideration documented |
| Notification behavior change (review approval now alerts, queued delivery) | Test with plan entitlements; preserve dedup/short-window; feature flag not required for notifications but test suite (`phase6-entitlements`) must pass |
| Existing tests/seed noise (`.invalid` seed sources, 50 rows per table) | New tests create/clean own rows; avoid deleting existing test data; read-only audit noted noise |
| Local proxy behavior for Google endpoints | Worker env proxy configuration documented; allowlist/SSRF checks unaffected (proxy does not bypass validation) |
| Scope creep / phase skipping | Follow phases strictly; stop and request approval after each; no dependency/schema changes without approval |

## 9. Open decisions requiring user approval before Phase 1

1. **Queue dependencies**: approve installing `bullmq` and `ioredis` (versions pinned at install time; no existing dependency changes)?
2. **Redis**: how to run Redis for local development/testing (native Windows Redis-compatible server, Docker Compose Redis container, WSL, or existing remote Redis)? Provide `REDIS_URL` target; audit found no local Redis installed.
3. **Worker TypeScript runtime**: use `tsx` (add devDependency) or compile with existing `typescript` to `worker/dist` and run with `node`? Recommend compiling to plain JS with existing toolchain if avoiding new dependency; either requires approval if a new package is needed.
4. **Endpoint paths**: approve `/api/internal/workers/*` for worker endpoints (avoiding `/api/v1/[...path]` catch-all); confirm `/api/v1/admin/*` vs `/api/intelligence/admin/*` for new admin job/monitoring endpoints after Phase 2 precedence test.
5. **Migration `0013`** additive tables (`collection_jobs`, `collection_job_logs`, `worker_instances`, `worker_heartbeats`, `worker_credentials`) and deferral of notification tables to Phase 5; confirm `collection_jobs.id` numeric (`bigserial`) and heartbeat history table inclusion.
6. **Worker credential provisioning model**: confirm `worker_credentials` table + `WORKER_API_KEY` env token bootstrap/rotation flow; confirm admin UI/API doesn't need to manage worker keys (or specify if it must).
7. **Worker secret boundary**: confirm workers receive no Stripe/Resend/OAuth secrets and notification email composition/entitlement checks remain in control plane (delivery may be worker or control-plane job).
8. **Snapshot storage**: confirm raw HTML stays in PostgreSQL `ai_price_snapshots` (2 MB cap) for now; no object storage.
9. **Phase 1 scope**: confirm Phase 1 implements queue + worker infrastructure + minimal register/heartbeat + test job only, with existing inline collection untouched until Phase 4 cutover.
10. **Doc updates**: confirm updating `README.md`/`.env.example` allowed in Phase 1 (or keep docs changes within `docs/`).

## 10. Final acceptance mapping (`API-Driver.md` §17)

| Acceptance criterion | Delivered in |
|---|---|
| Web app operates independently of worker processes | Phases 2–4 (queued mode + graceful degradation) |
| Multiple workers run concurrently | Phase 1 (infra test) and Phases 3/4 (real jobs) |
| Workers added/removed without app code changes | Phase 1/7 (env-driven instances) |
| Jobs survive temporary worker failures | Phases 1/4 (BullMQ stalled recovery + recovery job) |
| Duplicate delivery creates no duplicate business records | Phases 2/4 (idempotency keys + DB unique constraints) |
| Provider rate limits respected | Phase 3 (shared limiter, provider concurrency) |
| Worker results validated before persistence | Phase 2/3 (Zod + identity/URL/parser checks) |
| Price history immutable | Preserved throughout; tested Phase 4 |
| Price change review enforced | Preserved; candidates pending until admin approval (Phases 3/4) |
| Watchlists do not duplicate collection workloads | Phase 4/5 (shared schedule; watchlists subscriptions only) |
| Queue failures do not prevent browsing existing data | Phase 1/2 (lazy client, clear errors, DB-only public reads) |
| Admins inspect worker health and failed jobs | Phase 6 UI + Phase 2 APIs |
| All implemented functionality has test evidence | Each phase check script + regression checks |

## 11. Exact next step

Phase 0 stops here. No further code will be written until the user explicitly approves Phase 1 and resolves the open decisions in §9 (dependencies `bullmq`/`ioredis` ± `tsx`, Redis availability, worker runtime/build approach, endpoint paths, migration `0013`, credential model, scope). Upon approval, implement Phase 1 only, run its verification/tests, provide the required phase report, and stop for approval before Phase 2.
