import { createHash } from 'node:crypto';
import { z } from 'zod';

export const CANONICAL_CONDITION_KEYS = [
  'region',
  'service_tier',
  'context_length_band',
  'cache_state',
  'cache_write_duration',
  'batch_mode',
  'quantization',
  'resolution',
  'peak_or_off_peak',
  'minimum_usage',
  'currency'
] as const;

export type CanonicalConditionKey = (typeof CANONICAL_CONDITION_KEYS)[number];
export const OTHER_CONDITION_KEY_PATTERN = /^other\.[a-z0-9_.:-]{1,48}$/;

export const CONDITION_COMPARISONS = ['eq', 'in', 'gte', 'lte', 'range'] as const;
export type ConditionComparison = (typeof CONDITION_COMPARISONS)[number];

const conditionValueSchema = z.union([
  z.string().trim().min(1).max(160),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().trim().min(1).max(160)).min(1).max(50),
  z.tuple([z.number().finite(), z.number().finite()])
]);

export const conditionKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(
    (key) =>
      (CANONICAL_CONDITION_KEYS as readonly string[]).includes(key) ||
      OTHER_CONDITION_KEY_PATTERN.test(key),
    'Condition key must be canonical or match other.<key>'
  );

export const pricingConditionSchema = z.object({
  key: conditionKeySchema,
  value: conditionValueSchema,
  valueType: z.enum([
    'string',
    'number',
    'boolean',
    'string_array',
    'number_range'
  ]),
  comparison: z.enum(CONDITION_COMPARISONS).default('eq'),
  group: z.string().trim().min(1).max(32).default('default')
});

export const pricingConditionsSchema = z
  .array(pricingConditionSchema)
  .max(40)
  .default([]);

export const requestedConditionsSchema = z
  .record(conditionKeySchema, conditionValueSchema)
  .default({});

export type PricingCondition = z.infer<typeof pricingConditionSchema>;
export type RequestedConditions = z.infer<typeof requestedConditionsSchema>;

export function inferValueType(
  value: PricingCondition['value']
): PricingCondition['valueType'] {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (Array.isArray(value) && typeof value[0] === 'number') return 'number_range';
  return 'string_array';
}

function normalizeValue(value: PricingCondition['value']): string {
  if (typeof value === 'number') return `num:${value.toString()}`;
  if (typeof value === 'boolean') return `bool:${String(value)}`;
  if (Array.isArray(value)) {
    if (typeof value[0] === 'number') {
      return `range:${value[0]}:${value[1]}`;
    }
    return `set:${[...value].sort().join(',')}`;
  }
  return `str:${value}`;
}

// Canonical form must be identical for digest and matching.
export function canonicalizeConditions(
  conditions: readonly PricingCondition[]
): PricingCondition[] {
  return [...conditions].sort((a, b) => {
    const groupCmp = a.group.localeCompare(b.group);
    if (groupCmp !== 0) return groupCmp;
    const keyCmp = a.key.localeCompare(b.key);
    if (keyCmp !== 0) return keyCmp;
    return a.comparison.localeCompare(b.comparison);
  });
}

export function canonicalConditionsJson(
  conditions: readonly PricingCondition[]
): string {
  const canonical = canonicalizeConditions(conditions);
  if (canonical.length === 0) return '';
  return JSON.stringify(
    canonical.map((c) => ({
      group: c.group,
      key: c.key,
      comparison: c.comparison,
      valueType: c.valueType,
      value: normalizeValue(c.value)
    }))
  );
}

export function conditionsDigest(
  conditions: readonly PricingCondition[]
): string {
  const canonical = canonicalConditionsJson(conditions);
  return canonical === ''
    ? ''
    : createHash('sha256').update(canonical).digest('hex');
}

export function requestedToConditions(
  requested: RequestedConditions
): PricingCondition[] {
  return Object.entries(requested).map(([key, value]) => ({
    key,
    value,
    valueType: inferValueType(value),
    comparison: Array.isArray(value) && typeof value[0] === 'string' ? 'in' : 'eq',
    group: 'default'
  }));
}

function conditionSatisfied(
  condition: PricingCondition,
  requestedValue: PricingCondition['value']
): boolean {
  switch (condition.comparison) {
    case 'eq':
      return normalizeValue(condition.value) === normalizeValue(requestedValue);
    case 'in': {
      if (!Array.isArray(condition.value)) return false;
      return condition.value.some(
        (v) => normalizeValue(v) === normalizeValue(requestedValue)
      );
    }
    case 'gte':
    case 'lte': {
      if (typeof condition.value !== 'number' || typeof requestedValue !== 'number') {
        return false;
      }
      return condition.comparison === 'gte'
        ? requestedValue >= condition.value
        : requestedValue <= condition.value;
    }
    case 'range': {
      if (
        !Array.isArray(condition.value) ||
        typeof condition.value[0] !== 'number' ||
        typeof condition.value[1] !== 'number' ||
        typeof requestedValue !== 'number'
      ) {
        return false;
      }
      return requestedValue >= condition.value[0] && requestedValue <= condition.value[1];
    }
    default:
      return false;
  }
}

export type ConditionMatchResult = {
  matched: boolean;
  missingKeys: string[];
  mismatchedKeys: string[];
  unmatchedRequestedKeys: string[];
};

// Strict equivalence: every price condition must be satisfied by the request,
// and every requested condition must be consumed by a price condition.
export function matchConditions(
  priceConditions: readonly PricingCondition[],
  requested: readonly PricingCondition[]
): ConditionMatchResult {
  const priceByKey = new Map<string, PricingCondition>();
  for (const c of priceConditions) {
    priceByKey.set(`${c.group}::${c.key}`, c);
  }
  const reqByKey = new Map<string, PricingCondition>();
  for (const c of requested) {
    reqByKey.set(`${c.group}::${c.key}`, c);
  }

  const missingKeys: string[] = [];
  const mismatchedKeys: string[] = [];
  const unmatchedRequestedKeys: string[] = [];

  for (const [id, priceCond] of priceByKey) {
    const reqCond = reqByKey.get(id);
    if (!reqCond) {
      missingKeys.push(priceCond.key);
    } else if (!conditionSatisfied(priceCond, reqCond.value)) {
      mismatchedKeys.push(priceCond.key);
    }
  }
  for (const [id, reqCond] of reqByKey) {
    if (!priceByKey.has(id)) {
      unmatchedRequestedKeys.push(reqCond.key);
    }
  }

  return {
    matched:
      missingKeys.length === 0 &&
      mismatchedKeys.length === 0 &&
      unmatchedRequestedKeys.length === 0,
    missingKeys,
    mismatchedKeys,
    unmatchedRequestedKeys
  };
}
