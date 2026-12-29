# Phase 4 — Public Website Report

Status: **IMPLEMENTED AND TESTED** — Phase 4 only; stopped before Phase 5 pending review.

## 1. Design system (data product, no generic SaaS gradients)

Shared primitives in `components/public/`:
- `page-header.tsx` — compact eyebrow + title + description + right-aligned monospace metadata, flat bottom border.
- `stat-strip.tsx` — 2/4-column KPI cells with thin dividers, `font-mono tabular-nums`.
- `price-table.tsx` — dense horizontally scrollable price grid (`text-[13px]`, `px-3 py-2.5`, sticky-free crisp header, `min-w-[860px]`), `ConditionChips` showing every structured condition with operator/value/group, `SourceProvenance` showing official source URL, version number, verification date, confidence and change reason.
- Palette remains neutral ink/white (`gray-50/100/200/900`) with restrained `orange-600/700` links and `border-t-2` accents; **zero `bg-gradient-*` classes** on public pages. Lucide icons only; no emoji icons.

## 2. Pages delivered (10 pages, English-first + Chinese)

| Page | Route | Data source / SEO |
|---|---|---|
| Homepage | `/` | `listSuppliers`, `listModels`, `listPrices` (Server Components); KPI strip, latest published price table, provider directory, methodology pillars; canonical `/` |
| Providers | `/providers` | `listSuppliers(publicOnly)`; dense table + filter/sort/pagination; canonical `/providers` |
| Provider Detail | `/providers/[slug]` | `getSupplierBySlug` + `getPublicPriceRows({supplierId})`; specs, model list, full price table with conditions/provenance; canonical `/providers/[slug]` |
| Models | `/models` | `listModels(publicOnly)`; dense table with provider, modality, context window, source URL, verified date; canonical `/models` |
| Model Detail | `/models/[slug]` | `getModelBySlug` + `getPublicPriceRows({modelId})`; specs, official source, full price table; canonical `/models/[slug]` |
| Compare | `/compare` | model list from DB; `POST /api/intelligence/compare` with exact decimal ranking, rate comparison, issues, assumptions; canonical `/compare` |
| Calculator | `/calculator` | model list from DB; `POST /api/intelligence/calculate` with line items, provenance, assumptions, issues; canonical `/calculator` |
| Changes | `/changes` | `listPrices(includeHistory: true, publicOnly)`; chronological versions with previous amount, exact Decimal delta, conditions, source, verified date; canonical `/changes` |
| Methodology | `/methodology` | 6-section editorial policy (verification, provenance, decimal, conditions, history, estimates); canonical `/methodology` |
| About | `/about` | mission, data principles, navigation links; canonical `/about` |

SEO routes:
- `app/sitemap.ts` — `export const dynamic = 'force-dynamic'`; reads public supplier/model slugs from PostgreSQL and emits EN + `/zh` URLs with `alternates.languages`.
- `app/robots.ts` — allows public pages, disallows `/admin`, `/dashboard`, `/api`, references `sitemap.xml`.
- Navigation in `app/(dashboard)/layout.tsx` and `app/(admin)/admin/nav.tsx` updated; `app/(dashboard)/page.tsx` replaced the generic "Build Your SaaS" starter landing with the DB-driven homepage (the previous `terminal.tsx` file was left intact but is unused).

No real prices are hardcoded in any component; all displayed price data comes from published verified `ai_price_versions` rows via Server Components or APIs.

## 3. Changed / added files

- **New**: `components/public/{page-header,stat-strip,price-table}.tsx`; `app/(dashboard)/{changes,methodology,about}/page.tsx`; `app/sitemap.ts`, `app/robots.ts`; `lib/intelligence/phase4-pages.check.mjs`.
- **Rewritten / upgraded**: `app/(dashboard)/page.tsx`, `providers/page.tsx`, `providers/[slug]/page.tsx`, `models/page.tsx`, `models/[slug]/page.tsx`, `calculator/page.tsx`, `compare/page.tsx`, `app/(dashboard)/layout.tsx`.
- **Modified**: `lib/pricing/queries.ts` (added `getPublicPriceRows`), `lib/locales/en.json`, `lib/locales/zh.json` (+56 keys; 593/593 aligned, 0 missing).
- **No dependencies installed, no database migration added.**

## 4. Per-page verification results

Command: `node lib/intelligence/phase4-pages.check.mjs` (against `pnpm start` production server; creates an isolated verified provider/model/source + v1/v2 published price fixture, checks all pages, then removes all fixtures).

Result: **`SUMMARY: 32 passed, 0 failed`**, `PAGES_TEST_EXIT=0`.

For each of the 10 pages × 2 locales (`en`, `zh` → 20 page checks):
- `200` response, `<title>` present, correct `<html lang>`, correct `rel="canonical"` path, no `bg-gradient-*` classes, no leftover starter template text, and DB-driven content (provider/model/price) present where expected.

| Locale | Pages verified |
|---|---|
| `en` | `/`, `/providers`, `/providers/[slug]`, `/models`, `/models/[slug]`, `/compare`, `/calculator`, `/changes`, `/methodology`, `/about` — all `200` |
| `zh` | `/zh`, `/zh/providers`, `/zh/providers/[slug]`, `/zh/models`, `/zh/models/[slug]`, `/zh/compare`, `/zh/calculator`, `/zh/changes`, `/zh/methodology`, `/zh/about` — all `200` |

Additional assertions:
- `DATA` on `/`, provider detail, model detail and `/changes`: structured condition (`region=us-east`) visible, official source URL visible, verified timestamp visible, responsive `overflow-x-auto` table wrapper present.
- `SEO sitemap.xml`: `200`, includes static + DB-driven localized provider/model URLs and `/zh/about`.
- `SEO robots.txt`: `200`, exposes sitemap and disallows `/admin`.
- `CLEANUP`: `ai_suppliers/ai_models/ai_price_sources/ai_price_versions/ai_price_conditions = 0/0/0/0/0`.

Full regression suite (all passing):

| Suite | Result |
|---|---|
| `npx tsc --noEmit` | `TSC_EXIT=0` |
| `pnpm build` | `BUILD_EXIT=0`, 52 routes incl. dynamic `/sitemap.xml` and static `/robots.txt` |
| Phase 4 per-page checks | `32 passed, 0 failed` |
| Phase 3 independent calculator benchmark | `31 passed, 0 failed` |
| Phase 3 DB/API integration | `38 passed, 0 failed` |
| Phase 2 API | `42 passed, 0 failed` |
| S1 user payload | `9 passed, 0 failed` |
| Phase 1 schema | `22 passed, 0 failed` |

**Total: 174 assertions passed, 0 failed.**

Screenshots: `agent-browser open` was attempted for per-page screenshots but hung without launching a browser in this environment (no Chromium/Playwright installation; no dependencies installed per AGENTS.md rule 1). The repeatable per-page HTML/metadata/data verification above is provided instead, as permitted by the request.

## 5. Issues encountered & resolved

1. `app/sitemap.ts` was initially prerendered as static (`○ /sitemap.xml`), which would omit DB-driven provider/model slugs added after build. Added `export const dynamic = 'force-dynamic'` and confirmed `ƒ /sitemap.xml`.
2. `/models` list item type does not carry `publishedPriceCount`; replaced that column with the official source URL column, satisfying the source visibility requirement without an extra N+1 query.
3. Build warnings unchanged from baseline (`middleware.ts` deprecation, `baseline-browser-mapping` staleness, module-level i18n/oauth logs). `pnpm run lint` remains unavailable (`ERR_PNPM_NO_SCRIPT`).

## 6. Remaining issues (outside Phase 4)

- No official provider prices in the database yet (per PROJECT_SPEC rule 11, no fake seed prices), so public tables render explicit empty states until verified data is ingested.
- Structured data (JSON-LD) is intentionally omitted until semantically valid pricing/FAQ markup can be backed by real verified records.
- Phase 5 still needs provider-specific collectors, snapshot parsing, change candidates and review approval; `/changes` currently reflects the published price-version ledger rather than collector review tasks.
- Phase 6 user features (watchlists, alerts, saved comparisons) and Phase 0 S4 (Stripe `priceId` validation) remain open.

Phase 4 stops here. Awaiting review and approval before Phase 5.
