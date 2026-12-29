# Phase 3 — Unified Pricing Domain Model

This document defines the single canonical model used by **pricing storage, condition selection, cost calculation, model comparison, and workload estimation**. It is written before the calculator implementation so that every component shares the same semantics.

## 1. Non-negotiable invariants

1. **Decimal only.** Every monetary value is carried as a decimal string and computed with an exact `BigInt` fixed-point engine (`lib/pricing/decimal.ts`, scale `10^18`, `HALF_UP`). JavaScript `number` is never used for money or unit quantities.
2. **No cross-unit addition of raw rates.** A stored `amount` is always interpreted as `amount` per `unitQuantity` `billingUnit`. The calculator first converts each selected rate into a normalized **cost in a single currency**, and only sums those costs. Raw amounts of different `billingUnit`/`unitQuantity` are never summed.
3. **No cross-currency arithmetic or comparison.** `Money` carries an ISO-4217 currency code. Addition, subtraction, and numeric comparison require identical currencies; otherwise `CURRENCY_MISMATCH` is returned. No implicit FX conversion exists.
4. **Missing price ≠ 0.** Any missing required rate produces `MISSING_PRICE` and an incomplete result; no line item is fabricated with amount `0`.
5. **Cache is separate.** `cached_input_tokens` and `cache_write_tokens` never fall back to `input_tokens`. Cache hit ratio splits only `inputTokens` into cached/uncached workloads; explicit `cachedInputTokens` wins over the ratio.
6. **Conditions participate in selection.** Price selection requires exact agreement between the price's structured conditions and the requested workload conditions (canonical keys plus preserved `other.*` keys). Missing or extra conditions yield `MISSING_CONDITION` / `AMBIGUOUS_PRICE`, never a silent default.
7. **Price history is append-only.** Published rows can only be closed by setting `effective_to` (DB trigger enforced). Publishing a change closes the current version and inserts a successor in one transaction; prior versions remain queryable through `ai_price_history` and point-in-time queries.
8. **Every result is traceable.** Every line item and every displayed rate includes `sourceUrl`, `verifiedAt`, `priceVersionId`, `versionNumber`, `conditions`, `confidence`, and `changeReason` where present. All results are explicitly labeled as estimates.

## 2. Canonical rate types

| `rateType` | Canonical `billingUnit` | Typical `unitQuantity` | Workload input | Comparability key |
|---|---|---|---|---|
| `input_tokens` | `token` | `1000000` | `inputTokens` (uncached) | `token:input` |
| `output_tokens` | `token` | `1000000` | `outputTokens` | `token:output` |
| `cached_input_tokens` | `token` | `1000000` | `cachedInputTokens` | `token:cached_input` |
| `cache_write_tokens` | `token` | `1000000` | `cacheWriteTokens` | `token:cache_write` |
| `image_output` | `image` | `1` | `imageOutput` | `image:output` |
| `audio_input` | `audio_input_unit` | `1` | `audioInput` | `audio:input` |
| `audio_output` | `audio_output_unit` | `1` | `audioOutput` | `audio:output` |
| `audio_minute` | `audio_minute` | `1` | `audioMinute` | `audio:minute` |
| `characters` | `character` | `1000000` | `characters` | `character` |
| `gpu_second` | `gpu_second` | `1` | `gpuSecond` | `gpu_second` |
| `request` | `request` | `1` | `request` | `request` |
| `other` | `other` | `1` | *(not auto-calculated)* | `other` |

`unitQuantity` is always read from the database row; the table above is only a canonical guide for validation and comparability. `other` prices are stored and displayed but never silently turned into a cost line item. Non-token rates (`image_output`, `audio_*`, `gpu_second`, `characters`, `request`) keep their own billing units and are never converted into token prices.

## 3. Money and price rate

```ts
type Money = { amount: string; currency: string }; // decimal string, uppercase ISO-4217

type PriceRate = {
  priceVersionId: number;
  versionNumber: number;
  modelId: number;
  supplierId: number;
  rateType: RateType;
  amount: string;               // numeric(24,10) as decimal string
  currency: string;             // 3-letter ISO-4217
  billingUnit: string;          // canonical or provider-specific unit
  unitQuantity: string;         // numeric(24,10) > 0, denominator
  conditions: PricingCondition[];
  conditionsDigest: string;     // SHA-256 of canonical JSON, '' when empty
  effectiveFrom: string;        // ISO-8601
  effectiveTo: string | null;   // null = open/current
  verifiedAt: string;           // ISO-8601
  verificationStatus: 'verified' | 'unverified';
  confidence: string | null;    // numeric(5,4)
  sourceId: number;
  sourceUrl: string;
  reviewerUserId: number | null;
  changeReason: string | null;
};
```

Only `publication_status = 'published' AND verification_status = 'verified'` rows enter public calculation and comparison. Draft/unverified prices are admin-only and never affect estimates.

## 4. Structured pricing conditions

Canonical keys: `region`, `service_tier`, `context_length_band`, `cache_state`, `cache_write_duration`, `batch_mode`, `quantization`, `resolution`, `peak_or_off_peak`, `minimum_usage`, `currency`.

Provider-specific keys are preserved verbatim under the `other.<key>` namespace (`^other\.[a-z0-9_.:-]{1,48}$`), so no pricing condition is discarded.

```ts
type PricingCondition = {
  key: string;                 // canonical key or other.*
  value: string | number | boolean | string[] | [number, number];
  valueType: 'string' | 'number' | 'boolean' | 'string_array' | 'number_range';
  comparison: 'eq' | 'in' | 'gte' | 'lte' | 'range';
  group: string;               // default 'default'; allows independent condition groups
};
```

Canonical JSON for digest and matching: conditions sorted by `(group, key, comparison)`, values normalized (`string`, `number` as decimal string, `boolean`, arrays preserving order for `in` or sorted for `range`). Digest is `SHA-256(JSON.stringify(canonicalArray))`, or `''` for an empty set. This is the same digest stored in `ai_price_versions.conditions_digest` and enforced by `ai_price_current_unique`.

**Selection rule**: for a candidate price row, its condition set must be *equivalent* to the requested condition set for the relevant `rateType` — no unsatisfied price condition and no unmatched requested condition. This guarantees that a US-region price is never applied to an EU request, a standard-tier price is never applied to a priority-tier request, and a batch price is never applied to a synchronous request (§10 B, C).

## 5. Workload and calculation result

```ts
type WorkloadInput = {
  monthlyRequests: string;       // positive integer decimal string, default '1'
  inputTokens: string;           // uncached input tokens per request (or pre-split total when cacheHitRatio is set)
  outputTokens: string;
  cachedInputTokens?: string;    // explicit value overrides cacheHitRatio split
  cacheWriteTokens?: string;
  imageOutput?: string;
  audioInput?: string;
  audioOutput?: string;
  audioMinute?: string;
  characters?: string;
  gpuSecond?: string;
  request?: string;              // billable requests per call, default '1'
  cacheHitRatio?: string;        // decimal in [0,1]
  conditions: Record<string, string | number | boolean | string[]>;
  at?: string;                   // optional ISO-8601 point-in-time query
};
```

Derived cost formulas (all `Decimal` operations, `HALF_UP` at scale `10^18`):

- `unitCost(rate, quantity) = quantity * rate.amount / rate.unitQuantity`
- `costPerRequest = Σ unitCost(selectedRate[rateType], workloadQuantity[rateType])`
- `monthlyCost = costPerRequest * monthlyRequests`
- `dailyCost = monthlyCost / 30`
- `costPer1000Requests = costPerRequest * 1000`

Cache split: when `cacheHitRatio` is set and `cachedInputTokens` is omitted, `cached = roundToInteger(inputTokens * cacheHitRatio)` (HALF_UP) and `uncached = inputTokens - cached`. An explicit `cachedInputTokens` always wins.

Required rates: every calculated rate type with a positive workload quantity (except `request`) must have a matching verified published rate, otherwise `MISSING_PRICE` or `MISSING_CONDITION`. The `request` rate is optional — it is included only when a matching verified published `request` rate exists; absence never fabricates a zero charge.

`CalculationResult` contains `status: 'ok' | 'incomplete'`, `isEstimate: true`, `currency`, `lineItems` (each carrying full `PriceProvenance`), `issues`, `assumptions`, and the derived costs. When `status = 'incomplete'`, cost fields are `null` — never `0`.

Diagnostics codes: `MISSING_PRICE`, `MISSING_CONDITION`, `AMBIGUOUS_PRICE`, `CURRENCY_MISMATCH`, `UNIT_INCOMPATIBLE`, `INVALID_WORKLOAD`, `SOURCE_NOT_VERIFIED`.

## 6. Comparison and workload estimation

- **Model comparison** evaluates a common `WorkloadInput` against each selected model independently. Rates are compared side-by-side only when `rateType`, `billingUnit`, `unitQuantity`, `conditionsDigest`, and `currency` all match; otherwise `UNIT_INCOMPATIBLE` is reported and no numeric rate comparison is made.
- Cost difference and percentage between two estimates require the same currency: `difference = B.monthlyCost - A.monthlyCost`, `differencePercent = difference / A.monthlyCost * 100` (null when baseline is 0).
- **Workload cost estimation** reuses the same `WorkloadInput` with `monthlyRequests` across selected models to produce provider/model cost totals and rank them. Incompatible or incomplete models are listed separately, never ranked with an invented `0`.

## 7. API contract

- `GET /api/intelligence/prices` — public published prices with `modelSlug`, `rateType`, `currency`, `conditions`, `at`, `includeHistory`, pagination.
- `POST /api/intelligence/calculate` — single model cost estimate with assumptions, issues, provenance.
- `POST /api/intelligence/compare` — multi-model comparison and workload cost ranking.
- Admin: `GET/POST /api/intelligence/admin/prices`, `GET /api/intelligence/admin/prices/[id]`, `GET /api/intelligence/admin/prices/[id]/history`, `POST /api/intelligence/admin/prices/[id]/publish`. Because the price ledger is append-only (DB triggers forbid UPDATE/DELETE on `ai_price_versions` and `ai_price_conditions`), there are intentionally no PATCH/DELETE price endpoints — corrections are made by publishing a new version.

All responses use `{ data }` or `{ error: { code, message, details? } }`. Admin price mutations call `requireAdminApi()` server-side.
