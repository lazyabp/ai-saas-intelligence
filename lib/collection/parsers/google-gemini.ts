import { z } from 'zod';
import type { ParsedPriceCandidate, ParserContext, ParserResult, ProviderParser } from '../types';
import {
  appendCandidate,
  asRateType,
  conditionsFromLabel,
  extractScriptJson,
  finalizeResult,
  parseConditionPairs,
  parseMoney,
  unitFromLabel
} from './shared';

export class GeminiParserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiParserError';
  }
}

const geminiPriceEntrySchema = z.object({
  rateType: z.string(),
  amount: z.union([z.string(), z.number()]),
  currency: z.string().optional(),
  billingUnit: z.string().optional(),
  unitQuantity: z.union([z.string(), z.number()]).optional(),
  unitLabel: z.string().optional(),
  conditions: z.array(z.string()).optional()
});

const geminiModelSchema = z.object({
  modelId: z.string(),
  displayName: z.string().optional(),
  conditions: z.array(z.string()).optional(),
  prices: z.array(geminiPriceEntrySchema)
});

const geminiDataSchema = z.union([
  z.array(geminiModelSchema),
  z.object({ models: z.array(geminiModelSchema) })
]);

// Gemini parser: reads the embedded application/json pricing dataset published
// with the official pricing page.
export const googleGeminiParser: ProviderParser = {
  name: 'google-gemini-pricing-v1',
  version: '1.0.0',
  supplierSlug: 'google-gemini',
  officialHosts: ['ai.google.dev', 'cloud.google.com', 'gemini.google.com'],
  parse(input: string, ctx: ParserContext): ParserResult {
    if (!input || input.trim().length < 20) throw new GeminiParserError('Empty Gemini pricing page');
    const raw = extractScriptJson(input, 'gemini-pricing-data');
    if (raw === null) throw new GeminiParserError('Gemini pricing JSON dataset not found');
    const parsed = geminiDataSchema.safeParse(raw);
    if (!parsed.success) {
      throw new GeminiParserError(
        `Gemini pricing JSON invalid: ${parsed.error.errors[0]?.message ?? 'unknown'}`
      );
    }
    const models = Array.isArray(parsed.data) ? parsed.data : parsed.data.models;
    if (models.length === 0) throw new GeminiParserError('Gemini pricing dataset has no models');

    const candidates: ParsedPriceCandidate[] = [];
    const warnings: string[] = [];

    for (const model of models) {
      const rawModelId = model.modelId.trim();
      if (!rawModelId) {
        warnings.push('Gemini: skipped model with empty modelId');
        continue;
      }
      const modelConditions = parseConditionPairs(model.conditions?.join(';'));
      for (const price of model.prices) {
        const rateType = asRateType(price.rateType);
        if (!rateType) {
          warnings.push(`Gemini ${rawModelId}: unsupported rateType "${price.rateType}"`);
          continue;
        }
        const money = parseMoney(
          typeof price.amount === 'number' ? String(price.amount) : price.amount
        );
        if (!money) {
          warnings.push(`Gemini ${rawModelId}/${rateType}: invalid amount`);
          continue;
        }
        const unit = unitFromLabel(price.unitLabel ?? price.billingUnit ?? '1M tokens', rateType);
        appendCandidate(candidates, warnings, ctx, {
          rawModelId,
          rawModelName: model.displayName,
          rateType,
          amount: money.amount,
          currency: price.currency ? price.currency.toUpperCase() : money.currency,
          ...unit,
          ...(price.billingUnit ? { billingUnit: price.billingUnit } : {}),
          ...(price.unitQuantity !== undefined
            ? { unitQuantity: String(price.unitQuantity) }
            : {}),
          conditions: [
            ...modelConditions,
            ...parseConditionPairs(price.conditions?.join(';')),
            ...conditionsFromLabel(price.unitLabel ?? '')
          ],
          rawSnippet: `${rawModelId} | ${rateType} | ${price.amount}`.slice(0, 200)
        });
      }
    }

    if (candidates.length === 0) throw new GeminiParserError('No valid Gemini price candidates found');
    return finalizeResult(googleGeminiParser.name, googleGeminiParser.version, candidates, warnings);
  }
};
