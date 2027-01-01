import type {
  CollectionSupplierSlug,
  FetchResult,
  ParsedPriceCandidate,
  ParserContext,
  ParserResult
} from '../types';

export type DnsLookupResult = { address: string; family: number };
export type DnsLookupImpl = (hostname: string) => Promise<DnsLookupResult[]>;

export type AdapterFetchOptions = {
  sourceUrl?: string;
  fixtureDir?: string;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupImpl;
};

export type PricingCollectionStatus = 'parsed' | 'failed';

export type AdapterPricingCollectionResult = {
  providerSlug: CollectionSupplierSlug;
  adapterName: string;
  parserName: string;
  parserVersion: string;
  fetch: FetchResult;
  status: PricingCollectionStatus;
  candidates: ParsedPriceCandidate[];
  rawModelIds: string[];
  warnings: string[];
  parseError?: string;
};

export type AdapterModelMetadata = {
  rawModelId: string;
  rawModelName?: string;
  sourceUrl: string;
  warnings?: string[];
};

export type AdapterModelCollectionResult = {
  providerSlug: CollectionSupplierSlug;
  adapterName: string;
  parserName: string;
  parserVersion: string;
  fetch: FetchResult;
  status: PricingCollectionStatus;
  models: AdapterModelMetadata[];
  rawModelIds: string[];
  warnings: string[];
  parseError?: string;
};

export type AdapterValidationResult = {
  ok: boolean;
  errors: string[];
  candidates: ParsedPriceCandidate[];
  candidateHashes: string[];
};

// Provider adapter contract. Implementations wrap the existing ProviderParser
// and shared official-source fetcher; adapters must never invent prices or
// duplicate parsing rules.
export type ProviderAdapter = {
  readonly providerSlug: CollectionSupplierSlug;
  readonly adapterName: string;
  readonly parserName: string;
  readonly parserVersion: string;
  readonly officialHosts: string[];
  readonly defaultPricingUrl: string;
  parsePricing(rawContent: string, ctx: ParserContext): ParserResult;
  normalizeResult(result: ParserResult): ParserResult;
  validateResult(result: ParserResult): AdapterValidationResult;
  collectSourcePage(options?: AdapterFetchOptions): Promise<FetchResult>;
  collectPricing(options?: AdapterFetchOptions): Promise<AdapterPricingCollectionResult>;
  collectModels(options?: AdapterFetchOptions): Promise<AdapterModelCollectionResult>;
};
