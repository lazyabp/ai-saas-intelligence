# Phase 1 — AI API Intelligence Database Design (for approval)

Status: **DESIGN ONLY — no schema, migration, or database changes made yet.**
Target: `PROJECT_SPEC.md` Modules A–E, H, I and §6; user Phase 1 constraints.

## 0. Baseline facts verified read-only

- Local DB (`POSTGRES_URL`, `localhost:5432`) currently has 9 tables in `public`: the 7 repo tables (`users`, `teams`, `team_members`, `activity_logs`, `invitations`, `plans`, `settings`) **plus 2 extra tables** `credit_accounts`, `credit_transactions` (from 2 migrations applied locally that are not present in `lib/db/migrations/`).
- `drizzle.__drizzle_migrations` has 5 applied hashes; repo contains 3 SQL files (`0000`–`0002`). The next local migration file will be `0003_*`; `drizzle-kit migrate` applies only files whose hash is not yet recorded, so it will not touch the extra credit tables.
- `node_modules/.bin` has `drizzle-kit`, `next`, `tsc`; **`tsx` is not installed**, so scripts using `npx tsx` (`db:seed`, `db:setup`) would trigger a download and must not be run without approval. Migration and DB tests can use local `drizzle-kit` + `postgres` + `node` only.
- All new tables use the `ai_` prefix to avoid any collision with existing SaaS tables or the local `credit_*` tables. All foreign keys into `users` use `ON DELETE SET NULL` or `RESTRICT` and never cascade to existing SaaS rows.

## 1. Complete table relationship design

```text
users (existing, untouched)
  │  ▲ triggered_by_user_id (ai_collection_runs)
  │  ▲ created_by_user_id / reviewer_user_id (ai_price_versions)
  │  ▲ reviewer_user_id (ai_change_candidates)
  │  ▲ reviewer_user_id (ai_review_logs)
  │
ai_suppliers (1) ──< (N) ai_models
     │  (1)
     ├──< (N) ai_price_sources (1) ──< (N) ai_price_snapshots
     │                                      ▲
     ├──< (N) ai_collection_runs ───────────┘ (snapshot.collection_run_id)
     │        │  (1)
     │        └──< (N) ai_change_candidates ──< (N) ai_review_logs
     │                    │
     │                    └── proposed → approved candidate creates new ai_price_versions row
     └──< (N) ai_price_versions (APPEND-ONLY / IMMUTABLE LEDGER)
                  │  ▲ parent_version_id (self-referencing lineage)
                  ├──< (N) ai_price_conditions
                  └── FK: source_id (mandatory), snapshot_id (nullable), collection_run_id (nullable)
```

Views over the immutable ledger:

- `ai_current_prices` — `SELECT ... FROM ai_price_versions WHERE publication_status = 'published' AND effective_to IS NULL`
- `ai_price_history` — `SELECT ... FROM ai_price_versions WHERE publication_status = 'published' AND effective_to IS NOT NULL`

Relationships and cardinalities:

| Parent → Child | Cardinality | FK behavior | Rationale |
|---|---|---|---|
| `ai_suppliers` → `ai_models` | 1 : N | `ON DELETE RESTRICT` | A supplier's models cannot be orphaned by accidental supplier deletion |
| `ai_suppliers` → `ai_price_sources` | 1 : N | `ON DELETE RESTRICT` | Official sources belong to a supplier |
| `ai_suppliers` → `ai_collection_runs` | 1 : N | `ON DELETE RESTRICT` | Run history is auditable |
| `ai_suppliers` → `ai_price_versions` | 1 : N | `ON DELETE RESTRICT` | Denormalized supplier_id for fast filtering + integrity |
| `ai_price_sources` → `ai_price_snapshots` | 1 : N | `ON DELETE RESTRICT` | Raw snapshots are immutable evidence |
| `ai_collection_runs` → `ai_price_snapshots` | 1 : N | `ON DELETE SET NULL` | Snapshot can exist outside a run |
| `ai_collection_runs` → `ai_change_candidates` | 1 : N | `ON DELETE RESTRICT` | Candidate traceable to run |
| `ai_price_snapshots` → `ai_change_candidates` | 1 : N | `ON DELETE RESTRICT` | Candidate traceable to raw page |
| `ai_price_versions` → `ai_price_conditions` | 1 : N | `ON DELETE RESTRICT` | Conditions immutable with their price version |
| `ai_price_versions` → `ai_price_versions` (`parent_version_id`) | 1 : N | `ON DELETE RESTRICT` | Explicit version lineage |
| `ai_change_candidates` → `ai_review_logs` | 1 : N | `ON DELETE RESTRICT` | Full human review audit |
| `users` → new tables (reviewer/trigger/creator) | 1 : N | `ON DELETE SET NULL` (or `RESTRICT` for review_logs) | Deleting a SaaS user never cascades into intelligence data |

## 2. Field type design

Conventions: `id` `bigserial` for high-volume intelligence tables (`serial` for small dimension tables `ai_suppliers`, `ai_models`, `ai_price_sources`); timestamps `timestamptz NOT NULL DEFAULT now()`; monetary values **`numeric(24, 10)`** (PostgreSQL `NUMERIC`, exact decimal, never `float`/`double`); ratio/confidence `numeric(5, 4)`; hashes `varchar(64)` (SHA-256 hex); flexible lists/conditions `jsonb`; URL text fields `text`.

### 2.1 `ai_suppliers` (Module A)

| Column | Type | Nullable | Notes |
|---|---|---|---|
| `id` | `serial` PK | no | |
| `slug` | `varchar(80)` | no | URL-safe canonical identifier, unique |
| `name` | `varchar(160)` | no | Display name |
| `website` | `text` | no | Official website |
| `pricing_url` | `text` | no | Official pricing page |
| `documentation_url` | `text` | yes | Official docs |
| `provider_category` | `varchar(40)` | yes | Classification (values defined in code, not hardcoded in DB) |
| `supported_modalities` | `jsonb` | no | `DEFAULT '[]'::jsonb`, array of modality strings |
| `verification_status` | `varchar(24)` | no | `DEFAULT 'unverified'` |
| `last_verified_at` | `timestamptz` | yes | |
| `created_at`, `updated_at` | `timestamptz` | no | `DEFAULT now()` |

### 2.2 `ai_models` (Module B)

| Column | Type | Nullable | Notes |
|---|---|---|---|
| `id` | `serial` PK | no | |
| `supplier_id` | `integer` FK → `ai_suppliers(id)` | no | `ON DELETE RESTRICT` |
| `model_id` | `varchar(160)` | no | Provider's own model identifier |
| `slug` | `varchar(180)` | no | Globally unique canonical slug |
| `model_name` | `varchar(160)` | no | Display name |
| `modality` | `varchar(40)` | yes | Primary modality |
| `input_modalities` | `jsonb` | no | `DEFAULT '[]'::jsonb` |
| `output_modalities` | `jsonb` | no | `DEFAULT '[]'::jsonb` |
| `model_status` | `varchar(24)` | no | `DEFAULT 'unknown'` |
| `context_window` | `integer` | yes | Nullable when unverified; CHECK > 0 when present |
| `source_url` | `text` | yes | Official model documentation URL |
| `verification_status` | `varchar(24)` | no | `DEFAULT 'unverified'` |
| `last_verified_at` | `timestamptz` | yes | |
| `created_at`, `updated_at` | `timestamptz` | no | |

Rule: a model offered by multiple providers is stored as separate `(supplier_id, model_id)` rows with distinct slugs; `UNIQUE (supplier_id, model_id)` enforces provider-scoped uniqueness.

### 2.3 `ai_price_sources` (Module H/I)

| Column | Type | Nullable | Notes |
|---|---|---|---|
| `id` | `serial` PK | no | |
| `supplier_id` | `integer` FK → `ai_suppliers(id)` | no | `ON DELETE RESTRICT` |
| `url` | `text` | no | Official source URL |
| `url_hash` | `varchar(64)` | no | SHA-256 of canonical URL |
| `title` | `varchar(200)` | yes | |
| `source_type` | `varchar(24)` | no | `DEFAULT 'pricing_page'` |
| `is_active` | `boolean` | no | `DEFAULT true` |
| `fetch_interval_seconds` | `integer` | no | `DEFAULT 86400`, CHECK > 0 |
| `last_fetched_at` | `timestamptz` | yes | |
| `last_content_hash` | `varchar(64)` | yes | SHA-256 of last raw snapshot |
| `last_http_status` | `integer` | yes | |
| `created_at`, `updated_at` | `timestamptz` | no | |

### 2.4 `ai_collection_runs` (Module H)

| Column | Type | Nullable | Notes |
|---|---|---|---|
| `id` | `bigserial` PK | no | |
| `supplier_id` | `integer` FK → `ai_suppliers(id)` | no | `ON DELETE RESTRICT` |
| `source_id` | `integer` FK → `ai_price_sources(id)` | yes | `ON DELETE SET NULL` |
| `trigger_type` | `varchar(24)` | no | `DEFAULT 'manual'` |
| `triggered_by_user_id` | `integer` FK → `users(id)` | yes | `ON DELETE SET NULL` |
| `status` | `varchar(24)` | no | `DEFAULT 'running'` |
| `content_hash` | `varchar(64)` | yes | |
| `content_changed` | `boolean` | no | `DEFAULT false` |
| `candidates_created` | `integer` | no | `DEFAULT 0` |
| `error_message` | `text` | yes | |
| `started_at` | `timestamptz` | no | `DEFAULT now()` |
| `finished_at` | `timestamptz` | yes | |
| `created_at` | `timestamptz` | no | `DEFAULT now()` |

### 2.5 `ai_price_snapshots` (Module H)

| Column | Type | Nullable | Notes |
|---|---|---|---|
| `id` | `bigserial` PK | no | |
| `source_id` | `integer` FK → `ai_price_sources(id)` | no | `ON DELETE RESTRICT` |
| `collection_run_id` | `bigint` FK → `ai_collection_runs(id)` | yes | `ON DELETE SET NULL` |
| `content_hash` | `varchar(64)` | no | SHA-256 of `raw_content` |
| `raw_content` | `text` | no | Raw official page/response; immutable |
| `content_type` | `varchar(100)` | yes | |
| `http_status` | `integer` | no | |
| `byte_size` | `integer` | no | CHECK >= 0 |
| `fetched_at` | `timestamptz` | no | `DEFAULT now()` |
| `parser_name`, `parser_version` | `varchar(80)`, `varchar(40)` | yes | |
| `parse_status` | `varchar(24)` | no | `DEFAULT 'pending'` |
| `parse_error` | `text` | yes | |
| `created_at` | `timestamptz` | no | |

### 2.6 `ai_price_versions` (Modules C + E — immutable ledger)

| Column | Type | Nullable | Notes |
|---|---|---|---|
| `id` | `bigserial` PK | no | |
| `model_id` | `integer` FK → `ai_models(id)` | no | `ON DELETE RESTRICT` |
| `supplier_id` | `integer` FK → `ai_suppliers(id)` | no | `ON DELETE RESTRICT` |
| `source_id` | `integer` FK → `ai_price_sources(id)` | no | `ON DELETE RESTRICT` — **mandatory source traceability** |
| `snapshot_id` | `bigint` FK → `ai_price_snapshots(id)` | yes | `ON DELETE RESTRICT` |
| `collection_run_id` | `bigint` FK → `ai_collection_runs(id)` | yes | `ON DELETE SET NULL` |
| `parent_version_id` | `bigint` FK → `ai_price_versions(id)` | yes | `ON DELETE RESTRICT` |
| `version_number` | `integer` | no | `DEFAULT 1`, CHECK >= 1; unique per `(model_id, rate_type, conditions_digest, version_number)` |
| `rate_type` | `varchar(40)` | no | `input_tokens`, `output_tokens`, `cached_input_tokens`, `cache_write_tokens`, `image_output`, `audio_input`, `audio_output`, `audio_minute`, `characters`, `gpu_second`, `request`, `other` |
| `amount` | **`numeric(24, 10)`** | no | Exact decimal, CHECK `amount >= 0` |
| `currency` | `varchar(8)` | no | `DEFAULT 'USD'` |
| `billing_unit` | `varchar(40)` | no | e.g. `1M tokens`, `image`, `minute`, `second`, `character`, `request`; never force non-token units into token units |
| `unit_quantity` | `numeric(24, 10)` | no | `DEFAULT 1`, CHECK `> 0`; denominator for `amount` |
| `conditions_digest` | `varchar(64)` | no | `DEFAULT ''`; SHA-256 of canonical conditions JSON |
| `effective_from` | `timestamptz` | no | |
| `effective_to` | `timestamptz` | yes | `NULL` = open-ended / current; CHECK `effective_to IS NULL OR effective_to > effective_from` |
| `verified_at` | `timestamptz` | no | |
| `verification_status` | `varchar(24)` | no | `DEFAULT 'unverified'` |
| `confidence` | `numeric(5, 4)` | yes | CHECK `0 <= confidence <= 1` |
| `source_url` | `text` | no | Exact official URL snapshot for audit |
| `publication_status` | `varchar(24)` | no | `DEFAULT 'draft'` (`draft`/`published`/`rejected`) |
| `reviewer_user_id` | `integer` FK → `users(id)` | yes | `ON DELETE SET NULL` |
| `created_by_user_id` | `integer` FK → `users(id)` | yes | `ON DELETE SET NULL` |
| `change_reason` | `text` | yes | |
| `created_at` | `timestamptz` | no | `DEFAULT now()` |

CHECK: `publication_status <> 'published' OR verification_status = 'verified'` — unpublished/unverified prices can never appear in current/history views.

### 2.7 `ai_price_conditions` (Module D)

| Column | Type | Nullable | Notes |
|---|---|---|---|
| `id` | `bigserial` PK | no | |
| `price_id` | `bigint` FK → `ai_price_versions(id)` | no | `ON DELETE RESTRICT` |
| `condition_key` | `varchar(64)` | no | Canonical keys: `region`, `service_tier`, `context_length_band`, `cache_state`, `cache_write_duration`, `batch_mode`, `quantization`, `resolution`, `peak_or_off_peak`, `minimum_usage`, `currency`, or provider-specific key |
| `condition_value` | `jsonb` | no | Typed scalar/array/object value preserved verbatim |
| `value_type` | `varchar(16)` | no | `string` / `number` / `boolean` / `array` / `object` |
| `comparison` | `varchar(16)` | no | `DEFAULT 'eq'` (`eq`, `in`, `range`, `gte`, `lte`) |
| `condition_group` | `varchar(32)` | no | `DEFAULT 'default'` (allows alternative condition sets) |
| `created_at` | `timestamptz` | no | |

### 2.8 `ai_change_candidates` (Module H)

| Column | Type | Nullable | Notes |
|---|---|---|---|
| `id` | `bigserial` PK | no | |
| `supplier_id` | `integer` FK → `ai_suppliers(id)` | no | |
| `model_id` | `integer` FK → `ai_models(id)` | yes | `ON DELETE SET NULL` |
| `source_id` | `integer` FK → `ai_price_sources(id)` | no | |
| `snapshot_id` | `bigint` FK → `ai_price_snapshots(id)` | no | |
| `collection_run_id` | `bigint` FK → `ai_collection_runs(id)` | no | |
| `proposed_price` | `jsonb` | no | Validated candidate payload; `amount` serialized as decimal string |
| `candidate_hash` | `varchar(64)` | no | SHA-256 of canonical `proposed_price` |
| `change_type` | `varchar(24)` | no | `DEFAULT 'unknown'` |
| `status` | `varchar(24)` | no | `DEFAULT 'pending'` (`pending`/`approved`/`rejected`/`superseded`) |
| `reviewer_user_id` | `integer` FK → `users(id)` | yes | |
| `reviewed_at` | `timestamptz` | yes | |
| `review_note` | `text` | yes | |
| `resulting_price_version_id` | `bigint` FK → `ai_price_versions(id)` | yes | |
| `created_at` | `timestamptz` | no | |

### 2.9 `ai_review_logs` (Module I)

| Column | Type | Nullable | Notes |
|---|---|---|---|
| `id` | `bigserial` PK | no | |
| `candidate_id` | `bigint` FK → `ai_change_candidates(id)` | no | `ON DELETE RESTRICT` |
| `reviewer_user_id` | `integer` FK → `users(id)` | no | `ON DELETE RESTRICT` |
| `decision` | `varchar(16)` | no | `approved` / `rejected` |
| `reason` | `text` | yes | |
| `resulting_price_version_id` | `bigint` FK → `ai_price_versions(id)` | yes | |
| `created_at` | `timestamptz` | no | |

## 3. Indexes and unique constraints

| Table | Constraint / Index | Columns | Purpose |
|---|---|---|---|
| `ai_suppliers` | `UNIQUE ai_suppliers_slug_unique` | `(slug)` | Provider identity (§6) |
| `ai_suppliers` | `UNIQUE ai_suppliers_name_lower_unique` | `(lower(name))` | Prevent duplicate provider display names |
| `ai_suppliers` | `INDEX ai_suppliers_verification_idx` | `(verification_status, last_verified_at DESC)` | Verification filters |
| `ai_models` | `UNIQUE ai_models_slug_unique` | `(slug)` | Stable public URL (§6) |
| `ai_models` | `UNIQUE ai_models_supplier_model_unique` | `(supplier_id, model_id)` | **Provider-scoped model ID uniqueness** (§4B, §6) |
| `ai_models` | `INDEX ai_models_supplier_idx` | `(supplier_id)` | Provider → models |
| `ai_models` | `INDEX ai_models_status_verification_idx` | `(model_status, verification_status)` | Admin/public filters |
| `ai_price_sources` | `UNIQUE ai_price_sources_supplier_url_hash_unique` | `(supplier_id, url_hash)` | One source row per official URL |
| `ai_price_sources` | `INDEX ai_price_sources_last_fetched_idx` | `(is_active, last_fetched_at)` | Collector scheduling |
| `ai_collection_runs` | `INDEX ai_collection_runs_supplier_started_idx` | `(supplier_id, started_at DESC)` | Admin monitoring |
| `ai_collection_runs` | `INDEX ai_collection_runs_status_idx` | `(status)` | Failure triage |
| `ai_price_snapshots` | `UNIQUE ai_price_snapshots_run_hash_unique` | `(collection_run_id, content_hash)` WHERE `collection_run_id IS NOT NULL` | Duplicate detection within a run |
| `ai_price_snapshots` | `INDEX ai_price_snapshots_source_fetched_idx` | `(source_id, fetched_at DESC)` | Snapshot history (§6) |
| `ai_price_snapshots` | `INDEX ai_price_snapshots_hash_idx` | `(content_hash)` | Content change lookup |
| `ai_price_versions` | `UNIQUE ai_price_current_unique` (partial) | `(model_id, rate_type, conditions_digest)` WHERE `publication_status = 'published' AND effective_to IS NULL` | **At most one current published price per model/rate/condition key** |
| `ai_price_versions` | `UNIQUE ai_price_version_lineage_unique` | `(model_id, rate_type, conditions_digest, version_number)` | Deterministic version numbering |
| `ai_price_versions` | `INDEX ai_price_versions_model_rate_effective_idx` | `(model_id, rate_type, effective_from DESC, effective_to)` | Current + point-in-time + history queries (§6) |
| `ai_price_versions` | `INDEX ai_price_versions_model_effective_to_idx` | `(model_id, effective_to)` | Separate history query (§6) |
| `ai_price_versions` | `INDEX ai_price_versions_rate_type_idx` | `(rate_type)` | §6 |
| `ai_price_versions` | `INDEX ai_price_versions_verification_idx` | `(verification_status, publication_status)` | §6 / never publish unverified |
| `ai_price_versions` | `INDEX ai_price_versions_effective_dates_idx` | `(effective_from, effective_to)` | §6 |
| `ai_price_versions` | `INDEX ai_price_versions_source_idx` | `(source_id)` | §6 source page ID |
| `ai_price_versions` | `INDEX ai_price_versions_supplier_rate_idx` | `(supplier_id, rate_type)` | Provider comparison |
| `ai_price_versions` | `INDEX ai_price_versions_parent_idx` | `(parent_version_id)` | Lineage traversal |
| `ai_price_conditions` | `UNIQUE ai_price_conditions_unique` | `(price_id, condition_key, condition_group, comparison)` | No duplicate condition on a price version |
| `ai_price_conditions` | `INDEX ai_price_conditions_key_value_idx` | `(condition_key, condition_value)` | Condition filtering (jsonb_ops) |
| `ai_change_candidates` | `UNIQUE ai_change_candidates_run_hash_unique` | `(collection_run_id, candidate_hash)` | **Duplicate collection idempotency** (§10 F) |
| `ai_change_candidates` | `INDEX ai_change_candidates_status_created_idx` | `(status, created_at DESC)` | Review queue |
| `ai_change_candidates` | `INDEX ai_change_candidates_supplier_status_idx` | `(supplier_id, status)` | Admin filter |
| `ai_review_logs` | `INDEX ai_review_logs_candidate_idx` | `(candidate_id, created_at DESC)` | Audit trail |

No index or constraint is added to any existing SaaS table.

## 4. Historical price version strategy (immutability)

Single append-only ledger `ai_price_versions` plus two read-only views (`ai_current_prices`, `ai_price_history`). There are no mutable "current price" columns.

Publishing a verified price change is a **single database transaction**:

1. Locate the current published version: `model_id + rate_type + conditions_digest` with `publication_status = 'published' AND effective_to IS NULL`.
2. If one exists, **close** it by setting `effective_to = new_effective_from` (the only UPDATE permitted by trigger). Do not modify `amount`, `source_url`, `verified_at`, or any other column. Capture its `id` as `parent_version_id`.
3. INSERT the new version with `parent_version_id`, `version_number = old.version_number + 1`, `amount` (`numeric`), `source_id`, `source_url`, `snapshot_id`, `effective_from = new_effective_from`, `effective_to = NULL`, `verified_at`, `reviewer_user_id`, `change_reason`, `publication_status = 'published'`, `verification_status = 'verified'`.
4. INSERT corresponding `ai_price_conditions` rows for the new version; compute `conditions_digest` from their canonical JSON.
5. Commit atomically. On any error, entire transaction rolls back, leaving current price intact (§10 E: parser failure must not overwrite an existing price).

Database-enforced immutability (`ai_price_versions_immutable` PL/pgSQL `BEFORE UPDATE OR DELETE` trigger in migration 0003):

- `DELETE` is always rejected with an exception.
- `UPDATE` is rejected unless **all** of the following hold: old row `publication_status = 'published'`, old `effective_to IS NULL`, new `effective_to IS NOT NULL`, `NEW.effective_to > OLD.effective_from`, and every other column equals its OLD value (`NEW.* IS NOT DISTINCT FROM OLD.*` except `effective_to`). This permits exactly the "close current version" transition and nothing else.
- `ai_price_conditions` has a `BEFORE UPDATE OR DELETE` trigger rejecting all mutations (conditions are part of an immutable version).
- `ai_price_snapshots` has a `BEFORE UPDATE` trigger that only allows `parse_status`/`parse_error` updates; `raw_content` and `content_hash` cannot change.

Query separation:

```sql
-- Current prices only
SELECT * FROM ai_current_prices WHERE model_id = $1;
-- Historical (superseded) prices only
SELECT * FROM ai_price_history WHERE model_id = $1 ORDER BY effective_from DESC;
-- Point-in-time reconstruction
SELECT * FROM ai_price_versions
 WHERE model_id = $1 AND publication_status = 'published'
   AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2);
```

Rejected candidates (`ai_change_candidates.status = 'rejected'`) never touch `ai_price_versions`, so current prices remain unchanged (§10 G). Re-running the same collector with identical content hits `ai_price_snapshots_run_hash_unique` / `ai_change_candidates_run_hash_unique` and creates no duplicate published change (§10 F). A page content change without a pricing change produces a new snapshot but no new `ai_price_versions` row (§10 D).

## 5. Price condition storage strategy

Hybrid normalized + digest approach:

1. **Structured rows** in `ai_price_conditions`: one row per `(price_id, condition_key, condition_group, comparison)` with `condition_value jsonb` and `value_type varchar(16)`. This keeps canonical conditions (`region`, `service_tier`, `context_length_band`, `cache_state`, `cache_write_duration`, `batch_mode`, `quantization`, `resolution`, `peak_or_off_peak`, `minimum_usage`, `currency`) queryable via indexed JSONB, while provider-specific keys can be added as data without schema changes (§4D: "Do not discard provider-specific pricing conditions").
2. **Canonical digest** `ai_price_versions.conditions_digest = SHA256(canonical_json(sorted conditions))`, empty string when no conditions. This makes the partial unique index `ai_price_current_unique` enforce "one current price per model + rate_type + condition set" and prevents mixing different regions/tiers (§10 B, C).
3. **Validation** (future Phase 3 code, not DB schema): Zod schemas validate canonical keys, `value_type`, and allowed `comparison` operators; unknown provider-specific keys are preserved verbatim but flagged `confidence`/`verification_status` until human review.
4. **Semantics**: `rate_type` + `billing_unit` + `unit_quantity` + `conditions` together define comparability. Calculator and comparison APIs must refuse to compute when required conditions are missing or incompatible units are compared (§4F, G, §10 J: missing price ≠ zero price).
5. **Traceability**: each `ai_price_versions` row has mandatory `source_id`, denormalized `source_url`, optional `snapshot_id` (raw HTML/API response) and `collection_run_id`, plus `verified_at`, `verification_status`, `confidence`, `reviewer_user_id`, `change_reason`.

## 6. Data migration plan

1. **Schema definitions**: append the 9 Drizzle table definitions, relations, and inferred types to `lib/db/schema.ts` (or add `lib/db/intelligence-schema.ts` and re-export from `lib/db/schema.ts` so `drizzle.config.ts` and existing imports keep working unchanged). Existing 7 table definitions stay untouched.
2. **Migration file**: generate `lib/db/migrations/0003_ai_intelligence_schema.sql` + `meta/0003_snapshot.json` + `_journal.json` entry via local `pnpm db:generate` (`drizzle-kit` is installed), then review/augment generated SQL with:
   - the 2 views `ai_current_prices` and `ai_price_history`,
   - the 3 immutability trigger functions (`ai_price_versions_immutable`, `ai_price_conditions_immutable`, `ai_price_snapshot_immutable`),
   - `CREATE INDEX IF NOT EXISTS` / `DO $$ ... END $$` guards consistent with migration `0002` for idempotency,
   - CHECK constraints for `amount >= 0`, `unit_quantity > 0`, `effective_to > effective_from`, `confidence` range, and "published ⇒ verified".
   - `CREATE TABLE IF NOT EXISTS` so re-application against the local DB (which has 5 recorded migrations) is safe.
3. **Apply**: `pnpm db:migrate` (uses local `drizzle-kit`, no install, no `db:push`, no `db:seed`). Drizzle compares file hashes against `drizzle.__drizzle_migrations`, applying only `0003`. No existing table or row is modified; the 2 local `credit_*` tables are left untouched.
4. **Verification tests (read/rollback-only against real PostgreSQL, using local `node` + `postgres`, no test-runner install)**:
   - T1: all 9 tables + 2 views exist; existing 7 tables + `credit_*` intact; `drizzle.__drizzle_migrations` has 6 rows.
   - T2: supplier slug uniqueness and model `(supplier_id, model_id)` uniqueness reject duplicates; same `model_id` under two different suppliers is allowed (§10 B/G uniqueness).
   - T3: NUMERIC exactness — insert `amount = 0.000015` and `unit_quantity = 1000000`, read back as exact string `'0.0000150000'` (no float rounding).
   - T4: current/historical separation — insert v1 published (`effective_to = NULL`), verify `ai_current_prices` has v1 and `ai_price_history` is empty; publish v2 by closing v1 + inserting v2 in one transaction, verify `ai_current_prices` has only v2 and `ai_price_history` has only v1; point-in-time query at midpoint returns v1.
   - T5: immutability — direct `UPDATE ai_price_versions SET amount = ...` fails with trigger exception; `DELETE FROM ai_price_versions` fails; `UPDATE ai_price_versions SET effective_to = ...` on an already-closed row fails; `UPDATE/DELETE ai_price_conditions` fails; raw snapshot content mutation fails.
   - T6: "published ⇒ verified" CHECK rejects publishing an unverified price.
   - T7: source traceability — `source_id` and `source_url` NOT NULL; inserting a price with invalid `source_id` fails FK.
   - T8: condition uniqueness — two current published rows with identical `(model_id, rate_type, conditions_digest)` fail partial unique index; different `conditions_digest` (e.g. different region) succeeds (§10 B, C).
   - T9: candidate deduplication — inserting the same `(collection_run_id, candidate_hash)` twice fails unique constraint (§10 F).
   - T10: `npx tsc --noEmit` and `pnpm build` after schema changes.
   - All data inserted by tests runs inside a transaction that is rolled back (`ROLLBACK`), leaving production/dev data unchanged.
5. **Report**: exact command outputs (including full error stacks for any failure), applied migration hash, and test pass/fail table in `docs/PHASE1_TEST_RESULTS.md`.
6. **Stop** after Phase 1; do not begin Phase 2 (provider/model management) without explicit approval.

## 7. Design approval questions

- Approve the `ai_` table prefix and 9-table split (including `ai_price_sources`, `ai_collection_runs`, `ai_price_snapshots`, `ai_change_candidates`, `ai_review_logs` now rather than in Phase 5)?
- Approve `numeric(24, 10)` precision for `amount` / `unit_quantity` and `numeric(5, 4)` for `confidence`?
- Approve the trigger-based immutability guard (closing `effective_to` is the only permitted UPDATE)?
