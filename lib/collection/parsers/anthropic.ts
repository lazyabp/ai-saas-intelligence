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

export class AnthropicParserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnthropicParserError';
  }
}

// Anthropic parser: column-oriented pricing table keyed by <th data-rate-type>,
// with per-row data-model and data-conditions attributes.
export const anthropicParser: ProviderParser = {
  name: 'anthropic-pricing-v1',
  version: '1.0.0',
  supplierSlug: 'anthropic',
  officialHosts: ['anthropic.com', 'docs.anthropic.com', 'platform.claude.com'],
  parse(input: string, ctx: ParserContext): ParserResult {
    if (!input || input.trim().length < 20) {
      throw new AnthropicParserError('Empty Anthropic pricing page');
    }
    const tableMatch = /<table\b([^>]*)id=["']anthropic-pricing["']([^>]*)>([\s\S]*?)<\/table>/i.exec(input);
    if (!tableMatch) throw new AnthropicParserError('Anthropic pricing table not found');

    const tableAttrs = `${tableMatch[1]} ${tableMatch[2]}`;
    const tableConditions = parseConditionPairs(attr(tableAttrs, 'data-conditions'));
    const defaultUnitLabel = attr(tableAttrs, 'data-unit') ?? 'per 1M tokens';
    const rows = extractHtmlTableRows(input, 'anthropic-pricing');
    const header = rows.find((row) => row.cells.some((cell) => cell.tagName === 'th'));
    if (!header) throw new AnthropicParserError('Anthropic pricing table header not found');

    const columnRateTypes = header.cells.map((cell) => {
      const explicit = attr(cell.tag, 'data-rate-type');
      return (explicit ? rateTypeFromLabel(explicit) : null) ?? rateTypeFromLabel(cell.text);
    });

    const candidates: ParsedPriceCandidate[] = [];
    const warnings: string[] = [];
    let matchedModels = 0;

    for (const row of rows) {
      const rawModelId = attr(row.tag, 'data-model');
      if (!rawModelId) continue;
      matchedModels += 1;
      const rowConditions = parseConditionPairs(attr(row.tag, 'data-conditions'));

      row.cells.forEach((cell, index) => {
        const rateType = columnRateTypes[index];
        if (!rateType) return;
        const money = parseMoney(cell.text);
        if (!money) {
          warnings.push(`Anthropic ${rawModelId}/${rateType}: no monetary amount in "${cell.text}"`);
          return;
        }
        const unitLabel = attr(cell.tag, 'data-unit') ?? defaultUnitLabel;
        const unit = unitFromLabel(unitLabel, rateType);
        appendCandidate(candidates, warnings, ctx, {
          rawModelId,
          rateType,
          amount: money.amount,
          currency: money.currency,
          ...unit,
          conditions: [
            ...tableConditions,
            ...rowConditions,
            ...parseConditionPairs(attr(cell.tag, 'data-conditions')),
            ...conditionsFromLabel(cell.text)
          ],
          rawSnippet: `${rawModelId} | ${rateType} | ${cell.text}`.slice(0, 200)
        });
      });
    }

    if (matchedModels === 0) throw new AnthropicParserError('No Anthropic data-model rows found');
    if (candidates.length === 0) throw new AnthropicParserError('No valid Anthropic price candidates found');
    return finalizeResult(anthropicParser.name, anthropicParser.version, candidates, warnings);
  }
};
