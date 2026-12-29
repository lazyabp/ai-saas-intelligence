# Phase 3 — Pricing Intelligence and Cost Calculator Report

Status: **IMPLEMENTED AND TESTED** — Phase 3 only; stopped before Phase 4 pending review.

## 1. Unified Pricing Domain Model (defined before implementation)

`docs/PHASE3_PRICING_DOMAIN_MODEL.md` + `lib/pricing/{decimal,conditions,domain}.ts` define the single canonical model shared by storage, selection, calculation and comparison:

- **12 canonical rate types**: `input_tokens`, `output_tokens`, `cached_input_tokens`, `cache_write_tokens`, `image_output`, `audio_input`, `audio_output`, `audio_minute`, `characters`, `gpu_second`, `request`, `other`. Each maps to a canonical `billingUnit`, comparability key and workload field. `unitQuantity` is always read from the DB row (never assumed).
- **Decimal engine** (`lib/pricing/decimal.ts`): `BigInt` fixed-point at scale `10^18`, `HALF_UP`, inputs restricted to ≤10 fractional digits (matching `numeric(24,10)`). Rejects JS `number` inputs that are not safe integers. `Money` helpers enforce identical ISO-4217 currencies for addition, subtraction and comparison.
- **Structured conditions** (`lib/pricing/conditions.ts`): canonical keys (`region`, `service_tier`, `context_length_band`, `cache_state`, `cache_write_duration`, `batch_mode`, `quantization`, `resolution`, `peak_or_off_peak`, `minimum_usage`, `currency`) plus preserved extensible `other.<key>` namespace. Supports `eq`, `in`, `gte`, `lte`, `range`; canonical JSON digest (SHA-256) matches `ai_price_versions.conditions_digest`. Price selection requires **strict equivalence** between price conditions and requested conditions — no silent defaults.
- **Result contract** (`lib/pricing/domain.ts`): `CalculationResult` / `ComparisonResult` always carry `isEstimate: true`, `assumptions`, `issues`, and per-line `PriceProvenance` (`priceVersionId`, `versionNumber`, `sourceUrl`, `verifiedAt`, `conditions`, `conditionsDigest`, `confidence`, `changeReason`, `effectiveFrom`). Incomplete results have `null` costs, never `0`.

## 2. Non-negotiable rule enforcement

| Rule | Implementation |
|---|---|
| 1. Decimal calculation | `Decimal` (`BigInt`, scale `10^18`, `HALF_UP`); no JS float money operations anywhere |
| 2. No direct addition of different units | Each rate is converted to normalized currency cost via `quantity * amount / unitQuantity`; only same-currency costs are summed; comparison marks mismatched units `UNIT_INCOMPATIBLE` |
| 3. No cross-currency comparison | `assertSameCurrency` / `sumMoney` throw; comparison produces `CURRENCY_MISMATCH` and no ranking |
| 4. Missing price ≠ zero | `MISSING_PRICE` / `MISSING_CONDITION` → `status: 'incomplete'`, all cost fields `null` |
| 5. Cache separate from normal input | Dedicated `cached_input_tokens` and `cache_write_tokens` rates; no fallback to `input_tokens`; `cacheHitRatio` splits `inputTokens` into cached (HALF_UP integer) + uncached |
| 6. Conditions affect selection | `matchConditions()` strict equivalence over canonical + `other.*` keys |
| 7. History immutable | Phase 1 DB triggers unchanged; `publishPriceChange()` closes old version (`effective_to` only) and inserts successor (`parent_version_id`, `version_number + 1`) in a single transaction |
| 8. Provenance & assumptions | Every result includes source URL, verification time, conditions, confidence, change reason and explicit estimate banner |

## 3. Changed / added files

**Domain & engine**
- `lib/pricing/decimal.ts`, `lib/pricing/conditions.ts`, `lib/pricing/domain.ts`, `lib/pricing/validation.ts`, `lib/pricing/calculator.ts` — **New** — decimal engine, condition canonicalization/matching, domain types, Zod validation, calculation/comparison engine (pure modules).
- `lib/pricing/queries.ts` — **New** — `listPrices`, `getPriceById`, `listPriceHistory`, `getModelRateSetsForCalculation`, DB-level allowlist of public verified/published rows, normalized numeric strings, `attachConditions`.
- `lib/pricing/service.ts` — **New** — `createPrice`, `publishPriceChange`, source/supplier consistency, canonical digest, transactional version publication, revalidation.

**APIs**
- `app/api/intelligence/prices/route.ts` — public price list/filter/pagination/point-in-time.
- `app/api/intelligence/calculate/route.ts`, `compare/route.ts` — public calculator and comparison (Zod validated).
- `app/api/intelligence/admin/prices/route.ts`, `[id]/route.ts`, `[id]/history/route.ts`, `[id]/publish/route.ts` — admin pricing with `requireAdminApi()`. No PATCH/DELETE price routes exist by design (append-only ledger).

**UI**
- `app/(admin)/admin/pricing-actions.ts`, `app/(admin)/admin/prices/page.tsx`, `app/(admin)/admin/prices/[id]/page.tsx` — admin price creation, lineage/history view, publish-change form.
- `components/pricing/admin-forms.tsx`, `components/pricing/workload-fields.tsx`, `calculator-form.tsx`, `compare-form.tsx` — **New** — Lucide/SVG icons only, accessible labeled controls.
- `app/(dashboard)/calculator/page.tsx`, `app/(dashboard)/compare/page.tsx` — SSR public pages with dynamic metadata and canonical URLs; all model/price data from DB (no hardcoded prices).
- `app/(admin)/admin/nav.tsx`, `app/(dashboard)/layout.tsx` — added Prices / Calculator / Compare navigation.
- `lib/locales/en.json`, `lib/locales/zh.json` — added `pricingIntel.*` (67 keys), `adminNav.prices`, `nav.calculator`, `nav.compare`, `intelligence.detail`; 537/537 keys aligned in both locales.

**Tests & docs**
- `lib/pricing/phase3-calculator.check.mjs` — **New** — independent BigInt reference oracle benchmark + boundary tests (in-memory TS transpile via existing `typescript` package).
- `lib/pricing/phase3-db-api.check.mjs` — **New** — DB/API integration suite with full cleanup.
- `docs/PHASE3_PRICING_DOMAIN_MODEL.md`, `docs/PHASE3_REPORT.md` — **New**.

**No database migration was required** in Phase 3: Phase 1's `ai_price_versions` and `ai_price_conditions` tables already cover pricing, conditions, sources and immutable history. No dependencies were installed or upgraded (AGENTS.md rule 1).

## 4. Test results (real outputs)

| Suite | Command | Result |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | `TSC_EXIT=0` |
| Production build | `pnpm build` | `BUILD_EXIT=0`, 49 routes generated |
| Independent benchmark & boundaries | `node lib/pricing/phase3-calculator.check.mjs` | `SUMMARY: 31 passed, 0 failed` |
| Phase 3 DB & API integration | `node lib/pricing/phase3-db-api.check.mjs` | `SUMMARY: 38 passed, 0 failed` |
| Phase 2 regression | `node lib/intelligence/phase2-api.check.mjs` | `SUMMARY: 42 passed, 0 failed` |
| S1 regression | `node lib/auth/s1-public-user.check.mjs` | `SUMMARY: 9 passed, 0 failed` |
| Phase 1 schema regression | `node lib/db/phase1-schema.check.mjs` | `SUMMARY: 22 passed, 0 failed` |

**Total: 142 assertions passed, 0 failed.**

Independent benchmark highlights:
- All 11 calculable rate types verified line-by-line against a standalone BigInt oracle (`3.5/1M tokens × 12345`, `0.000725/gpu_second × 3600`, `0.06/audio_minute × 12.5`, etc.): exact daily/monthly/per-1000 totals.
- 1,000 full 11-rate workload calculations completed in 31 ms.
- Boundaries: `0.1+0.2=0.3`, `1/3` HALF_UP, rejection of JS floats and >10 fractional digits, currency mismatch, cache split (`1001 × 0.2 → 200 cached / 801 uncached`), missing cached price (§10 A/J), region mismatch (§10 B), service tier mismatch (§10 C), ambiguous prices, operator/digest canonicalization, point-in-time history (§10 I), comparison ranking with exact difference/percent, incompatible billing units.

DB/API integration highlights:
- Permissions `401`/`403` on anonymous/non-admin admin price read, create and publish (§10 H).
- Invalid `billingUnit` and publishing unverified prices rejected `400`; duplicate current published price `409 DUPLICATE_CURRENT_PRICE`; draft/unverified prices hidden from public APIs.
- `/api/intelligence/calculate` exact result `2.73/request`, `27.3/month` (10 requests), `0.91/day`, `2730/1000 requests`, with full provenance; region mismatch and missing cached price yield `incomplete` + `null` costs.
- `/api/intelligence/compare` exact ranking (`27.3` vs `54.6`), difference `27.3` and `100%`.
- `POST .../publish` creates v2 with `parentVersionId`, closes v1 (`effective_to` set, amount `'3'` unchanged); `/history` separates current/history; point-in-time `at` returns `2.73` (v1), current returns `3.63` (v2); direct DB `UPDATE` of historical amount blocked by trigger (`ai_price_versions is immutable: only an open published version may be closed`).
- Public `/calculator`, `/compare`, `/zh/calculator` → `200`; `/admin/prices` anonymous → `307`, admin detail renders DB history → `200`.
- Cleanup removed all test fixtures: DB counts `ai_suppliers/ai_models/ai_price_sources/ai_price_versions/ai_price_conditions = 0/0/0/0/0`.

### Failures encountered during test development (resolved)
1. Independent oracle initially double-shifted fixed-point scale (`1e8`), producing values off by `1e8`; removed the extra shift. Daily oracle divided by `30n * P` instead of `30n`; corrected.
2. `mapPriceRate` passed DB `numeric(24,10)` strings with trailing zeros (`'4.0000000000'`); normalized via `Decimal.toString()` so domain API strings are canonical (`'4'`).
3. `mapPriceRate` omitted `parentVersionId`, so lineage was invisible in API responses (caught by P8a); added `parentVersionId` to `PriceRate` and mapping.
4. P8e expected the `only effective_to may be updated` message, but a closed version is rejected earlier by `only an open published version may be closed`; assertion now checks the immutability trigger prefix.
5. Test cleanup `node -e` mixed CommonJS `require` with top-level `await` (`ERR_AMBIGUOUS_MODULE_SYNTAX`); wrapped in an async IIFE. Leftover records from that failed cleanup run were explicitly removed before re-running.

Build warnings remain identical to the Phase 0 baseline (`middleware.ts` deprecation, `baseline-browser-mapping` staleness, module-level i18n/oauth logs). `pnpm run lint` remains unavailable (`ERR_PNPM_NO_SCRIPT`) with no ESLint dependency installed.

## 5. Remaining issues (outside Phase 3)

- No official provider prices exist in the database yet — Phase 3 introduces **no seed/fake prices** (per PROJECT_SPEC rule 11). Public calculator/compare pages render empty states until verified prices are ingested through admin APIs or Phase 5 collection/review.
- Phase 5 still needs provider-specific collectors, snapshot parsing, change candidates and human review approval workflow (`ai_change_candidates`, `ai_review_logs`, `ai_price_snapshots`, `ai_collection_runs` tables already exist).
- Sitemap, `/changes`, `/methodology`, `/about` pages and user watchlists/alerts belong to Phase 4/6.
- Phase 0 finding on Stripe `createCheckoutSession()` unchecked `priceId` (S4) remains open.

Phase 3 stops here. Awaiting review and approval before Phase 4.
