import { z } from 'zod';
import { CANONICAL_CONDITION_KEYS, inferValueType } from '@/lib/pricing/conditions';
import type { PricingCondition } from '@/lib/pricing/conditions';
import type { RateType } from '@/lib/pricing/domain';
import { parsedCandidateSchema } from '../validation';
import type { ParsedPriceCandidate, ParserContext, ParserResult } from '../types';

export function stripTags(input: string): string {
  return input
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function attr(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}=["']([^"']*)["']`, 'i').exec(tag);
  return match ? match[1].trim() : null;
}

export type HtmlCell = {
  tagName: 'th' | 'td';
  tag: string;
  text: string;
};

export type HtmlRow = {
  tag: string;
  cells: HtmlCell[];
};

// Structured row extraction preserves opening-tag attributes so parsers never
// depend on searching stripped text inside the raw HTML string.
export function extractHtmlTableRows(html: string, tableId?: string): HtmlRow[] {
  let scope = html;
  if (tableId) {
    const tableMatch = new RegExp(
      `<table\\b[^>]*id=["']${tableId}["'][^>]*>([\\s\\S]*?)<\\/table>`,
      'i'
    ).exec(html);
    if (!tableMatch) return [];
    scope = tableMatch[1];
  }
  const rows: HtmlRow[] = [];
  const trPattern = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trPattern.exec(scope)) !== null) {
    const cellPattern = /<(t[dh])\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi;
    const cells: HtmlCell[] = [];
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellPattern.exec(trMatch[2])) !== null) {
      cells.push({
        tagName: cellMatch[1].toLowerCase() as 'th' | 'td',
        tag: cellMatch[2],
        text: stripTags(cellMatch[3])
      });
    }
    if (cells.length > 0) rows.push({ tag: trMatch[1], cells });
  }
  return rows;
}

// Backwards-compatible text-only helper used by simple parsers.
export function extractHtmlRows(html: string): string[][] {
  return extractHtmlTableRows(html).map((row) => row.cells.map((cell) => cell.text));
}

export function extractHtmlElementBlocks(
  html: string,
  pattern: RegExp
): { tag: string; body: string }[] {
  const blocks: { tag: string; body: string }[] = [];
  const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  let match: RegExpExecArray | null;
  while ((match = global.exec(html)) !== null) {
    blocks.push({ tag: match[1], body: match[2] });
  }
  return blocks;
}

export function extractScriptJson(html: string, id: string): unknown {
  const pattern = new RegExp(
    `<script\\b[^>]*id=["']${id}["'][^>]*>([\\s\\S]*?)<\\/script>`,
    'i'
  );
  const match = pattern.exec(html);
  if (!match) return null;
  try {
    return JSON.parse(match[1].trim());
  } catch {
    return null;
  }
}

export function parseMoney(text: string): { amount: string; currency: string } | null {
  const currencySymbol = /([$€£])\s*(\d+(?:\.\d{1,10})?)/.exec(text);
  if (currencySymbol) {
    const currency = currencySymbol[1] === '$' ? 'USD' : currencySymbol[1] === '€' ? 'EUR' : 'GBP';
    return { amount: currencySymbol[2], currency };
  }
  const codeFirst = /(\d+(?:\.\d{1,10})?)\s*(USD|EUR|GBP)\b/i.exec(text);
  if (codeFirst) {
    return { amount: codeFirst[1], currency: codeFirst[2].toUpperCase() };
  }
  const pureAmount = /^\s*(\d+(?:\.\d{1,10})?)\s*$/.exec(text);
  if (pureAmount) return { amount: pureAmount[1], currency: 'USD' };
  return null;
}

export function parseConditionPairs(raw: string | null | undefined): PricingCondition[] {
  if (!raw) return [];
  return raw
    .split(/[;,]/)
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => {
      const eqIndex = pair.indexOf('=');
      if (eqIndex === -1) return null;
      const key = pair.slice(0, eqIndex).trim();
      const valueText = pair.slice(eqIndex + 1).trim();
      if (!key || !valueText) return null;
      const canonicalKey = (CANONICAL_CONDITION_KEYS as readonly string[]).includes(key)
        ? key
        : /^other\.[a-z0-9_.:-]{1,48}$/.test(key)
          ? key
          : `other.${key.replace(/[^a-z0-9_.:-]/gi, '_').toLowerCase()}`;
      let value: string | number | boolean = valueText;
      if (valueText === 'true') value = true;
      else if (valueText === 'false') value = false;
      else if (/^\d+(?:\.\d+)?$/.test(valueText)) value = Number(valueText);
      return eqCondition(canonicalKey, value);
    })
    .filter((c): c is PricingCondition => c !== null);
}

export function eqCondition(key: string, value: string | number | boolean): PricingCondition {
  return {
    key,
    value,
    valueType: inferValueType(value),
    comparison: 'eq',
    group: 'default'
  };
}

export function conditionsFromLabel(label: string): PricingCondition[] {
  const lower = label.toLowerCase();
  const out: PricingCondition[] = [];
  if (/\bbatch\b/.test(lower)) out.push(eqCondition('batch_mode', true));
  if (/\bpriority\b/.test(lower)) out.push(eqCondition('service_tier', 'priority'));
  if (/\b(standard|flex)\b/.test(lower)) out.push(eqCondition('service_tier', 'standard'));
  const region = /\b(us-east|us-west|eu-west|eu-central|ap-southeast|global)\b/.exec(lower);
  if (region) out.push(eqCondition('region', region[1]));
  const contextBand = /\b(0-128k|128k-1m|over-200k|200k-1m)\b/.exec(lower);
  if (contextBand) out.push(eqCondition('context_length_band', contextBand[1]));
  return out;
}

export function rateTypeFromLabel(label: string): RateType | null {
  const lower = label.toLowerCase();
  if (/cache[_ -]?write/.test(lower)) return 'cache_write_tokens';
  if (/cache[_ -]?read|cached[_ -]?input/.test(lower)) return 'cached_input_tokens';
  if (/output|completion|generated/.test(lower)) return 'output_tokens';
  if (/input|prompt/.test(lower)) return 'input_tokens';
  if (/image[_ -]?output|image generation/.test(lower)) return 'image_output';
  if (/audio[_ -]?minute/.test(lower)) return 'audio_minute';
  if (/audio[_ -]?input/.test(lower)) return 'audio_input';
  if (/audio[_ -]?output/.test(lower)) return 'audio_output';
  if (/character/.test(lower)) return 'characters';
  if (/gpu[_ -]?second/.test(lower)) return 'gpu_second';
  if (/request/.test(lower)) return 'request';
  return null;
}

export function unitFromLabel(
  label: string,
  rateType: RateType
): { billingUnit: string; unitQuantity: string } {
  const lower = label.toLowerCase();
  const isTokenRate = ['input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_write_tokens'].includes(rateType);
  if (isTokenRate || /(1m|million|mtok|1k|thousand|per token|\/ token)/.test(lower)) {
    if (isTokenRate) {
      return {
        billingUnit: 'token',
        unitQuantity: /(1k|thousand)/.test(lower) ? '1000' : '1000000'
      };
    }
  }
  switch (rateType) {
    case 'characters':
      return { billingUnit: 'character', unitQuantity: /(1k|thousand)/.test(lower) ? '1000' : '1000000' };
    case 'image_output':
      return { billingUnit: 'image', unitQuantity: '1' };
    case 'audio_input':
      return { billingUnit: 'audio_input_unit', unitQuantity: '1' };
    case 'audio_output':
      return { billingUnit: 'audio_output_unit', unitQuantity: '1' };
    case 'audio_minute':
      return { billingUnit: 'audio_minute', unitQuantity: '1' };
    case 'gpu_second':
      return { billingUnit: 'gpu_second', unitQuantity: '1' };
    case 'request':
      return { billingUnit: 'request', unitQuantity: '1' };
    default:
      return { billingUnit: 'other', unitQuantity: '1' };
  }
}

export function appendCandidate(
  out: ParsedPriceCandidate[],
  warnings: string[],
  ctx: ParserContext,
  raw: Omit<ParsedPriceCandidate, 'sourceUrl'>
): void {
  // Deduplicate conditions inferred from multiple labels/attributes so the
  // conditions digest stays canonical.
  const seen = new Set<string>();
  const conditions = raw.conditions.filter((c) => {
    const key = `${c.group}::${c.key}::${c.comparison}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const parsed = parsedCandidateSchema.safeParse({
    ...raw,
    conditions,
    sourceUrl: ctx.sourceUrl
  });
  if (!parsed.success) {
    warnings.push(
      `Rejected candidate ${raw.rawModelId}/${raw.rateType}: ${parsed.error.errors
        .map((e) => `${e.path.join('.')}: ${e.message}`)
        .join('; ')}`
    );
    return;
  }
  out.push(parsed.data);
}

export function finalizeResult(
  parserName: string,
  parserVersion: string,
  candidates: ParsedPriceCandidate[],
  warnings: string[]
): ParserResult {
  return {
    parserName,
    parserVersion,
    candidates,
    rawModelIds: [...new Set(candidates.map((c) => c.rawModelId))],
    warnings
  };
}

export function parseJsonArray(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) {
    return raw.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  }
  if (raw && typeof raw === 'object' && Array.isArray((raw as { models?: unknown }).models)) {
    return (raw as { models: unknown[] }).models.filter(
      (x): x is Record<string, unknown> => !!x && typeof x === 'object'
    );
  }
  return [];
}

const rateTypeZod = z.enum([
  'input_tokens',
  'output_tokens',
  'cached_input_tokens',
  'cache_write_tokens',
  'image_output',
  'audio_input',
  'audio_output',
  'audio_minute',
  'characters',
  'gpu_second',
  'request',
  'other'
]);

export function asRateType(value: unknown): RateType | null {
  const parsed = rateTypeZod.safeParse(value);
  return parsed.success ? parsed.data : null;
}
