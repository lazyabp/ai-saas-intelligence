import type { CollectionSupplierSlug } from '../types';
import { anthropicAdapter } from './anthropic';
import { deepseekAdapter } from './deepseek';
import { googleGeminiAdapter } from './google-gemini';
import { mistralAdapter } from './mistral';
import { openaiAdapter } from './openai';
import type { ProviderAdapter } from './types';

export const ADAPTERS: Record<CollectionSupplierSlug, ProviderAdapter> = {
  openai: openaiAdapter,
  anthropic: anthropicAdapter,
  'google-gemini': googleGeminiAdapter,
  deepseek: deepseekAdapter,
  mistral: mistralAdapter
};

export function getAdapter(slug: CollectionSupplierSlug): ProviderAdapter {
  return ADAPTERS[slug];
}

export * from './types';
export { createProviderAdapter } from './create-adapter';
