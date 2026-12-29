import type { CollectionSupplierSlug, ProviderParser } from '../types';
import { openaiParser } from './openai';
import { anthropicParser } from './anthropic';
import { googleGeminiParser } from './google-gemini';
import { deepseekParser } from './deepseek';
import { mistralParser } from './mistral';

// Official pricing source URLs used when no explicit source is configured.
// These are provider-owned pricing pages; no prices are bundled in code.
export const DEFAULT_OFFICIAL_PRICING_URLS: Record<CollectionSupplierSlug, string> = {
  openai: 'https://openai.com/api/pricing/',
  anthropic: 'https://www.anthropic.com/pricing',
  'google-gemini': 'https://ai.google.dev/gemini-api/docs/pricing',
  deepseek: 'https://api-docs.deepseek.com/quick_start/pricing',
  mistral: 'https://mistral.ai/pricing'
};

export const PARSERS: Record<CollectionSupplierSlug, ProviderParser> = {
  openai: openaiParser,
  anthropic: anthropicParser,
  'google-gemini': googleGeminiParser,
  deepseek: deepseekParser,
  mistral: mistralParser
};

export function getParser(slug: CollectionSupplierSlug): ProviderParser {
  return PARSERS[slug];
}
