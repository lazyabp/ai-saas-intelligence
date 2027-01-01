import { z } from 'zod';
import { pricingConditionsSchema } from './conditions';
import { RATE_TYPE_META, RATE_TYPES, workloadSchema } from './domain';

const decimalAmountSchema = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d{1,10})?$/, 'Must be a non-negative decimal with at most 10 fractional digits');

const unitQuantitySchema = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d{1,10})?$/, 'Must be a positive decimal with at most 10 fractional digits')
  .refine((v) => !/^0(?:\.0+)?$/.test(v), 'unitQuantity must be greater than zero');

const currencySchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{3}$/, 'Currency must be a 3-letter ISO-4217 code')
  .transform((v) => v.toUpperCase());

export const priceBaseSchema = z.object({
  rateType: z.enum(RATE_TYPES),
  amount: decimalAmountSchema,
  currency: currencySchema,
  billingUnit: z.string().trim().min(1).max(40),
  unitQuantity: unitQuantitySchema.default('1'),
  conditions: pricingConditionsSchema,
  effectiveFrom: z.string().datetime({ offset: true }).optional(),
  verifiedAt: z.string().datetime({ offset: true }).optional(),
  confidence: z
    .string()
    .trim()
    .regex(/^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/, 'Confidence must be between 0 and 1')
    .optional()
    .nullable(),
  changeReason: z.string().trim().max(500).optional().nullable()
});

export const priceInputSchema = priceBaseSchema
  .extend({
    modelId: z.coerce.number().int().positive(),
    sourceId: z.coerce.number().int().positive(),
    verificationStatus: z.enum(['verified', 'unverified']).default('unverified'),
    publicationStatus: z.enum(['draft', 'published']).default('draft')
  })
  .superRefine((value, ctx) => {
    const canonical = RATE_TYPE_META[value.rateType].canonicalBillingUnit;
    if (value.rateType !== 'other' && value.billingUnit !== canonical) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['billingUnit'],
        message: `billingUnit for ${value.rateType} must be "${canonical}"`
      });
    }
    if (value.publicationStatus === 'published' && value.verificationStatus !== 'verified') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['verificationStatus'],
        message: 'Published prices must be verified'
      });
    }
    if (value.verificationStatus === 'verified' && !value.verifiedAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['verifiedAt'],
        message: 'Verified prices require verifiedAt'
      });
    }
  });

export const publishPriceChangeSchema = priceBaseSchema
  .extend({
    sourceId: z.coerce.number().int().positive(),
    effectiveFrom: z.string().datetime({ offset: true })
  })
  .superRefine((value, ctx) => {
    const canonical = RATE_TYPE_META[value.rateType].canonicalBillingUnit;
    if (value.rateType !== 'other' && value.billingUnit !== canonical) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['billingUnit'],
        message: `billingUnit for ${value.rateType} must be "${canonical}"`
      });
    }
  });

export const priceQuerySchema = z.object({
  q: z.string().trim().max(120).optional().default(''),
  modelSlug: z.string().trim().max(180).optional(),
  rateType: z.enum(RATE_TYPES).optional(),
  currency: currencySchema.optional(),
  verificationStatus: z.enum(['verified', 'unverified']).optional(),
  publicationStatus: z.enum(['draft', 'published']).optional(),
  includeHistory: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => v === true || v === 'true'),
  at: z.string().datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20)
});

export const calculateRequestSchema = z.object({
  modelSlug: z.string().trim().min(1).max(180),
  workload: workloadSchema
});

export const compareRequestSchema = z.object({
  modelSlugs: z
    .array(z.string().trim().min(1).max(180))
    .min(1)
    .max(20)
    .refine((v) => new Set(v).size === v.length, 'Duplicate modelSlugs are not allowed'),
  workload: workloadSchema
});
