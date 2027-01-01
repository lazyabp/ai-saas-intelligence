# Phase 0 — Worker Architecture Audit

Read-only audit of the existing repository for the API + distributed worker refactor described in `API-Driver.md`. No application code, database schema, dependency, or configuration was modified. Findings are based on the current working tree (`git status` shows only the untracked `API-Driver.md`), a read-only PostgreSQL probe, and direct inspection of the files cited below.

## 1. Runtime topology and technology baseline

| Item | Current state | Evidence |
|---|---|---|
| Framework | Next.js `15.6.0-canary.59` (App Router, `experimental.ppr: true`, `clientSegmentCache: true`), React 19.1, TypeScript strict | `package.json`, `next.config.ts` |
| Database | PostgreSQL via `postgres.js` + Drizzle ORM 0.43; pool bounded to `max: 3`, `idle_timeout: 10`, `max_lifetime: 300`, `connect_timeout: 10` | `lib/db/drizzle.ts` |
| Auth | `jose` JWT session cookie (`session`), bcrypt, `platformRole === 'admin'`; middleware protects only `/admin` and `/dashboard` page routes; `/api` is excluded from middleware so every API route self-authorizes | `lib/auth/middleware.ts`, `middleware.ts:90-93`, `lib/intelligence/http.ts:13-22` |
| Queue / scheduler | **None.** No `bullmq`, `ioredis`, `redis`, `pg-boss`, `cron`, `tsx` runtime dependency in `package.json`; no Redis client installed; no Docker files in the repo | `package.json`, `ls node_modules`, `find . -iname "*docker*"` |
| Background execution | Everything (collection, parsing, alert emails, general emails) runs synchronously inside the Next.js process handling the request | `lib/collection/service.ts`, `lib/billing/alerts.ts`, `lib/email/service.ts` |
| Deployment artifacts | No `Dockerfile`, no `docker-compose`, no worker entry point, no process manager config | repository root |
| Env config | `.env.example` covers BASE_URL, POSTGRES_URL, Stripe, AUTH_SECRET, OAuth/OAUTH_PROXY, locale, UploadThing, Resend. No Redis, worker, internal API, or `COLLECTION_FIXTURE_DIR` entries | `.env.example` |

Current logical topology: a **single Next.js application process** (local dev on port 3000, Turbopack) connected to one PostgreSQL database. There is no control-plane/worker split, no message broker, and no scheduler.

## 2. Where background-capable work currently executes

| Workload | Entry point | What happens inside the request | Risk |
|---|---|---|---|
| Manual collection (admin UI) | Server Action `triggerCollectionAction` (`app/(admin)/admin/collection-actions.ts:17-49`) called by `TriggerCollectionForm` (`components/collection/admin-forms.tsx:23-56`) via `useActionState` | Runs the entire `runCollection()` synchronously and returns the final result string to the form | The admin request stays open for the full crawl + parse + DB write duration; UI shows "Running..." until done; subject to request/proxy timeout |
| Manual collection (admin API) | `POST /api/intelligence/admin/collection-runs` (`app/api/intelligence/admin/collection-runs/route.ts:43-69`) | Requires admin session cookie, calls `runCollection()` inline, returns `{ data: CollectionRunResult }` with 200 or 502 | Same blocking behavior; a caller waiting for a price check blocks a Node request slot |
| Collection internals | `runCollection()` (`lib/collection/service.ts:95-331`) | Resolve supplier/source → insert `ai_collection_runs(status='running')` → `assertAllowedOfficialUrl` + `fetchOfficialSource` (robots + fetch, up to 3 redirects, 15s timeout each, 1.5s/host delay) → snapshot insert → `parser.parse` → per-candidate model lookup + current price comparison query + insert → update run/source → `revalidatePath` | Up to tens of seconds of network I/O and parsing in one HTTP request; no detachment, no queue, no retry, no job record |
| Collection review (admin) | `reviewCandidateAction` server action and `POST...`/review route (`app/api/intelligence/admin/candidates/[id]/review/route.ts`, `PATCH` link) → `reviewChangeCandidate()` (`lib/collection/review-state.ts:83-242`) | Single DB transaction (compare-and-swap candidate, close current version, insert new version + conditions, review log) + `revalidatePath` | Fast enough, but it is still a request-path mutation; it does **not** call `dispatchPriceAlerts` (see §4) |
| Price alerts | `dispatchPriceAlerts()` called synchronously from `createPrice` (`lib/pricing/service.ts:163`) and `publishPriceChange` (`lib/pricing/service.ts:261-264`) after the DB transaction | Queries published price, up to 1000 active `price_monitors`, per monitor resolves plan context, inserts `price_alert_events`, updates `last_alerted_at`, then sends emails via Resend (`notifyUser` → `sendTemplateEmail`) | Inline email HTTP calls and N+1 DB queries inside admin request; retry/duplicate protection is minimal |
| Other emails | Sign-up/welcome/password/account emails in `app/(login)/actions.ts`; Stripe webhook / checkout notifications | `notifyUser`/`notifyTeamOwners` awaited inline (errors swallowed) | Email latency can extend auth/webhook responses (out of the collection scope but relevant to the notification queue in §8 of `API-Driver.md`) |
| Logo upload | `app/api/intelligence/admin/providers/logo/route.ts` (`runtime = 'nodejs'`) | Sharp image processing inline | Potential CPU work in request path; not part of collection but noted |

### 2.1 Collection execution sequence (detailed)

`lib/collection/service.ts:95-331` implements a single monolithic function:

1. Validate input with Zod (`collectionRunInputSchema`, `service.ts:22-29`): `supplierSlug` enum of 5 providers, optional `sourceId`, `triggerType` in `manual|scheduled|api|test`, optional server-only `fixtureDir`.
2. Resolve supplier by slug and active `pricing_page` source (`service.ts:42-91`).
3. Insert `ai_collection_runs` row with `status='running'` **before** any try/catch (`service.ts:103-112`).
4. Fetch phase in try/catch (`service.ts:132-149`): `assertAllowedOfficialUrl(source.url, supplierSlug)` then `fetchOfficialSource()`.
5. Read previous snapshot hash (`service.ts:151-157`) and insert an immutable snapshot with `parseStatus='pending'` (`service.ts:159-174`).
6. Parse in try/catch (`service.ts:176-200`); mark snapshot `parsed` (`service.ts:203-206`).
7. Load all models of the supplier and build lookup map (`service.ts:208-220`).
8. Load existing pending candidate hashes for the source (`service.ts:222-234`).
9. For every parsed candidate (`service.ts:236-300`): compute `candidateHashOf`, skip if pending hash exists, resolve model by `modelId`/`slug`, query current published `ai_price_versions` row (one query per candidate), compare currency/billingUnit/amount/unitQuantity with `Decimal`, classify `new` vs `price_changed`, skip if identical, insert `ai_change_candidates(status='pending')`, handle PostgreSQL `23505` duplicate as skip.
10. Mark run `completed`, update `ai_price_sources.last_fetched_at` (`service.ts:302-315`), call `safeRevalidate()` (`next/cache.revalidatePath('/admin/monitoring','/admin/reviews')`, wrapped in try/catch because it is a no-op outside a Next request context, `service.ts:33-40`).

Invariants already enforced by this flow and by DB constraints (must survive the refactor):

- Collection **never writes** `ai_price_versions`; it only produces pending `ai_change_candidates`.
- Publishing requires an authenticated administrator through `reviewChangeCandidate` (`lib/collection/review-state.ts:80-242`, note "Approval is the ONLY path that can publish a collected price").
- Price history is append-only via triggers (`lib/db/migrations/0003_sleepy_thunderbolt_ross.sql:225-269`): `ai_price_versions` DELETE forbidden and only `effective_to` may be updated on an open published row; `ai_price_conditions` fully immutable; `ai_price_snapshots` delete forbidden, only `parse_status`/`parse_error` mutable.
- Monetary values use PostgreSQL `numeric(24,10)` and `Decimal` compare, not JS floats (`lib/db/intelligence-schema.ts:280-285`, `lib/pricing/decimal.ts`, `lib/collection/service.ts:267-268`, `review-state.ts:163-168`).

### 2.2 Fetch safety controls (already present)

`lib/collection/fetcher.ts`:

- Official domain allowlist per provider (`OFFICIAL_HOSTS`, `fetcher.ts:7-13`) plus `officialUrlSchema` (http/https, no credentials, blocks localhost/private/link-local IPv4 & IPv6 ranges, `lib/intelligence/validation.ts:32-85`).
- Redirects fetched manually (`redirect: 'manual'`), max 3 hops, and **every redirect target is re-validated** against the allowlist (`fetcher.ts:144-188`).
- `robots.txt` checked before each hop, fail-closed on network errors (`fetcher.ts:74-99`).
- 1.5-second per-host minimum interval via an **in-process** `Map` (`lastRequestByHost`, `fetcher.ts:26-29,101-106`).
- 15-second `AbortSignal.timeout` per request (`fetcher.ts:151`), `user-agent: AI-Pricing-Intelligence-Collector/1.0`.
- 2 MB response cap (`MAX_BYTES`, checked after `await res.text()`, `fetcher.ts:173-176`).
- Fixture mode via server-controlled `COLLECTION_FIXTURE_DIR` (`fetcher.ts:116-140`); HTTP routes never accept caller-supplied filesystem paths (`collection-runs/route.ts:47-56`).
- No prices are hardcoded; parsers extract from fetched HTML (`lib/collection/parsers/*`), five parsers registered in `lib/collection/parsers/index.ts:18-28` (`openai`, `anthropic`, `google-gemini`, `deepseek`, `mistral`) plus `DEFAULT_OFFICIAL_PRICING_URLS` (`parsers/index.ts:10-16`).

### 2.3 Existing parser/validation layer

- `ProviderParser` interface and domain types: `lib/collection/types.ts` (`COLLECTION_SUPPLIER_SLUGS`, `ParsedPriceCandidate`, `ParserContext`, `ParserResult`, `ProviderParser`, `FetchResult`, `CollectionRunResult`).
- Candidate validation: `parsedCandidateSchema` (`lib/collection/validation.ts:16-46`) validates decimal strings, ISO currency, `RATE_TYPES`, token rates require `billingUnit === 'token'`; `candidateHashOf` canonical SHA-256 (`validation.ts:49-68`); `contentHashOf` (`validation.ts:70-72`).
- Conditions: `pricingConditionsSchema` + `conditionsDigest` (`lib/pricing/conditions.ts`), supporting region/context/service tier/batch/cache/resolution etc.; `Decimal` helper in `lib/pricing/decimal.ts`.

## 3. Monitoring and notification state

### 3.1 Collection scheduling does not exist yet

- `ai_price_sources.fetch_interval_seconds` exists (`NOT NULL DEFAULT 86400`, CHECK `> 0`) and `(is_active, last_fetched_at)` is indexed (`lib/db/intelligence-schema.ts:115-153`; migration `0003...sql:91-97`), **but no code reads it to schedule collection**. `grep` finds it only in validation, admin forms, queries, seed data.
- `ai_collection_runs.trigger_type` allows `'scheduled'` (`0005_illegal_saracen.sql:6`), but no scheduler or `scheduled` caller exists; the server action always passes `manual`; only test seed data uses `scheduled`.
- Consequently "monitoring" today means **manual admin-triggered collection only**. There is no recurring monitoring loop, no repeatable jobs, no timer.

### 3.2 User watchlists / price alerts

- `price_monitors` (`lib/db/schema.ts:303-321`): `team_id`, `user_id`, `model_slug`, optional `rate_type`, `active`, `email_enabled`, `last_alerted_at`, created at. It stores user subscriptions, not crawl targets.
- `price_alert_events` (`lib/db/schema.ts:323-339`): in-app notification record (`team_id`, `user_id`, `monitor_id`, `price_version_id`, `model_slug`, `rate_type`, `summary`). **No unique constraint** on `(price_version_id, monitor_id)`.
- `dispatchPriceAlerts` (`lib/billing/alerts.ts:11-126`):
  - Returns unless price is `published` + `verified` (`alerts.ts:38-40`).
  - Loads up to 1000 active monitors matching `model_slug` and optional `rate_type` (`alerts.ts:42-53`).
  - Per monitor: resolves `getPlanContextForTeam` (entitlement `priceAlerts`, `teamSharing`) (`alerts.ts:61-71`), inserts `price_alert_events`, updates `last_alerted_at`, then for email-enabled monitors builds recipients (monitor owner plus team owners when `teamSharing`) and calls `notifyUser` via `Promise.all` (`alerts.ts:73-121`).
  - Whole function wrapped in try/catch logging only (`alerts.ts:123-125`).
- Call sites: only `createPrice` and `publishPriceChange` in `lib/pricing/service.ts` (lines 163 and 261-264). **Collection candidate approval (`reviewChangeCandidate`) inserts a new published price version but does not call `dispatchPriceAlerts`** — so price changes published from the collection review queue currently send no alerts.
- Email delivery is inline: `sendTemplateEmail` (`lib/email/service.ts:283-425`) resolves locale/template/translations, renders, performs a 60-second duplicate check via `email_logs`, checks `isResendConfigured()`, calls Resend, writes `email_logs`. `notifyUser` and `notifyTeamOwners` (`email/service.ts:427-488`) are awaited by callers. There is no email queue or delivery status beyond `email_logs.status` (`sent|failed|skipped`).
- `price_alert_events` insertion and `last_alerted_at` update are not transactional with each other, and there is no idempotency key for a given price publication.

## 4. Data model relevant to the refactor

Tables defined in `lib/db/intelligence-schema.ts` (migrations `0000`–`0012`, latest applied migration folder is `0012_user_features.sql`; `drizzle.config.ts` includes both `schema.ts` and `intelligence-schema.ts`):

| Table | Key constraints / indexes relevant to workers |
|---|---|
| `ai_suppliers` | `slug` unique, `lower(name)` unique, verification check; FK target for models/sources/runs/candidates |
| `ai_models` | unique `slug`, unique `(supplier_id, model_id)`; supplier FK `restrict` |
| `ai_price_sources` | unique `(supplier_id, url_hash)`, index `(is_active, last_fetched_at)`, CHECK `fetch_interval_seconds > 0` |
| `ai_collection_runs` | **partial unique `(supplier_id, source_id) WHERE status='running'`** (`ai_collection_runs_active_unique`); status CHECK `running|completed|failed|skipped`; trigger CHECK `manual|scheduled|api|test`; indexes `(supplier_id, started_at)`, `(status)` |
| `ai_price_snapshots` | **partial unique `(collection_run_id, content_hash) WHERE collection_run_id IS NOT NULL`**; parse status CHECK `pending|parsed|failed|skipped`; immutable trigger (only `parse_status`/`parse_error` updatable, no DELETE); raw HTML stored in `text` |
| `ai_price_versions` | partial unique current `(model_id, rate_type, conditions_digest) WHERE publication_status='published' AND effective_to IS NULL`; lineage unique `(model_id, rate_type, conditions_digest, version_number)`; amount `numeric(24,10)`; CHECK `published ⇒ verified`; immutable trigger |
| `ai_price_conditions` | unique `(price_id, condition_key, condition_group, comparison)`; immutable trigger |
| `ai_change_candidates` | unique `(collection_run_id, candidate_hash)`; **partial unique `(source_id, candidate_hash) WHERE status='pending'`**; status CHECK `pending|approved|rejected`; change_type CHECK |
| `ai_review_logs` | decision CHECK `approved|rejected`; FK to candidate/reviewer/resulting version |

User-facing tables from migration `0012_user_features.sql` (in `lib/db/schema.ts`) relevant to monitoring/notifications: `price_monitors`, `price_alert_events`, `email_logs` (general), `api_keys` (team `aipp`-style API keys hashed with SHA-256), `api_usage`. `email_templates` and `translations` exist for email and plan copy.

Read-only database probe result (no writes):

- Intelligence tables present: `ai_change_candidates`, `ai_collection_runs`, `ai_current_prices` (view), `ai_models`, `ai_price_conditions`, `ai_price_history` (view), `ai_price_snapshots`, `ai_price_sources`, `ai_price_versions`, `ai_review_logs`, `ai_suppliers`.
- Row counts: 50 rows in each of `ai_suppliers`, `ai_models`, `ai_price_sources`, `ai_collection_runs`, `ai_price_snapshots`, `ai_price_versions`, `ai_change_candidates`, `ai_review_logs` (seed test data whose source URLs are `https://seed-NN.invalid/pricing`); `price_monitors` = 0; `price_alert_events` = 0; `email_logs` = 28. `ai_collection_runs` with `status='running'` = 0.
- No `worker_instances`, `worker_heartbeats`, `collection_jobs`, `collection_job_logs`, notification delivery tables, or worker credential tables exist.

## 5. API and authentication conventions

- Admin API routes live under `app/api/intelligence/admin/*` and use `requireAdminApi()` (`lib/intelligence/http.ts:13-22`), which reads the admin session cookie via `getUser()` and checks `platformRole`; success envelope `{ data }` (`jsonOk`), error envelope `{ error: { code, message } }` (`jsonError`), with `IntelligenceError` mapping to HTTP status (`http.ts:28-46`).
- Existing admin routes: `collection-runs` (GET list + overview, POST run), `candidates` (list, `[id]` PATCH link, `[id]/review`), `snapshots`, `review-logs`, `sources`, `providers`, `models`, `prices`.
- `middleware.ts` matcher excludes `/api` (`middleware.ts:90-93`), so any new internal worker API must authenticate itself; it is publicly reachable at the network layer unless separately restricted.
- `/api/v1/[...path]` is already occupied by the **Pro customer data API** (`app/api/v1/[...path]/route.ts`): GET/POST only, authenticated by team API keys (`Authorization: Bearer` / `X-API-Key`, SHA-256 hash lookup in `api_keys`, revoked check, plan entitlement limit, monthly `api_usage` counters). `API-Driver.md` proposes `/api/v1/admin/...` and `/api/v1/internal/...`; a static route at `app/api/v1/admin/...` and `app/api/v1/internal/...` would coexist with the catch-all by Next.js specificity but **this coexistence has not been tested in this repo and must be verified before relying on it**.
- Existing admin collection triggers are also exposed as Server Actions (`triggerCollectionAction`, `reviewCandidateAction`, `linkCandidateModelAction` in `app/(admin)/admin/collection-actions.ts`) protected by `validatedActionWithAdmin` (`lib/auth/middleware.ts:80-97`).
- Public pricing/model pages rely on `revalidatePath` calls inside collection/review/pricing services (`service.ts:33-40`, `review-state.ts:29-41`, `pricing/service.ts` `revalidatePricing`). Moving collection out of the Next.js process removes `revalidatePath` availability from workers; revalidation must happen in the control plane after results are persisted.

## 6. Dependencies and infrastructure gaps

- `package.json` has no queue, Redis, scheduler, worker, or process manager dependency. `tsx` is invoked via `npx tsx` for `db:setup`/`db:seed` but is not listed as a dependency; no standalone worker build/runtime path exists.
- No Redis server detected locally (`redis-cli` absent from `PATH`), no Redis client in `node_modules`.
- `.env.example` does not document `COLLECTION_FIXTURE_DIR`, `REDIS_URL`, `WORKER_API_KEY`, `INTERNAL_API_URL`, or worker tuning variables.
- Database connection budget: web process pool is hard-coded to `max: 3`; each added worker process with its own pool needs an explicit budget (PostgreSQL default `max_connections=100`). No statement timeout or query timeout is configured.
- Windows + Node v22.22.1 + pnpm environment; local proxy `127.0.0.1:10808` exists for Google domains and Node `fetch` does not honor system proxy. A distributed worker deployment must configure outbound proxy explicitly if provider endpoints require it (not a blocker for allowlist/SSRF rules, but a deployment consideration).
- Fixture mode is controlled by `COLLECTION_FIXTURE_DIR` and currently used by `lib/collection/phase5-integration.check.mjs` (in-process server with fixture env). Worker tests will need an equivalent fixture mechanism.

## 7. Concrete problems found (evidence-based)

| # | Problem | Evidence | Impact if unchanged |
|---|---|---|---|
| P1 | Collection executes synchronously inside Next.js request handlers and Server Actions | `app/api/intelligence/admin/collection-runs/route.ts:43-69`, `app/(admin)/admin/collection-actions.ts:31-38`, `lib/collection/service.ts:95-331` | Long-running crawls block request capacity, risk proxy/route timeouts, admin UI blocks; violates API-Driver Layer A prohibitions (§2) and §16 rule 3 |
| P2 | No queue, job ledger, retry, backoff, timeout, dead-letter, or worker registry | `package.json`, schema inspection, no queue code | Failures are only recorded as `error_message`; no automatic retry or recovery; no multi-worker scaling |
| P3 | No scheduler; `fetch_interval_seconds` is unused in runtime | `lib/db/intelligence-schema.ts:129-131`, grep results | Recurring price monitoring does not exist; `scheduled` trigger type is dead code |
| P4 | Partial unique index on running runs + no lease/heartbeat/recovery: a crashed process leaves a `status='running'` row that permanently blocks that `(supplier_id, source_id)` with a 23505 error | `ai_collection_runs_active_unique` (`0005_illegal_saracen.sql:5`), insert at `service.ts:103-112` is outside try/catch | Source becomes uncollectable until manually fixed; with multiple workers stale runs will happen |
| P5 | Per-host rate limit is process-local (`lastRequestByHost` Map) | `fetcher.ts:29,101-106` | Multiple workers/processes can hammer the same provider host concurrently; violates provider rate-limit requirement (§5) |
| P6 | Response size is checked only after `await res.text()` fully buffers the body | `fetcher.ts:173-176` | Memory spike up to arbitrary response size before rejecting; worker resilience risk |
| P7 | N+1 queries per candidate during collection | `service.ts:249-299` (one current-version query per candidate, one insert per candidate) | Long transaction-less execution; hard to bound runtime |
| P8 | Approval path through collection review publishes a new price version but sends no price alerts | Only `lib/pricing/service.ts:163,261` call `dispatchPriceAlerts`; `review-state.ts:117-225` does not | Users monitoring a model never receive alerts for collected+approved changes |
| P9 | Alert dispatch has no durable dedup/idempotency; `price_alert_events` lacks unique constraint; emails are sent inline | `lib/billing/alerts.ts:73-121`, `lib/db/schema.ts:323-339`, duplicate suppression only 60s in `email/service.ts:346-367` | Duplicate job/result deliveries would create duplicate in-app events and possibly duplicate emails; violates §8 notification dedup |
| P10 | All emails are sent synchronously in request paths | `lib/email/service.ts:283-488`, callers in `lib/pricing/service.ts`, `app/(login)/actions.ts`, Stripe handlers | Latency and failure coupling in user-facing/admin requests |
| P11 | No worker authentication or internal API; all APIs rely on admin cookie or public API key | `lib/intelligence/http.ts:13-22`, `middleware.ts:90-93` | Worker communication endpoints must be designed with strong service auth; naive addition would be publicly reachable |
| P12 | Proposed `/api/v1/admin` and `/api/v1/internal` paths overlap with the existing catch-all `/api/v1/[...path]` route | `app/api/v1/[...path]/route.ts` | Route precedence/conflict risk; must be verified or alternative path chosen |
| P13 | `runCollection` calls `revalidatePath` in-process; workers cannot | `service.ts:33-40` | Revalidation must be owned by the control plane after result persistence |
| P14 | No failed-job visibility, worker health, queue metrics, or admin job controls | Admin monitoring page only lists runs and snapshots (`app/(admin)/admin/monitoring/page.tsx`) | Cannot observe or operate distributed workers |
| P15 | No request-size/rate limit for internal result submission or job creation | No such endpoints exist yet | DoS/storage abuse surface once added |

## 8. Existing invariants that must be preserved

1. Existing SaaS foundation (auth, teams, Stripe, plans, i18n, admin) untouched.
2. Admin authorization for all administrative actions and new job management APIs.
3. Collection produces only pending candidates; only admin approval publishes prices; rejection never touches prices.
4. Immutable price history and append-only triggers; `effective_from`/`effective_to` versioning; `NUMERIC` money; `Decimal` comparisons.
5. Official domain allowlist, `officialUrlSchema` private-range blocking, redirect revalidation, robots.txt fail-closed, timeouts, size caps, bounded retries; no arbitrary user-controlled URLs; no CAPTCHA/auth/paywall bypass.
6. Provider parser logic is single-sourced and not duplicated; non-token billing units and pricing conditions preserved; missing values never converted to zero or invented.
7. Public site must keep serving existing DB data if queue/worker/Redis is unavailable.
8. Existing check scripts and their coverage (`lib/collection/phase5-parsers.check.mjs`, `phase5-integration.check.mjs`, `lib/billing/phase6-entitlements.check.mjs`, etc.) must remain valid or be updated with explicit approval.

## 9. Audit conclusion

The repository currently embeds the entire collection/monitoring workload in the Next.js request path with no queue, scheduler, worker process, lease/recovery, cross-process rate limiting, or worker authentication. The existing data model already has strong append-only/immutability/dedup primitives and a clean human review gate that can be reused. A targeted addition of queue infrastructure (proposal: Redis + BullMQ), a standalone `worker/` application, a small set of new control-plane tables (`collection_jobs`, `collection_job_logs`, `worker_instances`, `worker_heartbeats`, worker credentials, notification delivery tracking), and internal worker APIs is sufficient — there is no concrete technical reason found to split the control plane into a separate backend service. Details, schema design, security model, and phased migration are documented in the five Phase 0 deliverables.

Phase 0 stops here; no code, schema, dependency, or configuration changes were made.
