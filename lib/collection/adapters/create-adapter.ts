import { fetchOfficialSource } from '../fetcher';
import { DEFAULT_OFFICIAL_PRICING_URLS, getParser } from '../parsers';
import type { CollectionSupplierSlug, ParsedPriceCandidate, ParserResult } from '../types';
import { candidateHashOf, parsedCandidateSchema } from '../validation';
import type {
  AdapterFetchOptions,
  AdapterModelCollectionResult,
  AdapterModelMetadata,
  AdapterPricingCollectionResult,
  AdapterValidationResult,
  ProviderAdapter
} from './types';

// Builds a provider adapter around the existing provider parser and shared
// official-source fetcher. No provider-specific parsing rules live here; all
// extraction is delegated to getParser(slug).
export function createProviderAdapter(slug: CollectionSupplierSlug): ProviderAdapter {
  const parser = getParser(slug);
  const defaultPricingUrl = DEFAULT_OFFICIAL_PRICING_URLS[slug];
  const adapterName = `${slug}-adapter-v1`;

  const resolveUrl = (options?: AdapterFetchOptions): string =>
    options?.sourceUrl?.trim() ? options.sourceUrl.trim() : defaultPricingUrl;

  const adapter: ProviderAdapter = {
    providerSlug: slug,
    adapterName,
    parserName: parser.name,
    parserVersion: parser.version,
    officialHosts: [...parser.officialHosts],
    defaultPricingUrl,

    parsePricing(rawContent, ctx) {
      return parser.parse(rawContent, ctx);
    },

    normalizeResult(result: ParserResult): ParserResult {
      const candidates: ParsedPriceCandidate[] = [];
      const warnings = [...result.warnings];
      for (const candidate of result.candidates) {
        const parsed = parsedCandidateSchema.safeParse(candidate);
        if (parsed.success) {
          candidates.push(parsed.data);
        } else {
          warnings.push(
            `Rejected candidate ${candidate.rawModelId}/${candidate.rateType}: ${parsed.error.errors
              .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
              .join('; ')}`
          );
        }
      }
      return {
        parserName: result.parserName,
        parserVersion: result.parserVersion,
        candidates,
        rawModelIds: [...new Set(candidates.map((candidate) => candidate.rawModelId))],
        warnings
      };
    },

    validateResult(result: ParserResult): AdapterValidationResult {
      const errors: string[] = [];
      const candidates: ParsedPriceCandidate[] = [];
      if (result.parserName !== parser.name) {
        errors.push(`parserName ${result.parserName} does not match ${parser.name}`);
      }
      if (result.parserVersion !== parser.version) {
        errors.push(`parserVersion ${result.parserVersion} does not match ${parser.version}`);
      }
      result.candidates.forEach((candidate, index) => {
        const parsed = parsedCandidateSchema.safeParse(candidate);
        if (parsed.success) {
          candidates.push(parsed.data);
        } else {
          const issue = parsed.error.errors[0];
          errors.push(
            `candidates[${index}]: ${issue ? `${issue.path.join('.')}: ${issue.message}` : 'invalid candidate'}`
          );
        }
      });
      return {
        ok: errors.length === 0,
        errors,
        candidates,
        candidateHashes: candidates.map((candidate) => candidateHashOf(candidate))
      };
    },

    async collectSourcePage(options?: AdapterFetchOptions) {
      return fetchOfficialSource({
        url: resolveUrl(options),
        supplierSlug: slug,
        fixtureDir: options?.fixtureDir,
        fetchImpl: options?.fetchImpl,
        lookupImpl: options?.lookupImpl
      });
    },

    async collectPricing(options?: AdapterFetchOptions): Promise<AdapterPricingCollectionResult> {
      const fetchResult = await adapter.collectSourcePage(options);
      const base = {
        providerSlug: slug,
        adapterName,
        parserName: parser.name,
        parserVersion: parser.version,
        fetch: fetchResult
      };
      let parsed: ParserResult;
      try {
        parsed = parser.parse(fetchResult.rawContent, {
          sourceUrl: fetchResult.finalUrl,
          contentType: fetchResult.contentType
        });
      } catch (err) {
        return {
          ...base,
          status: 'failed',
          candidates: [],
          rawModelIds: [],
          warnings: [],
          parseError: err instanceof Error ? err.message : String(err)
        };
      }
      const normalized = adapter.normalizeResult(parsed);
      const validation = adapter.validateResult(normalized);
      if (!validation.ok) {
        return {
          ...base,
          status: 'failed',
          candidates: [],
          rawModelIds: [],
          warnings: normalized.warnings,
          parseError: validation.errors.join('; ').slice(0, 1000)
        };
      }
      return {
        ...base,
        status: 'parsed',
        candidates: validation.candidates,
        rawModelIds: normalized.rawModelIds,
        warnings: normalized.warnings
      };
    },

    async collectModels(options?: AdapterFetchOptions): Promise<AdapterModelCollectionResult> {
      const pricing = await adapter.collectPricing(options);
      const base = {
        providerSlug: slug,
        adapterName,
        parserName: parser.name,
        parserVersion: parser.version,
        fetch: pricing.fetch
      };
      if (pricing.status === 'failed') {
        return {
          ...base,
          status: 'failed',
          models: [],
          rawModelIds: [],
          warnings: pricing.warnings,
          ...(pricing.parseError ? { parseError: pricing.parseError } : {})
        };
      }
      // Metadata is derived only from parsed candidates; no prices are
      // attached to model metadata entries.
      const byModel = new Map<string, AdapterModelMetadata>();
      for (const candidate of pricing.candidates) {
        const existing = byModel.get(candidate.rawModelId);
        if (!existing) {
          byModel.set(candidate.rawModelId, {
            rawModelId: candidate.rawModelId,
            ...(candidate.rawModelName ? { rawModelName: candidate.rawModelName } : {}),
            sourceUrl: pricing.fetch.finalUrl
          });
        } else if (!existing.rawModelName && candidate.rawModelName) {
          existing.rawModelName = candidate.rawModelName;
        }
      }
      return {
        ...base,
        status: 'parsed',
        models: [...byModel.values()],
        rawModelIds: pricing.rawModelIds,
        warnings: pricing.warnings
      };
    }
  };

  return adapter;
}
