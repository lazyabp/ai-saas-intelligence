# Phase 0 — Database Impact Analysis

Read-only analysis of the PostgreSQL schema for the API + worker refactor described in `API-Driver.md` §9. No schema changes were applied. All proposals below are for later phases and require approval before generating/applying any migration.

## 1. Constraints and goals

- Preserve all existing tables, relationships, data, and migrations `0000`–`0012`; never edit historical migration files.
- New schema changes only through a generated migration (Drizzle schema in `lib/db/intelligence-schema.ts` / `lib/db/schema.ts` → `node node_modules/drizzle-kit/bin.cjs generate --name=...` → review SQL → `migrate`). No `db:push`.
- Monetary values stay `numeric(24,10)`; authoritative comparisons stay in `Decimal` (`lib/pricing/decimal.ts`), never JS floats.
- Price history remains append-only with existing triggers/views; workers must never write price versions or conditions.
- Do not duplicate existing tables; extend or reuse where meaning already matches.

## 2. Existing schema inventory (relevant subset)

Full definitions: `lib/db/intelligence-schema.ts` and `lib/db/schema.ts`; SQL: `lib/db/migrations/0003_sleepy_thunderbolt_ross.sql`, `0005_illegal_saracen.sql`, `0012_user_features.sql`.

| Table | Role today | Key constraints / triggers | Reuse decision |
|---|---|---|---|
| `ai_suppliers` | Provider master (`id`, `slug`, URLs, verification status) | `slug` unique, `lower(name)` unique, status check | Keep unchanged; job `provider_id` references `id`; slug carried in payload |
| `ai_models` | Provider-scoped models | unique `slug`, unique `(supplier_id, model_id)`; FK restrict | Keep unchanged; job `model_id?` references `id` |
| `ai_price_sources` | Official pricing source pages (`url`, `is_active`, `fetch_interval_seconds`, `last_fetched_at`, `last_content_hash`, `last_http_status`) | unique `(supplier_id, url_hash)`, index `(is_active, last_fetched_at)`, check `fetch_interval_seconds > 0` | Keep unchanged; becomes schedule source for `scheduled_collection`; optional `last_http_status` update on result |
| `ai_collection_runs` | One collection attempt per trigger | **partial unique `(supplier_id, source_id) WHERE status='running'`**, status check `running|completed|failed|skipped`, trigger check `manual|scheduled|api|test`, index `(supplier_id, started_at)`, `(status)` | Keep; workers/control plane update it. Link from `collection_jobs.collection_run_id` (new side) to avoid altering shared legacy columns; optionally add `worker_id`/`job_id` later only if required |
| `ai_price_snapshots` | Immutable raw page capture per run | partial unique `(collection_run_id, content_hash) WHERE collection_run_id IS NOT NULL`, index `(source_id, fetched_at)`, hash index, parse status check, **immutability trigger forbids DELETE and restricts UPDATE to `parse_status`/`parse_error`**; raw HTML in `raw_content` text | Keep unchanged; worker submits bounded raw content and metadata to control plane which inserts; unique index gives idempotency for duplicate deliveries |
| `ai_price_versions` | Append-only price ledger | partial unique current `(model_id, rate_type, conditions_digest) WHERE published AND effective_to IS NULL`; lineage unique `(model_id, rate_type, conditions_digest, version_number)`; amount `numeric(24,10)`; check `published ⇒ verified`; **immutable trigger: only closing `effective_to` on an open published row allowed, DELETE forbidden**; views `ai_current_prices`, `ai_price_history` | Keep unchanged; workers never write; only admin approval or admin pricing actions publish |
| `ai_price_conditions` | Conditions per price version | unique `(price_id, condition_key, condition_group, comparison)`; **immutable trigger forbids all UPDATE/DELETE** | Keep unchanged; written only inside publish transactions |
| `ai_change_candidates` | Pending/approved/rejected candidate changes | unique `(collection_run_id, candidate_hash)`; partial unique `(source_id, candidate_hash) WHERE status='pending'`; status check `pending|approved|rejected`; change type check | Keep unchanged; result ingestion inserts `pending` only, handles `23505` as duplicate |
| `ai_review_logs` | Admin review decisions | decision check `approved|rejected`; FKs candidate/reviewer/version | Keep unchanged |
| `price_monitors` | User/team watchlist subscriptions (not crawl targets) | `team_id`, `user_id`, `model_slug`, optional `rate_type`, `active`, `email_enabled`, `last_alerted_at`; index on team | Reuse as subscription source; no crawler per monitor |
| `price_alert_events` | In-app alert records | FKs team/user/monitor; no unique constraint; index on team | Reuse as in-app notification record; add unique idempotency index (see §5) |
| `email_logs` | Email send history (`sent|failed|skipped`) | general logs for all templates | Reuse for general email logging; notification delivery status addition discussed in §5 |
| `email_templates`, `translations` | Email templates and i18n | existing | Reuse; `price_alert` template exists |
| `api_keys`, `api_usage` | Pro customer data API auth/quota | `key_hash` unique, `revoked_at`, monthly usage unique `(team_id, period)` | Keep unchanged and separate from worker credentials |

Observed data state (read-only probe, no writes): 50 rows in each `ai_*` business table (test seed data with `https://seed-NN.invalid/pricing` sources), 0 rows in `price_monitors` and `price_alert_events`, 28 rows in `email_logs`, 0 `running` collection runs. Migrations `0000`–`0012` present. No job/worker/notification-delivery tables exist.

## 3. Proposed new tables (migration `0013`)

All new tables are additive; existing data untouched. Naming follows existing snake_case convention. Use `bigserial`/`serial` IDs consistent with current schema (`ai_collection_runs`/snapshots use `bigserial`; worker/config tables can use `serial` or uuid where external IDs are useful). Recommendation below: `collection_jobs.id` as `bigserial`, plus `bull_job_id` text for BullMQ linkage; external API uses the numeric id (or add `public_id uuid` if exposing opaque IDs is desired — decide in Phase 1).

### 3.1 `collection_jobs`

| Column | Type | Notes |
|---|---|---|
| `id` | `bigserial` PK | API-visible job id |
| `job_type` | `varchar(64)` NOT NULL | CHECK in the 10 supported types |
| `supplier_id` (`provider_id`) | `integer` NOT NULL FK → `ai_suppliers(id)` ON DELETE RESTRICT | API-Driver field `provider_id` |
| `model_id` | `integer` NULL FK → `ai_models(id)` ON DELETE SET NULL | optional |
| `source_id` (`source_page_id`) | `integer` NULL FK → `ai_price_sources(id)` ON DELETE SET NULL | optional |
| `priority` | `smallint` NOT NULL DEFAULT 5 | CHECK range (e.g. 1–9) |
| `payload` | `jsonb` NOT NULL DEFAULT `'{}'` | Zod-validated; identifiers only, no HTML |
| `status` | `varchar(24)` NOT NULL DEFAULT `'queued'` | CHECK `queued|active|completed|failed|cancelled|dead_letter` |
| `scheduled_at` | `timestamptz` NOT NULL DEFAULT now() | delayed jobs |
| `started_at` | `timestamptz` NULL | current/last attempt start |
| `finished_at` | `timestamptz` NULL | terminal state |
| `attempt_count` | `integer` NOT NULL DEFAULT 0 | incremented per attempt |
| `max_attempts` | `integer` NOT NULL DEFAULT 3 | CHECK > 0 |
| `timeout_ms` | `integer` NOT NULL | job timeout |
| `idempotency_key` | `varchar(200)` NOT NULL | **UNIQUE** |
| `bull_job_id` | `varchar(128)` NULL | nullable for test/queue-less records |
| `worker_id` | `varchar(120)` NULL | last/current worker instance id (no FK to allow pruning) |
| `collection_run_id` | `bigint` NULL FK → `ai_collection_runs(id)` ON DELETE SET NULL | links orchestration to run ledger |
| `created_by_user_id` | `integer` NULL FK → `users(id)` ON DELETE SET NULL | admin trigger attribution |
| `error_code` | `varchar(64)` NULL | terminal/attempt error |
| `error_message` | `text` NULL | bounded text |
| `created_at`, `updated_at` | `timestamptz` NOT NULL DEFAULT now() | |

Constraints/indexes:

- `collection_jobs_idempotency_key_unique` UNIQUE (`idempotency_key`).
- `collection_jobs_status_scheduled_idx` on (`status`, `scheduled_at`) for queue/recovery scans.
- `collection_jobs_type_status_idx` on (`job_type`, `status`).
- `collection_jobs_supplier_status_idx` on (`supplier_id`, `status`).
- `collection_jobs_source_status_idx` on (`source_id`, `status`).
- `collection_jobs_type_check`, `collection_jobs_status_check`, `collection_jobs_priority_check`, `collection_jobs_attempts_check`.
- Optional partial unique for active pipeline per source: e.g. UNIQUE (`source_id`) WHERE `status='active'` is **not** recommended blindly because a page collection and change-detection job may overlap; instead enforce per-schedule duplicate prevention via idempotency keys and `ai_collection_runs_active_unique`.

### 3.2 `collection_job_logs`

Append-only job execution log (attempts, stage transitions, failures), used by admin job detail and observability.

| Column | Type | Notes |
|---|---|---|
| `id` | `bigserial` PK | |
| `job_id` | `bigint` NOT NULL FK → `collection_jobs(id)` ON DELETE CASCADE | |
| `attempt` | `integer` NOT NULL DEFAULT 1 | |
| `stage` | `varchar(48)` NOT NULL | e.g. `queued`, `fetched`, `parsed`, `validated`, `persisted`, `failed` |
| `level` | `varchar(16)` NOT NULL DEFAULT `'info'` | `debug|info|warn|error` |
| `message` | `text` NULL | redacted, bounded |
| `metadata` | `jsonb` NOT NULL DEFAULT `'{}'` | no raw HTML, no secrets |
| `worker_id` | `varchar(120)` NULL | |
| `created_at` | `timestamptz` NOT NULL DEFAULT now() | |

Index: (`job_id`, `created_at`). Retention can prune old logs (normal table, no immutability trigger); define policy later.

### 3.3 `worker_instances`

One row per worker identity (current state, upserted on register/heartbeat; never contains secrets).

| Column | Type | Notes |
|---|---|---|
| `id` | `serial` PK | |
| `worker_id` | `varchar(120)` NOT NULL UNIQUE | independent identity per instance |
| `hostname` | `varchar(255)` NULL | display-safe; admin UI should avoid exposing internal network details broadly |
| `pid` | `integer` NULL | |
| `version` | `varchar(64)` NULL | worker build/version |
| `capabilities` | `jsonb` NOT NULL DEFAULT `'{}'` | providers/job types supported |
| `concurrency` | `integer` NOT NULL DEFAULT 1 | configured concurrency |
| `status` | `varchar(24)` NOT NULL DEFAULT `'active'` | CHECK `active|draining|offline` |
| `registered_at` | `timestamptz` NOT NULL DEFAULT now() | |
| `last_heartbeat_at` | `timestamptz` NULL | offline detection threshold evaluated by control plane/monitoring job |
| `stopped_at` | `timestamptz` NULL | graceful shutdown |
| `metadata` | `jsonb` NOT NULL DEFAULT `'{}'` | bounded, no secrets/raw content |

Indexes: UNIQUE (`worker_id`), index (`status`, `last_heartbeat_at`).

### 3.4 `worker_heartbeats`

Optional heartbeat history for heartbeat-age charts / audit; current-row state stays in `worker_instances`.

| Column | Type | Notes |
|---|---|---|
| `id` | `bigserial` PK | |
| `worker_id` | `varchar(120)` NOT NULL | matches `worker_instances.worker_id` (index; FK optional to avoid insert ordering issues on first heartbeat) |
| `status` | `varchar(24)` NOT NULL | snapshot of status |
| `active_jobs` | `integer` NOT NULL DEFAULT 0 | |
| `heartbeat_at` | `timestamptz` NOT NULL DEFAULT now() | |
| `metadata` | `jsonb` NOT NULL DEFAULT `'{}'` | bounded |

Index: (`worker_id`, `heartbeat_at`), (`heartbeat_at`). Retention: prune older than e.g. 7 days via periodic maintenance (no trigger).

If heartbeat history is deemed unnecessary in Phase 1, the table can be omitted and only `worker_instances.last_heartbeat_at` used; `API-Driver.md` §9 lists `worker_heartbeats` as potential, not mandatory. Recommendation: include it but keep rows minimal.

### 3.5 `worker_credentials`

Separate worker service credentials with rotation/revocation (never mixed with user sessions or customer API keys).

| Column | Type | Notes |
|---|---|---|
| `id` | `serial` PK | |
| `name` | `varchar(120)` NOT NULL | human label, e.g. `worker-fleet-2026` |
| `key_prefix` | `varchar(16)` NOT NULL | display prefix only, never full secret |
| `key_hash` | `varchar(64)` NOT NULL UNIQUE | SHA-256 (or HMAC-SHA-256) of raw token; raw token only in worker env |
| `scopes` | `jsonb` NOT NULL DEFAULT `'[]'` | e.g. `["worker:register","worker:heartbeat","worker:results","worker:failures"]` |
| `created_at` | `timestamptz` NOT NULL DEFAULT now() | |
| `created_by_user_id` | `integer` NULL FK → `users(id)` ON DELETE SET NULL | |
| `last_used_at` | `timestamptz` NULL | updated on successful auth |
| `rotated_at` | `timestamptz` NULL | set when replaced |
| `revoked_at` | `timestamptz` NULL | revoked keys rejected |
| `expires_at` | `timestamptz` NULL | optional expiry |

Indexes: UNIQUE (`key_hash`), index (`revoked_at`). Initial provisioning: control plane bootstraps/validates against `WORKER_API_KEY` env or an admin CLI/seed step that hashes and inserts a credential record; implementation detail decided in Phase 1/2 with security doc.

### 3.6 Notification delivery tracking

Existing `price_alert_events` already serves as the in-app notification record. To satisfy `API-Driver.md` §8 (notification deduplication, email notification queue, in-app records, delivery status) without duplicating the in-app table:

1. Add partial unique index on `price_alert_events`:
   `price_alert_events_version_monitor_unique` UNIQUE (`price_version_id`, `monitor_id`) WHERE `price_version_id IS NOT NULL AND monitor_id IS NOT NULL`.
   Ingestion/dispatch uses `INSERT ... ON CONFLICT DO NOTHING` and skips dispatch work if no row was created (idempotent under retries/duplicate jobs).
2. Add `notification_deliveries` table (per event + channel delivery state), keeping `email_logs` unchanged for generic auth/billing emails:

| Column | Type | Notes |
|---|---|---|
| `id` | `bigserial` PK | |
| `event_id` | `integer` NOT NULL FK → `price_alert_events(id)` ON DELETE CASCADE | in-app event |
| `channel` | `varchar(24)` NOT NULL DEFAULT `'email'` | CHECK `email|in_app` (extensible) |
| `user_id` | `integer` NULL FK → `users(id)` ON DELETE SET NULL | recipient user |
| `status` | `varchar(24)` NOT NULL DEFAULT `'queued'` | CHECK `queued|sent|failed|skipped` |
| `attempts` | `integer` NOT NULL DEFAULT 0 | |
| `provider_id` | `varchar(128)` NULL | Resend id when sent |
| `last_error` | `text` NULL | bounded |
| `sent_at` | `timestamptz` NULL | |
| `created_at`, `updated_at` | `timestamptz` NOT NULL DEFAULT now() | |

UNIQUE (`event_id`, `channel`, `user_id`); index (`status`, `created_at`). Queue jobs reference delivery ids; only control plane composes content/checks entitlements.

Optional alternative (if notifications are deferred to Phase 5, as planned): create these only in the Phase 5 migration rather than in `0013`. Recommendation: schema for notification queue/dedup lands in Phase 5; `0013` in Phase 1 contains job/worker/credential tables only. This keeps Phase 1 scope minimal.

## 4. Existing table changes required (minimal, additive)

| Change | Why | Risk / note |
|---|---|---|
| None required on `ai_price_sources`, `ai_models`, `ai_suppliers` | Already sufficient | Keep untouched |
| `collection_jobs.collection_run_id` FK → `ai_collection_runs.id` | Link job to run without modifying `ai_collection_runs` | Nullable so existing runs remain valid |
| Stale `running` run recovery | Uses UPDATE on `ai_collection_runs` (`status='failed'`, `error_message`, `finished_at`) — existing schema permits this (no immutability trigger) | Recovery job must only close runs older than timeout and not active in queue; avoids permanent blocking from partial unique index |
| Optional later: `ai_price_sources.last_content_hash` / `last_http_status` | Already exist; control plane can update them from result metadata | Not required for Phase 1 |
| `price_alert_events` unique partial index (Phase 5) | Durable dedup for alerts | Adding unique index could fail if duplicate existing rows exist; verified probe shows 0 rows currently; implementation should still guard/clean in migration |
| `ai_collection_runs` status/trigger checks | Existing checks already allow `scheduled`, `api`, `test` | No change needed |
| Snapshot retention/archiving | Trigger forbids DELETE | Out of scope; requires explicit future migration/trigger change if retention needed |

Snapshot raw content size: existing `raw_content text` holds up to 2 MB page cap. Result submission endpoint must enforce a body-size limit (e.g. 4 MB) and reject oversized payloads before DB writes. Moving raw content to object storage later would require schema changes (`storage_key` etc.) and is deferred.

## 5. Indexes and query patterns (summary)

- Job queue/admin: `collection_jobs(status, scheduled_at)`, `(job_type, status)`, `(supplier_id, status)`, `(source_id, status)`, unique `idempotency_key`.
- Workers: `worker_instances(worker_id)` unique, `(status, last_heartbeat_at)`; `worker_heartbeats(worker_id, heartbeat_at)`.
- Existing collection/price indexes already cover status/monitoring queries: `ai_collection_runs(supplier_id, started_at)`, `(status)`; snapshots `(source_id, fetched_at)`; candidates `(status, created_at)`, `(supplier_id, status)`; versions `(model_id, rate_type, effective_from, effective_to)`, `(model_id, effective_to)`, `(verification_status, publication_status)`; sources `(is_active, last_fetched_at)`.
- Add only indexes justified by concrete queries; avoid speculative indexes.

## 6. Migration workflow and compatibility

1. Update Drizzle schema files (`lib/db/intelligence-schema.ts` for `ai_*`/job/worker tables; `lib/db/schema.ts` only for user-side tables if Phase 5 changes there).
2. Generate migration: `node node_modules/drizzle-kit/bin.cjs generate --name=worker_architecture` (next number after `0012` → `0013`). Inspect generated SQL before applying.
3. Apply: `node node_modules/drizzle-kit/bin.cjs migrate`.
4. Compatibility: all new tables additive; existing endpoints/queries unaffected; existing test seed rows (50 each) remain; no data backfill needed. Existing `ai_collection_runs` rows simply have no `collection_jobs` link (`collection_run_id` nullable).
5. Rollback: additive migration can be manually rolled back in dev by dropping the new tables (in reverse dependency order) with a handwritten down script; production rollback requires backup/approval. Do not drop existing tables.
6. Existing immutability triggers and views must be kept intact; migration must not touch `ai_price_versions`, `ai_price_conditions`, `ai_price_snapshots` trigger definitions.

## 7. Connection budget

- Web app pool currently `max: 3` (`lib/db/drizzle.ts`).
- Each worker process should create its own bounded pool (recommend `WORKER_DB_POOL_MAX=2`, configurable) and close it on graceful shutdown; workers should primarily talk to Redis and the control-plane HTTP API, using DB only where explicitly designed (e.g., reading source/config if needed).
- Connection budget formula to document in deployment phase: `web_instances × 3 + worker_instances × WORKER_DB_POOL_MAX + admin/migrations ≤ max_connections` (Postgres default 100). Consider adding `statement_timeout`/`idle_in_transaction_session_timeout` later as a separate approved change.

## 8. Open database decisions (approval required)

1. Approve creation of migration `0013` tables: `collection_jobs`, `collection_job_logs`, `worker_instances`, `worker_heartbeats`, `worker_credentials` (Phase 1), with notification tables (`notification_deliveries` + alert unique index) deferred to Phase 5.
2. Confirm `collection_jobs.id` numeric (`bigserial`) vs UUID public identifier.
3. Confirm whether worker heartbeat history table is wanted now or only current-state table.
4. Confirm snapshot raw content stays in PostgreSQL (2 MB cap) for now; no object storage.
5. Confirm admin job listing needs retention/pruning policy for `collection_job_logs`/`worker_heartbeats` later.
