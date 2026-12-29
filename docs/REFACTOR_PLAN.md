# Phase 0 — Refactor Plan

Target (per `PROJECT_SPEC.md`): transform this repository into an **AI API Pricing & Cost Intelligence** platform — "Compare AI API pricing, estimate real usage costs, and track pricing changes across providers" — default English, secondary Chinese, data-driven from verified official sources.

This document is a plan only. Phase 0 made **no** code, schema, dependency, database, or global-config changes. Each subsequent phase requires explicit user approval before implementation, and ends with changed-file summary, architectural decisions, dependency proposals, test results, remaining issues, and a stop for approval (`PROJECT_SPEC.md` §9).

## 1. Non-negotiable constraints carried into every phase

- Preserve existing authentication (jose JWT + bcryptjs + OAuth), database infrastructure (PostgreSQL + Drizzle), RBAC (`platformRole`, team `owner`/`member`), i18n (URL-prefix `en`/`zh` + admin env locale), and reusable SaaS components.
- Do not replace Drizzle with Prisma or PostgreSQL with another database.
- No dependency upgrades/downgrades/installs without prior approval naming package and version (`AGENTS.md` rule 1).
- All admin mutations must be server-authorized; API routes must self-authorize because `middleware.ts` matcher excludes `/api`.
- Never invent provider names, model IDs, prices, conditions, or official URLs; never publish unverified prices; never overwrite historical price records; never use JS floating-point arithmetic for money; every price must be traceable to an official source.
- No files outside the project directory; full stack traces when reporting errors.

## 2. Phase status

| Phase | Goal | Status |
|---|---|---|
| 0 | Full codebase audit + 4 docs + baseline checks | **COMPLETE** (this delivery); awaiting approval for Phase 1 |
| 1 | Database schema and migrations | Pending approval |
| 2 | Provider and model management | Pending |
| 3 | Pricing database and calculator | Pending |
| 4 | Public frontend | Pending |
| 5 | Collection and monitoring | Pending |
| 6 | User features and billing | Pending |
| 7 | Production testing and deployment | Pending |

## 3. Architecture mapping: existing vs. target

| PROJECT_SPEC module | Build on existing | New components (planned) |
|---|---|---|
| A Provider Intelligence (`suppliers`) | `lib/db/schema.ts` style, `lib/db/migrations` workflow, `list*ForAdmin` query pattern with search/pagination | `suppliers` table + unique `slug`; admin CRUD; public provider list/detail |
| B Model Intelligence (`models`) | Drizzle relations, uniqueness conventions | `models` table with `supplier_id`, unique `(supplier_id, model_id)` and `slug`; provider-specific model rows |
| C Pricing Intelligence (`prices`) | `settings` JSONB patterns, Zod validation | `prices` table with PostgreSQL `NUMERIC` amount, `rate_type` enum/set (`input_tokens`, `output_tokens`, `cached_input_tokens`, `cache_write_tokens`, `image_output`, `audio_*`, `characters`, `gpu_second`, `request`, `other`), `billing_unit`, `effective_from/to`, `verified_at`, `source_url`, `verification_status`, `confidence`; decimal arithmetic helper |
| D Pricing Conditions | JSONB (`plans.features`, `settings.value`) | Structured/extensible conditions table + validation module (region, service_tier, context_length_band, cache_state, batch_mode, quantization, resolution, peak/off-peak, minimum_usage, currency, provider-specific keys) |
| E Price History | Immutable audit-log mindset (`activity_logs`) | Append-only versioning: close old `effective_to` + insert new version with reviewer + change reason; DB-level guard against overwriting historical rows |
| F Cost Calculator | Server Actions / API route patterns, Zod | `POST /api/intelligence/calculate`, decimal-only engine, `/calculator` page: monthly requests, avg input/output tokens, cache hit ratio, cached/batch pricing, assumptions + sources + "estimate" labeling; refuse calculation when required conditions are missing |
| G Model Comparison | SWR + RSC | `POST /api/intelligence/compare`, `/compare` page; block incompatible billing units |
| H Pricing Change Monitoring | Handwritten OAuth/fetch patterns; `undici` proxy experience | Per-provider parsers, raw snapshot storage + SHA-256 content hash, change detection, candidate validation, human review queue, domain allowlist to prevent SSRF, robots.txt/rate-limit respect, no automated publishing |
| I Administration | `app/(admin)/admin/*`, `validatedActionWithAdmin`, `requireAdmin()`, `force-dynamic` | New admin sections: suppliers, models, prices, conditions, sources, snapshots, collection runs, change candidates, review logs (search/filter/pagination/status) |
| J User Features (later) | `users`, `teams`, `plans`, Stripe infrastructure | Watchlists, saved comparisons, price alerts, user dashboard; **do not prioritize billing before public intelligence is reliable** |

## 4. Phase 1 plan (next phase, pending approval)

Goal: independent intelligence tables and migrations without breaking the 7 existing SaaS tables.

Planned deliverables:
1. Schema additions in `lib/db/schema.ts` (or a dedicated `lib/db/intelligence-schema.ts` imported by `drizzle.config.ts` via schema barrel): `suppliers`, `models`, `prices`, `price_conditions`, `price_versions`/history, `official_sources`, `price_snapshots`, `collection_runs`, `change_candidates`, `review_logs`.
2. Required indexes: supplier `slug`, `(supplier_id, model_id)`, model `slug`, price `model_id`, `rate_type`, `verification_status`, `effective_from`/`effective_to`, `source_page_id`, snapshot `created_at`; foreign keys and uniqueness constraints.
3. Monetary columns use PostgreSQL `numeric(...)` (Drizzle `numeric` / customType), never `float`/`double precision`.
4. Generate a new numbered migration through `pnpm db:generate` (or handwritten SQL matching the existing journal convention) and review the SQL before applying; do not rely on `db:push`.
5. Baseline test scaffolding proposal for approval (no install without approval) so Phase 1 can verify schema/constraints and decimal handling.
6. Document all new tables in `docs/EXISTING_ARCHITECTURE.md` (update) and report changed files + test results.

Test scenarios relevant to Phase 1 from `PROJECT_SPEC.md` §10: I (historical prices remain queryable after updates), J (missing prices never treated as zero), plus schema-level uniqueness/foreign-key checks.

## 5. Cross-cutting risks and required approvals

| Risk | Evidence from Phase 0 | Mitigation / decision needed |
|---|---|---|
| Sensitive `users` row exposure | `app/api/user/route.ts`, `app/layout.tsx:91`, `lib/db/queries.ts:34` | Introduce sanitized public user DTO; **approval needed** to modify existing business code (Phase 0 forbade it) |
| No lint / tests | `ERR_PNPM_NO_SCRIPT`; 0 test files | Propose test runner + ESLint with exact versions before Phase 1 implementation; user approval required |
| Decimal arithmetic absent | `amountCents` integer + JS `number` MRR math | Approve `decimal.js` (or approve a tested integer-scaled implementation) before Module C/F |
| Next.js canary + deprecated `middleware.ts` | Build warning; `next@15.6.0-canary.59` | Do not upgrade during refactor; use `proxy.ts` only if explicitly approved |
| Admin language dual-track | `NEXT_PUBLIC_APP_LOCALE` + `t()` computed at module import in `app/(admin)/admin/nav.tsx` | Keep convention; new admin labels must be added to both `lib/locales/en.json` and `zh.json` (401 keys each currently in parity) |
| RootLayout settings cache + metadata | `app/layout.tsx:28-40`, `generateMetadata()` returns `{}` | New public routes need their own `generateMetadata()` with canonical URLs; consider invalidating module cache on settings change |
| `/error` route missing | `app/api/stripe/checkout/route.ts:35` | Add proper error page/route when touching payment UX (requires approval to modify existing code) |
| SSRF / unverified data in collectors | No collector exists yet | Domain allowlist, robots.txt, rate limits, human approval gate built into Phase 5 from day one |

## 6. Approval gates

Phase 0 stops here. Before Phase 1 begins, confirm:
1. Whether the sanitized user DTO / security fix (S1) may be included in Phase 1 or handled separately.
2. Which test runner (if any) and decimal approach are approved for installation/implementation.
3. Confirmation that the 7 existing SaaS tables and Stripe/OAuth flows remain untouched by Phase 1 migrations.

No further work will be performed until approval is given.
