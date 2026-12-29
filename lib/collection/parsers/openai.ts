import type { ParsedPriceCandidate, ParserContext, ParserResult, ProviderParser } from '../types';
import {
  appendCandidate,
  attr,
  conditionsFromLabel,
  extractHtmlTableRows,
  finalizeResult,
  parseConditionPairs,
  parseMoney,
  rateTypeFromLabel,
  unitFromLabel
} from './shared';

export class ParserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ParserError';
  }
}

// OpenAI parser: reads provider-specific data-model / data-rate-type / data-price
// attributes from the official pricing table.
export const openaiParser: ProviderParser = {
  name: 'openai-pricing-v1',
  version: '1.0.0',
  supplierSlug: 'openai',
  officialHosts: ['openai.com', 'platform.openai.com', 'api.openai.com'],
  parse(input: string, ctx: ParserContext): ParserResult {
    if (!input || input.trim().length < 20) throw new ParserError('Empty OpenAI pricing page');
    const rows = extractHtmlTableRows(input);
    const candidates: ParsedPriceCandidate[] = [];
    const warnings: string[] = [];
    let matchedModels = 0;

    for (const row of rows) {
      const rawModelId = attr(row.tag, 'data-model');
      if (!rawModelId) continue;
      matchedModels += 1;
      const rowConditions = parseConditionPairs(attr(row.tag, 'data-conditions'));

      for (const cell of row.cells) {
        const rateAttr = attr(cell.tag, 'data-rate-type');
        const priceAttr = attr(cell.tag, 'data-price');
        if (!rateAttr && !priceAttr) continue;
        const rateType = rateAttr
          ? (rateTypeFromLabel(rateAttr) ?? rateTypeFromLabel(cell.text))
          : rateTypeFromLabel(cell.text);
        const priceText = priceAttr ?? cell.text;
        if (!rateType) {
          warnings.push(`OpenAI ${rawModelId}: unsupported rate type "${rateAttr ?? cell.text}"`);
          continue;
        }
        const money = parseMoney(priceText);
        if (!money) {
          warnings.push(`OpenAI ${rawModelId}/${rateType}: no monetary amount in "${priceText}"`);
          continue;
        }
        const unit = unitFromLabel(`${priceText} ${cell.text}`, rateType);
        appendCandidate(candidates, warnings, ctx, {
          rawModelId,
          rateType,
          amount: money.amount,
          currency: money.currency,
          ...unit,
          conditions: [
            ...rowConditions,
            ...parseConditionPairs(attr(cell.tag, 'data-conditions')),
            ...conditionsFromLabel(`${cell.text} ${priceText}`)
          ],
          rawSnippet: `${rawModelId} | ${cell.text} | ${priceText}`.slice(0, 200)
        });
      }
    }

    if (matchedModels === 0) throw new ParserError('No OpenAI data-model rows found');
    if (candidates.length === 0) throw new ParserError('No valid OpenAI price candidates found');
    return finalizeResult(openaiParser.name, openaiParser.version, candidates, warnings);
  }
};
