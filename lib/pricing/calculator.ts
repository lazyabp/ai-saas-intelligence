import { Decimal } from './decimal';
import { matchConditions, requestedToConditions } from './conditions';
import {
  RATE_TYPE_META,
  type CalculationAssumptions,
  type CalculationIssue,
  type CalculationResult,
  type ComparisonResult,
  type LineItem,
  type ModelComparisonEntry,
  type PriceRate,
  type RateComparisonRow,
  type RateType,
  type Workload
} from './domain';

const CALCULATED_RATE_TYPES = Object.keys(RATE_TYPE_META).filter(
  (r): r is RateType => r !== 'other'
) as RateType[];
const REQUIRED_RATE_TYPES = CALCULATED_RATE_TYPES.filter((r) => r !== 'request');
const DAYS_PER_MONTH = Decimal.from('30');
const THOUSAND = Decimal.from('1000');
const HUNDRED = Decimal.from('100');

export type ModelRateSet = {
  modelSlug: string;
  modelName: string;
  providerSlug: string;
  providerName: string;
  rates: PriceRate[];
};

function provenanceFrom(rate: PriceRate) {
  return {
    priceVersionId: rate.priceVersionId,
    versionNumber: rate.versionNumber,
    sourceUrl: rate.sourceUrl,
    verifiedAt: rate.verifiedAt,
    conditions: rate.conditions,
    conditionsDigest: rate.conditionsDigest,
    confidence: rate.confidence,
    changeReason: rate.changeReason,
    effectiveFrom: rate.effectiveFrom
  };
}

export function buildAssumptions(workload: Workload): CalculationAssumptions {
  const input = Decimal.from(workload.inputTokens);
  let cached = Decimal.ZERO;
  let uncached = input;

  if (workload.cachedInputTokens !== undefined) {
    cached = Decimal.from(workload.cachedInputTokens);
  } else if (workload.cacheHitRatio !== undefined) {
    cached = input.mul(Decimal.from(workload.cacheHitRatio)).roundToInteger();
    uncached = input.sub(cached);
  }

  return {
    monthlyRequests: workload.monthlyRequests,
    daysPerMonth: 30,
    cacheHitRatio: workload.cacheHitRatio ?? null,
    derivedCachedInputTokens: cached.toString(),
    derivedUncachedInputTokens: uncached.toString(),
    requestedConditions: workload.conditions,
    at: workload.at ?? null,
    calculationMethod: 'decimal_bigint_fixed_point_1e18_half_up'
  };
}

function quantityFor(
  rateType: RateType,
  workload: Workload,
  assumptions: CalculationAssumptions
): string {
  switch (rateType) {
    case 'input_tokens':
      return assumptions.derivedUncachedInputTokens;
    case 'cached_input_tokens':
      return assumptions.derivedCachedInputTokens;
    case 'output_tokens':
      return workload.outputTokens;
    case 'cache_write_tokens':
      return workload.cacheWriteTokens ?? '0';
    case 'image_output':
      return workload.imageOutput ?? '0';
    case 'audio_input':
      return workload.audioInput ?? '0';
    case 'audio_output':
      return workload.audioOutput ?? '0';
    case 'audio_minute':
      return workload.audioMinute ?? '0';
    case 'characters':
      return workload.characters ?? '0';
    case 'gpu_second':
      return workload.gpuSecond ?? '0';
    case 'request':
      return workload.request ?? '1';
    case 'other':
      return '0';
  }
}

function effectiveAt(rate: PriceRate, at: string | null): boolean {
  const from = Date.parse(rate.effectiveFrom);
  if (!Number.isFinite(from)) return false;
  if (at === null) return rate.effectiveTo === null;
  const atMs = Date.parse(at);
  if (!Number.isFinite(atMs)) return false;
  if (from > atMs) return false;
  return rate.effectiveTo === null || Date.parse(rate.effectiveTo) > atMs;
}

export function calculateCost(
  modelSlug: string,
  workload: Workload,
  rates: readonly PriceRate[]
): CalculationResult {
  const assumptions = buildAssumptions(workload);
  const requested = requestedToConditions(workload.conditions);
  const issues: CalculationIssue[] = [];
  const lineItems: LineItem[] = [];
  let currency: string | null = null;

  for (const rateType of CALCULATED_RATE_TYPES) {
    const quantity = quantityFor(rateType, workload, assumptions);
    const qty = Decimal.from(quantity);
    if (qty.isZero() && rateType !== 'request') continue;

    const windowRates = rates.filter(
      (r) => r.rateType === rateType && effectiveAt(r, assumptions.at)
    );
    const verifiedRates = windowRates.filter((r) => r.verificationStatus === 'verified');
    if (verifiedRates.length === 0) {
      if (windowRates.length > 0) {
        issues.push({
          code: 'SOURCE_NOT_VERIFIED',
          rateType,
          message: `No verified published rate for ${rateType}.`
        });
      } else if (rateType === 'request') {
        // Per-request rate is optional; most models only publish token rates.
        continue;
      } else if (REQUIRED_RATE_TYPES.includes(rateType)) {
        issues.push({
          code: 'MISSING_PRICE',
          rateType,
          message: `No published rate for ${rateType} under the selected effective period.`
        });
      }
      continue;
    }

    const matched = verifiedRates.filter(
      (r) => matchConditions(r.conditions, requested).matched
    );
    if (matched.length === 0) {
      if (rateType === 'request' && verifiedRates.length > 0 && requested.length === 0) {
        // Request rate exists but conditions differ; still optional.
        continue;
      }
      issues.push({
        code: 'MISSING_CONDITION',
        rateType,
        message: `No verified ${rateType} rate matches the requested pricing conditions.`,
        details: {
          candidates: verifiedRates.map((r) => ({
            priceVersionId: r.priceVersionId,
            conditions: r.conditions
          }))
        }
      });
      continue;
    }
    if (matched.length > 1) {
      issues.push({
        code: 'AMBIGUOUS_PRICE',
        rateType,
        message: `Multiple verified ${rateType} rates match the same conditions.`,
        details: { priceVersionIds: matched.map((r) => r.priceVersionId) }
      });
      continue;
    }

    const rate = matched[0];
    const unitQuantity = Decimal.from(rate.unitQuantity);
    const rateAmount = Decimal.from(rate.amount);
    if (!unitQuantity.isPositive()) {
      issues.push({
        code: 'INVALID_WORKLOAD',
        rateType,
        message: `Rate ${rate.priceVersionId} has non-positive unitQuantity.`
      });
      continue;
    }

    if (currency === null) {
      currency = rate.currency.toUpperCase();
    } else if (currency !== rate.currency.toUpperCase()) {
      issues.push({
        code: 'CURRENCY_MISMATCH',
        rateType,
        message: `Cannot mix ${currency} with ${rate.currency} in one estimate.`,
        details: { expected: currency, actual: rate.currency }
      });
      continue;
    }

    const cost = qty.mul(rateAmount).div(unitQuantity);
    lineItems.push({
      rateType,
      quantity,
      billingUnit: rate.billingUnit,
      unitQuantity: rate.unitQuantity,
      rateAmount: rate.amount,
      currency: rate.currency,
      cost: cost.toString(),
      provenance: provenanceFrom(rate)
    });
  }

  if (issues.length > 0 || currency === null) {
    return {
      isEstimate: true,
      status: 'incomplete',
      modelSlug,
      currency,
      costPerRequest: null,
      monthlyCost: null,
      dailyCost: null,
      costPer1000Requests: null,
      lineItems,
      issues,
      assumptions
    };
  }

  const total = lineItems.reduce(
    (acc, item) => acc.add(Decimal.from(item.cost)),
    Decimal.ZERO
  );
  const monthly = total.mul(Decimal.from(workload.monthlyRequests));

  return {
    isEstimate: true,
    status: 'ok',
    modelSlug,
    currency,
    costPerRequest: total.toString(),
    monthlyCost: monthly.toString(),
    dailyCost: monthly.div(DAYS_PER_MONTH).toString(),
    costPer1000Requests: total.mul(THOUSAND).toString(),
    lineItems,
    issues,
    assumptions
  };
}

function rateComparabilityKey(rate: PriceRate): string {
  return [
    rate.rateType,
    rate.billingUnit,
    Decimal.from(rate.unitQuantity).toString(),
    rate.conditionsDigest,
    rate.currency.toUpperCase()
  ].join('|');
}

export function compareModels(
  workload: Workload,
  models: readonly ModelRateSet[]
): ComparisonResult {
  const assumptions = buildAssumptions(workload);
  const entries: ModelComparisonEntry[] = models.map((m) => ({
    modelSlug: m.modelSlug,
    modelName: m.modelName,
    providerSlug: m.providerSlug,
    providerName: m.providerName,
    estimate: calculateCost(m.modelSlug, workload, m.rates),
    publishedRates: m.rates
      .filter((r) => r.verificationStatus === 'verified' && effectiveAt(r, assumptions.at))
      .map((r) => ({ ...r }))
  }));

  const issues: CalculationIssue[] = entries.flatMap((e) =>
    e.estimate.issues.map((i) => ({
      ...i,
      message: `[${e.modelSlug}] ${i.message}`
    }))
  );

  // Compare canonical rate types present in at least one model.
  const rateTypes = Array.from(
    new Set(entries.flatMap((e) => e.publishedRates.map((r) => r.rateType)))
  ).filter((r): r is RateType => (RATE_TYPE_META as Record<string, unknown>)[r] !== undefined);

  const rates: RateComparisonRow[] = rateTypes.map((rateType) => {
    const perModel = entries.map((entry) => {
      const candidates = entry.publishedRates.filter(
        (r) => r.rateType === rateType && matchConditions(r.conditions, requestedToConditions(workload.conditions)).matched
      );
      const rate = candidates.length === 1 ? candidates[0] : null;
      return {
        modelSlug: entry.modelSlug,
        rate,
        reason:
          candidates.length === 0
            ? 'MISSING_PRICE' as const
            : candidates.length > 1
              ? 'UNIT_INCOMPATIBLE' as const
              : null
      };
    });

    const present = perModel.filter((x) => x.rate !== null).map((x) => x.rate!);
    const keys = new Set(present.map(rateComparabilityKey));
    const comparable =
      present.length === entries.length && present.length > 0 && keys.size === 1;
    if (!comparable && present.length > 1) {
      issues.push({
        code: 'UNIT_INCOMPATIBLE',
        rateType,
        message: `Published ${rateType} rates use incompatible units, conditions or currencies across models.`
      });
    }

    return {
      rateType,
      comparable,
      reason: comparable
        ? undefined
        : present.length === 0
          ? 'MISSING_PRICE'
          : 'UNIT_INCOMPATIBLE',
      values: perModel.map((x) => ({
        modelSlug: x.modelSlug,
        amount: x.rate?.amount ?? null,
        currency: x.rate?.currency ?? null,
        billingUnit: x.rate?.billingUnit ?? null,
        unitQuantity: x.rate?.unitQuantity ?? null,
        verifiedAt: x.rate?.verifiedAt ?? null,
        sourceUrl: x.rate?.sourceUrl ?? null
      }))
    };
  });

  const currencySet = new Set(
    entries
      .map((e) => e.estimate.currency)
      .filter((c): c is string => c !== null)
  );
  let currency: string | null = currencySet.size === 1 ? [...currencySet][0] : null;
  if (currencySet.size > 1) {
    currency = null;
    issues.push({
      code: 'CURRENCY_MISMATCH',
      message: 'Cannot rank models estimated in different currencies.'
    });
  }

  const complete = entries.filter(
    (e) => e.estimate.status === 'ok' && e.estimate.monthlyCost !== null
  );
  let ranking: ComparisonResult['workloadRanking'] = [];
  if (currency !== null && complete.length > 0 && issues.length === 0) {
    const baseline = Decimal.from(complete[0].estimate.monthlyCost!);
    ranking = complete
      .slice()
      .sort((a, b) =>
        Decimal.from(a.estimate.monthlyCost!).compare(Decimal.from(b.estimate.monthlyCost!))
      )
      .map((entry) => {
        const monthly = Decimal.from(entry.estimate.monthlyCost!);
        const difference = monthly.sub(baseline);
        const percent = baseline.isZero()
          ? null
          : difference.div(baseline).mul(HUNDRED).toString();
        return {
          modelSlug: entry.modelSlug,
          monthlyCost: monthly.toString(),
          currency: currency!,
          differenceFromBaseline: difference.toString(),
          differencePercentFromBaseline: percent
        };
      });
  }

  return {
    isEstimate: true,
    status: issues.length === 0 && ranking.length === entries.length ? 'ok' : 'incomplete',
    currency,
    models: entries,
    rates,
    workloadRanking: ranking,
    issues,
    assumptions
  };
}
