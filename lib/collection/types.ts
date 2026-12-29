import type { PricingCondition } from '@/lib/pricing/conditions';
import type { RateType } from '@/lib/pricing/domain';

export const COLLECTION_SUPPLIER_SLUGS = [
  'openai',
  'anthropic',
  'google-gemini',
  'deepseek',
  'mistral'
] as const;

export type CollectionSupplierSlug = (typeof COLLECTION_SUPPLIER_SLUGS)[number];

export type ParsedPriceCandidate = {
  rawModelId: string;
  rawModelName?: string;
  rateType: RateType;
  amount: string;
  currency: string;
  billingUnit: string;
  unitQuantity: string;
  conditions: PricingCondition[];
  sourceUrl: string;
  rawSnippet?: string;
};

export type ParserContext = {
  sourceUrl: string;
  contentType: string | null;
};

export type ParserResult = {
  parserName: string;
  parserVersion: string;
  candidates: ParsedPriceCandidate[];
  rawModelIds: string[];
  warnings: string[];
};

export type ProviderParser = {
  name: string;
  version: string;
  supplierSlug: CollectionSupplierSlug;
  officialHosts: string[];
  parse(input: string, ctx: ParserContext): ParserResult;
};

export type FetchResult = {
  requestedUrl: string;
  finalUrl: string;
  rawContent: string;
  contentType: string | null;
  httpStatus: number;
  contentHash: string;
  fetchedAt: Date;
  fromFixture: boolean;
};

export type CandidateStatus = 'pending' | 'approved' | 'rejected';
export type ReviewDecision = 'approved' | 'rejected';
export type ChangeType =
  | 'new'
  | 'price_changed'
  | 'unchanged'
  | 'conditions_changed'
  | 'unknown';

export type CollectionRunResult = {
  runId: number;
  supplierSlug: CollectionSupplierSlug;
  sourceId: number;
  status: 'completed' | 'failed' | 'skipped';
  contentHash: string | null;
  contentChanged: boolean;
  candidatesCreated: number;
  skippedDuplicates: number;
  parserName: string | null;
  parserVersion: string | null;
  warnings: string[];
  errorCode?: string;
  errorMessage?: string;
};
