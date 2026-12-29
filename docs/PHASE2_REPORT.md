# Phase 2 — Provider and Model Intelligence Report

Status: **IMPLEMENTED AND TESTED** — Phase 2 only; stopped before Phase 3 pending approval.

## 1. Scope delivered

- Provider (supplier) CRUD + detail
- Model CRUD + detail
- Source URL management (create / update / delete / active toggle)
- Search, filter, sorting, pagination on both public and admin listings
- Verification statuses: `draft`, `pending_verification`, `verified`, `deprecated`
- Public data strictly from PostgreSQL; public visibility limited to `verified` / `deprecated` for **both** supplier and model
- No seed data and no auto-verification: schema default and Zod default are `draft`; creating a `verified` record requires explicit status plus an official source URL
- i18n (en/zh) for new navigation and UI, no emoji icons (Lucide icons only)

## 2. Changed / added files

| File | Change |
|---|---|
| `lib/db/intelligence-schema.ts` | **Modified** — `ai_suppliers.verification_status` and `ai_models.verification_status` default changed to `'draft'` |
| `lib/db/migrations/0004_breezy_praxagora.sql` | **New** — `ALTER ... SET DEFAULT 'draft'` for both tables + two CHECK constraints restricting `verification_status` to the 4 allowed values |
| `lib/db/migrations/meta/0004_snapshot.json`, `meta/_journal.json` | **New / updated** by drizzle-kit (journal idx 4) |
| `lib/intelligence/validation.ts` | **New** — Zod schemas for supplier/model/source input, `sourcePatchSchema`, `statusUpdateSchema`, query schemas, `officialUrlSchema` with SSRF host blocking, `VERIFICATION_STATUSES`, `PUBLIC_VERIFICATION_STATUSES` |
| `lib/intelligence/service.ts` | **New** — `IntelligenceError`, create/update/status/delete operations for suppliers, models and sources; dependency checks; `SOURCE_REQUIRED` enforcement; `sha256Hex` for `urlHash`; `revalidatePath` |
| `lib/intelligence/queries.ts` | **New** — `listSuppliers`, `getSupplierById`, `getSupplierBySlug`, `listModels`, `getModelById`, `getModelBySlug`, `listSources`, `getSourceById`; SQL-side search/filter/sort/pagination and public visibility filtering |
| `lib/intelligence/http.ts` | **New** — `requireAdminApi()`, `jsonOk`, `jsonError`, `parseId`, `parseJsonBody`, `searchParamsToRecord` |
| `app/api/intelligence/providers/route.ts`, `providers/[slug]/route.ts` | **New** — public supplier list/detail API |
| `app/api/intelligence/models/route.ts`, `models/[slug]/route.ts` | **New** — public model list/detail API |
| `app/api/intelligence/admin/providers/route.ts`, `providers/[id]/route.ts` | **New** — admin supplier CRUD API |
| `app/api/intelligence/admin/models/route.ts`, `models/[id]/route.ts` | **New** — admin model CRUD API |
| `app/api/intelligence/admin/sources/route.ts`, `sources/[id]/route.ts` | **New** — admin official-source CRUD API |
| `app/(admin)/admin/intelligence-actions.ts` | **New** — admin Server Actions via `validatedActionWithAdmin(z.any(), ...)` for all forms |
| `components/intelligence/status-badge.tsx`, `filter-bar.tsx`, `pagination.tsx`, `admin-forms.tsx` | **New** — shared UI components; `useActionState` forms with field-level error feedback |
| `app/(admin)/admin/providers/page.tsx`, `providers/[id]/page.tsx` | **New** — admin provider list and detail |
| `app/(admin)/admin/models/page.tsx`, `models/[id]/page.tsx` | **New** — admin model list and detail |
| `app/(admin)/admin/sources/page.tsx` | **New** — admin official-source list |
| `app/(dashboard)/providers/page.tsx`, `providers/[slug]/page.tsx` | **New** — public provider list and detail (DB-backed, canonical metadata) |
| `app/(dashboard)/models/page.tsx`, `models/[slug]/page.tsx` | **New** — public model list and detail (DB-backed, canonical metadata) |
| `app/(admin)/admin/nav.tsx` | **Modified** — added Providers / Models / Sources navigation (`Database`, `Box`, `Activity` icons) |
| `app/(dashboard)/layout.tsx` | **Modified** — added localized public Providers / Models header links |
| `lib/locales/en.json`, `lib/locales/zh.json` | **Modified** — added `adminNav.*` and `intelligence.*` keys; 462 keys in each locale, 0 missing |
| `lib/intelligence/phase2-api.check.mjs` | **New** — repeatable HTTP API + page rendering test against a running server, with full test-data cleanup |

Existing SaaS tables (`lib/db/schema.ts`), auth, OAuth, Stripe, and Phase 1 views/triggers remain unchanged. No dependencies installed; no global config changed; no files created outside the project.

## 3. Migration execution

`pnpm db:generate` produced `0004_breezy_praxagora.sql` and `0004_snapshot.json`; `pnpm db:migrate` applied it cleanly. The migration is idempotent in intent (CHECK constraints are new; defaults alter existing columns). Verified with `node lib/db/phase1-schema.check.mjs` afterwards: **22 passed, 0 failed** (`DB_TEST_EXIT=0`), confirming no regression of Phase 1 schema/triggers/views.

## 4. Test results

Command (with production server on `http://localhost:3000`):

```bash
pnpm build && pnpm start
node lib/intelligence/phase2-api.check.mjs
```

Final run: `SUMMARY: 42 passed, 0 failed`, `API_TEST_EXIT=0`.

Coverage:

| Area | Passing assertions |
|---|---|
| Permission control | P1a anonymous admin GET → `401 UNAUTHENTICATED`; P1b non-admin GET → `403 FORBIDDEN`; P1c non-admin POST → `403`; P1d/P1e admin GET models/sources → `200`; P11g unauthenticated `/admin/providers` → `307` redirect |
| Creation & status defaults | P2a verified supplier created with `lastVerifiedAt`; P2b omitted status defaults to `draft` (never auto-verified); P2c/P2d/P2e verification-status-only PATCH to `verified` on supplier/model enforced |
| Duplicate & invalid references | P3 duplicate supplier slug → `409 DUPLICATE`; P6 nonexistent `supplierId` → `400 INVALID_SUPPLIER`; P7b duplicate `model_id` within same supplier → `409 DUPLICATE`; P7c same `model_id` under different supplier allowed; P9b duplicate source URL for supplier → `409` |
| Invalid / unsafe source URLs | P4.1 `javascript:alert(1)`, P4.2 `http://127.0.0.1/pricing`, P4.3 `http://localhost/pricing`, P4.4 `ftp://example.invalid/p` all → `400`; P7d model `sourceUrl` `http://10.0.0.1/docs` → `400`; P9c metadata IP `http://169.254.169.254/latest/meta-data` → `400` |
| Source-required verification | P7e `verified` model with `sourceUrl: null` → `400 SOURCE_REQUIRED`; `verified` supplier requires `pricingUrl`, `verified` model requires `sourceUrl` |
| Public visibility | P5a draft supplier detail → `404`; P5b verified supplier visible; P5c public `verificationStatus=draft` returns 0 rows; P8b verified model visible; P8c draft model (with draft supplier) → `404`; P10e public search excludes drafts |
| Source URL management | P9a source created with SHA-256 `urlHash`; P9d partial `PATCH { isActive: false }` → `200` with `isActive === false` |
| Search / filter / sort / pagination | P10a disjoint sorted pages (`total=7`, `totalPages=4`, `overlap=0`); P10b ascending name order; P10c `page=0` → `400`; P10d exact `q` search; P10e public exclusion of drafts |
| Page rendering | P11 `/providers`, `/models`, `/providers/[slug]`, `/models/[slug]`, `/zh/providers`, P11f DB data in public detail, P11h DB data in admin `/admin/providers` all → `200` |
| Cleanup | P12 all test suppliers/models/sources deleted via admin DELETE endpoints, remaining = `0`; DB counts `ai_suppliers/ai_models/ai_price_sources/ai_price_versions = 0/0/0/0` |

TypeScript and build:

```text
npx tsc --noEmit  → TSC_EXIT=0
pnpm build        → BUILD_EXIT=0 (41 routes generated)
```

Build warnings are unchanged from Phase 0: `middleware.ts` deprecation, `baseline-browser-mapping` staleness, and module-level i18n/oauth log lines. `pnpm run lint` remains unavailable (`ERR_PNPM_NO_SCRIPT`) with no ESLint dependency or config installed (AGENTS.md rule 1).

## 5. Failures encountered during test development (resolved)

1. **P7e returned `VALIDATION_ERROR` instead of `SOURCE_REQUIRED`**: `optionalOfficialUrlSchema` in `lib/intelligence/validation.ts` accepted `''` or an official URL but rejected `null`, so Zod failed before the service-level check. Fixed by adding `z.null()` to the union and normalizing `null`/`''`/`undefined` to `null`.
2. **P9d partial source PATCH returned `400`**: `updateSource()` called the full `sourceInputSchema.parse({ ...raw, id })`, requiring `supplierId`, `url`, etc., even for `PATCH { isActive: false }`. Added `sourcePatchSchema = sourceInputSchema.partial().omit({ id: true })` and rewrote `updateSource()` to load the existing row, merge only provided fields, re-check `supplierId`, and recompute `urlHash` only when `url` changes.
3. **`TS7053` in `lib/intelligence/queries.ts`**: `db.select({ value: count() })` returns a single object, not an array; changed `priceRows[0].value` to `priceRows.value`.
4. **Empty `<select>` in `components/intelligence/filter-bar.tsx` for sources**: added `action`/`qValue` props and conditional rendering for status/sort selects.
5. **Locale here-doc write failure / public providers page messy first draft**: rewrote via `Edit`/`Write` tools and verified en/zh key parity (462/462).

## 6. Architecture & security notes

- **API response contract**: success `{ data }`, failure `{ error: { code, message, details? } }`. Admin API routes call `requireAdminApi()` themselves because `middleware.ts` excludes `/api`; Server Actions use `validatedActionWithAdmin`.
- **Verification status integrity**: DB CHECK constraints + Zod enum + Service rules (`SOURCE_REQUIRED` + auto `lastVerifiedAt` when status is `verified`, cleared otherwise for non-verified). Status-only PATCH routes exist alongside full update routes.
- **SSRF protection**: `officialUrlSchema` rejects non-http(s), credentials in URL, localhost / `.local` / `.internal`, private and link-local IPv4, and loopback / ULA / link-local IPv6. (Note: this is URL-string validation, not DNS-resolution blocking.)
- **Delete safety**: suppliers with models or sources, models with price versions, and sources referenced by price versions return `409 DEPENDENCIES_EXIST`.
- **Public vs admin data**: public queries apply `inArray(verificationStatus, ['verified', 'deprecated'])` to suppliers and enforce the same on the model's supplier; detail resolvers return `null` → `404`/`notFound()` otherwise.

## 7. Outstanding items (not addressed in Phase 2)

- Phase 0 high-risk finding S1 has been **resolved** (separate post-Phase-2 fix): `getPublicUser()` / `PublicUser` allowlist now backs `/api/user` and the root layout SWR fallback; regression check `node lib/auth/s1-public-user.check.mjs` passed 9/9, and Phase 2's 42/42 checks still pass.
- Phase 0 finding on Stripe `createCheckoutSession()` accepting unchecked `priceId` remains open.
- No price ingestion, price versions, calculators, cost comparison, or signal detection yet — those belong to Phases 3–7.

Phase 2 stops here. Awaiting approval before Phase 3.
