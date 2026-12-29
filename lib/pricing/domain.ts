import { z } from 'zod';
import type { PricingCondition, RequestedConditions } from './conditions';
import { requestedConditionsSchema } from './conditions';

export const RATE_TYPES = [
  'input_tokens',
  'output_tokens',
  'cached_input_tokens',
  'cache_write_tokens',
  'image_output',
  'audio_input',
  'audio_output',
  'audio_minute',
  'characters',
  'gpu_second',
  'request',
  'other'
] as const;

export type RateType = (typeof RATE_TYPES)[number];

export type RateTypeMeta = {
  canonicalBillingUnit: string;
  comparabilityKey: string;
  workloadField: keyof Workload | null;
  isTokenRate: boolean;
};

// unitQuantity is ALWAYS taken from the DB row; these are canonical expectations
// for validation, comparability and workload mapping.
export const RATE_TYPE_META: Record<RateType, RateTypeMeta> = {
  input_tokens: {
    canonicalBillingUnit: 'token',
    comparabilityKey: 'token:input',
    workloadField: 'inputTokens',
    isTokenRate: true
  },
  output_tokens: {
    canonicalBillingUnit: 'token',
    comparabilityKey: 'token:output',
    workloadField: 'outputTokens',
    isTokenRate: true
  },
  cached_input_tokens: {
    canonicalBillingUnit: 'token',
    comparabilityKey: 'token:cached_input',
    workloadField: 'cachedInputTokens',
    isTokenRate: true
  },
  cache_write_tokens: {
    canonicalBillingUnit: 'token',
    comparabilityKey: 'token:cache_write',
    workloadField: 'cacheWriteTokens',
    isTokenRate: true
  },
  image_output: {
    canonicalBillingUnit: 'image',
    comparabilityKey: 'image:output',
    workloadField: 'imageOutput',
    isTokenRate: false
  },
  audio_input: {
    canonicalBillingUnit: 'audio_input_unit',
    comparabilityKey: 'audio:input',
    workloadField: 'audioInput',
    isTokenRate: false
  },
  audio_output: {
    canonicalBillingUnit: 'audio_output_unit',
    comparabilityKey: 'audio:output',
    workloadField: 'audioOutput',
    isTokenRate: false
  },
  audio_minute: {
    canonicalBillingUnit: 'audio_minute',
    comparabilityKey: 'audio:minute',
    workloadField: 'audioMinute',
    isTokenRate: false
  },
  characters: {
    canonicalBillingUnit: 'character',
    comparabilityKey: 'character',
    workloadField: 'characters',
    isTokenRate: false
  },
  gpu_second: {
    canonicalBillingUnit: 'gpu_second',
    comparabilityKey: 'gpu_second',
    workloadField: 'gpuSecond',
    isTokenRate: false
  },
  request: {
    canonicalBillingUnit: 'request',
    comparabilityKey: 'request',
    workloadField: 'request',
    isTokenRate: false
  },
  other: {
    canonicalBillingUnit: 'other',
    comparabilityKey: 'other',
    workloadField: null,
    isTokenRate: false
  }
};

const nonNegativeDecimalString = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d{1,10})?$/, 'Must be a non-negative decimal string');

const positiveIntegerString = z
  .string()
  .trim()
  .regex(/^[1-9]\d{0,15}$/, 'Must be a positive integer string');

const ratioString = z
  .string()
  .trim()
  .regex(/^(?:0(?:\.\d{1,10})?|1(?:\.0{1,10})?)$/, 'Must be decimal between 0 and 1');

export const workloadSchema = z.object({
  monthlyRequests: positiveIntegerString.default('1'),
  inputTokens: nonNegativeDecimalString.default('0'),
  outputTokens: nonNegativeDecimalString.default('0'),
  cachedInputTokens: nonNegativeDecimalString.optional(),
  cacheWriteTokens: nonNegativeDecimalString.optional(),
  imageOutput: nonNegativeDecimalString.optional(),
  audioInput: nonNegativeDecimalString.optional(),
  audioOutput: nonNegativeDecimalString.optional(),
  audioMinute: nonNegativeDecimalString.optional(),
  characters: nonNegativeDecimalString.optional(),
  gpuSecond: nonNegativeDecimalString.optional(),
  request: positiveIntegerString.default('1'),
  cacheHitRatio: ratioString.optional(),
  conditions: requestedConditionsSchema,
  at: z.string().datetime({ offset: true }).optional()
});

export type Workload = z.infer<typeof workloadSchema>;

export type PriceRate = {
  priceVersionId: number;
  parentVersionId: number | null;
  versionNumber: number;
  modelId: number;
  supplierId: number;
  rateType: RateType;
  amount: string;
  currency: string;
  billingUnit: string;
  unitQuantity: string;
  conditions: PricingCondition[];
  conditionsDigest: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  verifiedAt: string;
  verificationStatus: string;
  publicationStatus: string;
  confidence: string | null;
  sourceId: number;
  sourceUrl: string;
  reviewerUserId: number | null;
  changeReason: string | null;
};

export type PriceProvenance = {
  priceVersionId: number;
  versionNumber: number;
  sourceUrl: string;
  verifiedAt: string;
  conditions: PricingCondition[];
  conditionsDigest: string;
  confidence: string | null;
  changeReason: string | null;
  effectiveFrom: string;
};

export type CalculationIssueCode =
  | 'MISSING_PRICE'
  | 'MISSING_CONDITION'
  | 'AMBIGUOUS_PRICE'
  | 'CURRENCY_MISMATCH'
  | 'UNIT_INCOMPATIBLE'
  | 'INVALID_WORKLOAD'
  | 'SOURCE_NOT_VERIFIED';

export type CalculationIssue = {
  code: CalculationIssueCode;
  rateType?: RateType;
  message: string;
  details?: Record<string, unknown>;
};

export type LineItem = {
  rateType: RateType;
  quantity: string;
  billingUnit: string;
  unitQuantity: string;
  rateAmount: string;
  currency: string;
  cost: string;
  provenance: PriceProvenance;
};

export type CalculationAssumptions = {
  monthlyRequests: string;
  daysPerMonth: 30;
  cacheHitRatio: string | null;
  derivedCachedInputTokens: string;
  derivedUncachedInputTokens: string;
  requestedConditions: RequestedConditions;
  at: string | null;
  calculationMethod: 'decimal_bigint_fixed_point_1e18_half_up';
};

export type CalculationResult = {
  isEstimate: true;
  status: 'ok' | 'incomplete';
  modelSlug: string;
  currency: string | null;
  costPerRequest: string | null;
  monthlyCost: string | null;
  dailyCost: string | null;
  costPer1000Requests: string | null;
  lineItems: LineItem[];
  issues: CalculationIssue[];
  assumptions: CalculationAssumptions;
};

export type ModelComparisonEntry = {
  modelSlug: string;
  modelName: string;
  providerSlug: string;
  providerName: string;
  estimate: CalculationResult;
  publishedRates: PriceRate[];
};

export type RateComparisonRow = {
  rateType: RateType;
  comparable: boolean;
  reason?: 'UNIT_INCOMPATIBLE' | 'CURRENCY_MISMATCH' | 'MISSING_PRICE';
  values: {
    modelSlug: string;
    amount: string | null;
    currency: string | null;
    billingUnit: string | null;
    unitQuantity: string | null;
    verifiedAt: string | null;
    sourceUrl: string | null;
  }[];
};

export type ComparisonResult = {
  isEstimate: true;
  status: 'ok' | 'incomplete';
  currency: string | null;
  models: ModelComparisonEntry[];
  rates: RateComparisonRow[];
  workloadRanking: {
    modelSlug: string;
    monthlyCost: string;
    currency: string;
    differenceFromBaseline: string | null;
    differencePercentFromBaseline: string | null;
  }[];
  issues: CalculationIssue[];
  assumptions: CalculationAssumptions;
};
