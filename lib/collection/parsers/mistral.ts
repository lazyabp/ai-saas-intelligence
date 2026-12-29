import type { ParsedPriceCandidate, ParserContext, ParserResult, ProviderParser } from '../types';
import {
  appendCandidate,
  attr,
  conditionsFromLabel,
  extractHtmlElementBlocks,
  finalizeResult,
  parseConditionPairs,
  parseMoney,
  rateTypeFromLabel,
  unitFromLabel
} from './shared';

export class MistralParserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MistralParserError';
  }
}

// Mistral parser: reads model pricing cards with data-mistral-model and
// data-metric / data-amount / data-per spans.
export const mistralParser: ProviderParser = {
  name: 'mistral-pricing-v1',
  version: '1.0.0',
  supplierSlug: 'mistral',
  officialHosts: ['mistral.ai', 'docs.mistral.ai'],
  parse(input: string, ctx: ParserContext): ParserResult {
    if (!input || input.trim().length < 20) {
      throw new MistralParserError('Empty Mistral pricing page');
    }
    const cards = extractHtmlElementBlocks(input, /<div\b([^>]*data-mistral-model=["'][^"']+["'][^>]*)>([\s\S]*?)<\/div>/gi);
    if (cards.length === 0) throw new MistralParserError('Mistral pricing cards not found');

    const candidates: ParsedPriceCandidate[] = [];
    const warnings: string[] = [];
    const metricPattern = /<span\b([^>]*data-metric=["'][^"']+["'][^>]*)>([\s\S]*?)<\/span>/gi;

    for (const card of cards) {
      const rawModelId = attr(card.tag, 'data-mistral-model');
      if (!rawModelId) continue;
      const cardConditions = parseConditionPairs(attr(card.tag, 'data-conditions'));
      const spanPattern = new RegExp(metricPattern.source, metricPattern.flags);
      let spanMatch: RegExpExecArray | null;
      let matchedMetrics = 0;

      while ((spanMatch = spanPattern.exec(card.body)) !== null) {
        matchedMetrics += 1;
        const tag = spanMatch[1];
        const label = spanMatch[2].replace(/<[^>]*>/g, ' ').trim();
        const rateType = rateTypeFromLabel(attr(tag, 'data-metric') ?? label);
        if (!rateType) {
          warnings.push(`Mistral ${rawModelId}: unsupported metric`);
          continue;
        }
        const money = parseMoney(attr(tag, 'data-amount') ?? label);
        if (!money) {
          warnings.push(`Mistral ${rawModelId}/${rateType}: invalid amount`);
          continue;
        }
        const unitLabel = attr(tag, 'data-per') ?? '1M tokens';
        const unit = unitFromLabel(unitLabel, rateType);
        appendCandidate(candidates, warnings, ctx, {
          rawModelId,
          rateType,
          amount: money.amount,
          currency: money.currency,
          ...unit,
          conditions: [
            ...cardConditions,
            ...parseConditionPairs(attr(tag, 'data-conditions')),
            ...conditionsFromLabel(label)
          ],
          rawSnippet: `${rawModelId} | ${rateType} | ${label}`.slice(0, 200)
        });
      }
      if (matchedMetrics === 0) {
        warnings.push(`Mistral ${rawModelId}: no metric spans found`);
      }
    }

    if (candidates.length === 0) throw new MistralParserError('No valid Mistral price candidates found');
    return finalizeResult(mistralParser.name, mistralParser.version, candidates, warnings);
  }
};
