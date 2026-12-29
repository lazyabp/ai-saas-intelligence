import { createHash } from 'node:crypto';
import { z } from 'zod';
import { officialUrlSchema } from '@/lib/intelligence/validation';
import { pricingConditionsSchema } from '@/lib/pricing/conditions';
import { RATE_TYPES } from '@/lib/pricing/domain';
import type { ParsedPriceCandidate } from './types';

const decimalAmount = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d{1,10})?$/, 'Amount must be a non-negative decimal string');

const unitQuantity = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d{1,10})?$/, 'unitQuantity must be a positive decimal string')
  .refine((v) => !/^0(?:\.0+)?$/.test(v), 'unitQuantity must be > 0');

export const parsedCandidateSchema = z
  .object({
    rawModelId: z.string().trim().min(1).max(160),
    rawModelName: z.string().trim().min(1).max(160).optional(),
    rateType: z.enum(RATE_TYPES),
    amount: decimalAmount,
    currency: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3}$/, 'Currency must be a 3-letter ISO code')
      .transform((v) => v.toUpperCase()),
    billingUnit: z.string().trim().min(1).max(40),
    unitQuantity: unitQuantity.default('1'),
    conditions: pricingConditionsSchema,
    sourceUrl: officialUrlSchema,
    rawSnippet: z.string().max(500).optional()
  })
  .superRefine((value, ctx) => {
    const tokenRates = new Set([
      'input_tokens',
      'output_tokens',
      'cached_input_tokens',
      'cache_write_tokens'
    ]);
    if (tokenRates.has(value.rateType) && value.billingUnit !== 'token') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['billingUnit'],
        message: `Token rate ${value.rateType} requires billingUnit "token"`
      });
    }
  });

export type ValidatedCandidate = z.infer<typeof parsedCandidateSchema>;

// Canonical hash for candidate deduplication across collection runs.
export function candidateHashOf(candidate: ParsedPriceCandidate): string {
  const canonical = JSON.stringify({
    rawModelId: candidate.rawModelId.trim().toLowerCase(),
    rateType: candidate.rateType,
    amount: candidate.amount.trim(),
    currency: candidate.currency.trim().toUpperCase(),
    billingUnit: candidate.billingUnit.trim().toLowerCase(),
    unitQuantity: candidate.unitQuantity.trim(),
    conditions: [...candidate.conditions]
      .map((c) => ({
        group: c.group,
        key: c.key,
        comparison: c.comparison,
        value: Array.isArray(c.value) ? c.value : c.value
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function contentHashOf(rawContent: string): string {
  return createHash('sha256').update(rawContent, 'utf8').digest('hex');
}
