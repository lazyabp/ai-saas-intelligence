import type { ParsedPriceCandidate, ParserContext, ParserResult, ProviderParser } from '../types';
import {
  appendCandidate,
  attr,
  eqCondition,
  conditionsFromLabel,
  extractHtmlTableRows,
  finalizeResult,
  parseConditionPairs,
  parseMoney,
  rateTypeFromLabel,
  unitFromLabel
} from './shared';

export class DeepSeekParserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeepSeekParserError';
  }
}

// DeepSeek parser: reads cell-level data-rate / data-price / data-unit attributes
// from the official pricing table.
export const deepseekParser: ProviderParser = {
  name: 'deepseek-pricing-v1',
  version: '1.0.0',
  supplierSlug: 'deepseek',
  officialHosts: ['deepseek.com', 'api-docs.deepseek.com'],
  parse(input: string, ctx: ParserContext): ParserResult {
    if (!input || input.trim().length < 20) {
      throw new DeepSeekParserError('Empty DeepSeek pricing page');
    }
    const rows = extractHtmlTableRows(input, 'deepseek-pricing');
    if (rows.length === 0) throw new DeepSeekParserError('DeepSeek pricing table not found');

    const candidates: ParsedPriceCandidate[] = [];
    const warnings: string[] = [];
    let matchedModels = 0;

    for (const row of rows) {
      const rawModelId = attr(row.tag, 'data-model');
      if (!rawModelId) continue;
      matchedModels += 1;
      const rowConditions = parseConditionPairs(attr(row.tag, 'data-conditions'));
      const rowCurrency = attr(row.tag, 'data-currency');

      for (const cell of row.cells) {
        const rateAttr = attr(cell.tag, 'data-rate');
        const priceAttr = attr(cell.tag, 'data-price');
        if (!rateAttr && !priceAttr) continue;
        const rateType = rateAttr ? rateTypeFromLabel(rateAttr) : rateTypeFromLabel(cell.text);
        if (!rateType) {
          warnings.push(`DeepSeek ${rawModelId}: unsupported rate "${rateAttr ?? cell.text}"`);
          continue;
        }
        const money = parseMoney(priceAttr ?? cell.text);
        if (!money) {
          warnings.push(`DeepSeek ${rawModelId}/${rateType}: invalid price`);
          continue;
        }
        const unitLabel = attr(cell.tag, 'data-unit') ?? '1M tokens';
        const unit = unitFromLabel(unitLabel, rateType);
        const period = attr(cell.tag, 'data-period');
        appendCandidate(candidates, warnings, ctx, {
          rawModelId,
          rateType,
          amount: money.amount,
          currency: rowCurrency?.toUpperCase() ?? money.currency,
          ...unit,
          conditions: [
            ...rowConditions,
            ...(period
              ? [
                  eqCondition(
                    period === 'peak' || period === 'off_peak' ? 'peak_or_off_peak' : 'other.period',
                    period
                  )
                ]
              : []),
            ...parseConditionPairs(attr(cell.tag, 'data-conditions')),
            ...conditionsFromLabel(`${cell.text} ${unitLabel} ${period ?? ''}`)
          ],
          rawSnippet: `${rawModelId} | ${rateType} | ${priceAttr ?? cell.text}`.slice(0, 200)
        });
      }
    }

    if (matchedModels === 0) throw new DeepSeekParserError('No DeepSeek data-model rows found');
    if (candidates.length === 0) throw new DeepSeekParserError('No valid DeepSeek price candidates found');
    return finalizeResult(deepseekParser.name, deepseekParser.version, candidates, warnings);
  }
};
