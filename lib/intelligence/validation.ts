import { z } from 'zod';

export const VERIFICATION_STATUSES = [
  'draft',
  'pending_verification',
  'verified',
  'deprecated'
] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

// Draft and pending_verification are admin-only; public readers see verified
// (and deprecated for historical reference).
export const PUBLIC_VERIFICATION_STATUSES = ['verified', 'deprecated'] as const;

export const MODEL_STATUSES = ['active', 'deprecated', 'retired', 'unknown'] as const;
export const SOURCE_TYPES = [
  'pricing_page',
  'documentation',
  'announcement',
  'api_response'
] as const;

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const slugSchema = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(slugPattern, 'Slug must be lowercase letters, numbers and hyphens');

function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  // Block IPv4 loopback, private, link-local, and unspecified ranges.
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = ipv4.slice(1).map(Number);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
    return false;
  }
  // Block IPv6 loopback / unique-local / link-local / unspecified.
  if (
    host === '::1' ||
    host === '::' ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^fe[89ab][0-9a-f]:/.test(host)
  ) {
    return true;
  }
  return false;
}

export const officialUrlSchema = z
  .string()
  .trim()
  .min(1, 'URL is required')
  .max(2048, 'URL is too long')
  .url('Invalid URL')
  .refine((value) => {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      if (parsed.username || parsed.password) return false;
      return !isBlockedHost(parsed.hostname);
    } catch {
      return false;
    }
  }, 'URL must be a valid public http(s) official source URL');

const optionalOfficialUrlSchema = z
  .union([z.literal(''), z.null(), officialUrlSchema])
  .optional()
  .transform((v) => (v === '' || v === undefined || v === null ? null : v));

export const uploadedLogoPathSchema = z
  .string()
  .regex(/^\/uploads\/logos\/[a-z0-9][a-z0-9._-]*\.(?:png|jpe?g|webp|gif)$/i, 'Invalid uploaded logo path');

export const uploadthingLogoUrlSchema = z
  .string()
  .url('Invalid UploadThing URL')
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return (
        parsed.protocol === 'https:' &&
        (parsed.hostname === 'utfs.io' ||
          parsed.hostname.endsWith('.utfs.io') ||
          parsed.hostname === 'ufs.sh' ||
          parsed.hostname.endsWith('.ufs.sh'))
      );
    } catch {
      return false;
    }
  }, 'URL must be an UploadThing file URL');

// uploadedLogoPathSchema is retained only for legacy local logos already in the database.
export const logoUrlSchema = z.union([uploadthingLogoUrlSchema, uploadedLogoPathSchema, officialUrlSchema]);

const optionalLogoUrlSchema = z
  .union([z.literal(''), z.null(), logoUrlSchema])
  .optional()
  .transform((v) => (v === '' || v === undefined || v === null ? null : v));

const modalitiesSchema = z.array(z.string().trim().min(1).max(40)).max(20).default([]);
const verificationStatusSchema = z.enum(VERIFICATION_STATUSES).default('draft');
const lastVerifiedAtSchema = z.coerce.date().optional().nullable();

export const supplierInputSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  slug: slugSchema.max(80),
  name: z.string().trim().min(1).max(160),
  website: officialUrlSchema,
  pricingUrl: officialUrlSchema,
  logoUrl: optionalLogoUrlSchema,
  documentationUrl: optionalOfficialUrlSchema,
  providerCategory: z.string().trim().max(40).optional().nullable(),
  supportedModalities: modalitiesSchema,
  verificationStatus: verificationStatusSchema,
  lastVerifiedAt: lastVerifiedAtSchema
});

export const modelInputSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  supplierId: z.coerce.number().int().positive('A valid supplier is required'),
  modelId: z.string().trim().min(1).max(160),
  slug: slugSchema.max(180),
  modelName: z.string().trim().min(1).max(160),
  modality: z.string().trim().max(40).optional().nullable(),
  inputModalities: modalitiesSchema,
  outputModalities: modalitiesSchema,
  modelStatus: z.enum(MODEL_STATUSES).default('unknown'),
  contextWindow: z.coerce
    .number()
    .int('Context window must be an integer')
    .positive()
    .optional()
    .nullable(),
  sourceUrl: optionalOfficialUrlSchema,
  verificationStatus: verificationStatusSchema,
  lastVerifiedAt: lastVerifiedAtSchema
});

export const sourceInputSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  supplierId: z.coerce.number().int().positive('A valid supplier is required'),
  url: officialUrlSchema,
  title: z.string().trim().max(200).optional().nullable(),
  sourceType: z.enum(SOURCE_TYPES).default('pricing_page'),
  isActive: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(true)
    .transform((v) => v === true || v === 'true'),
  fetchIntervalSeconds: z.coerce.number().int().positive().max(2592000).default(86400)
});

export const sourcePatchSchema = sourceInputSchema.partial().omit({ id: true });

export const statusUpdateSchema = z.object({
  verificationStatus: z.enum(VERIFICATION_STATUSES)
});

const sortOrderSchema = z.enum(['asc', 'desc']).default('asc');
const pageSchema = z.coerce.number().int().min(1).max(10000).default(1);
const pageSizeSchema = z.coerce.number().int().min(1).max(50).default(20);
const optionalVerificationStatusSchema = z.preprocess(
  (value) => (value === '' || value === null || value === undefined ? undefined : value),
  z.enum(VERIFICATION_STATUSES).optional()
);

export const supplierQuerySchema = z.object({
  q: z.string().trim().max(120).optional().default(''),
  verificationStatus: optionalVerificationStatusSchema,
  category: z.string().trim().max(40).optional(),
  sort: z
    .enum(['name', 'slug', 'createdAt', 'updatedAt', 'lastVerifiedAt'])
    .default('name'),
  order: sortOrderSchema,
  page: pageSchema,
  pageSize: pageSizeSchema
});

export const modelQuerySchema = z.object({
  q: z.string().trim().max(120).optional().default(''),
  verificationStatus: optionalVerificationStatusSchema,
  supplierId: z.coerce.number().int().positive().optional(),
  modality: z.string().trim().max(40).optional(),
  sort: z
    .enum(['modelName', 'modelId', 'slug', 'createdAt', 'updatedAt', 'lastVerifiedAt'])
    .default('modelName'),
  order: sortOrderSchema,
  page: pageSchema,
  pageSize: pageSizeSchema
});

export const sourceQuerySchema = z.object({
  q: z.string().trim().max(120).optional().default(''),
  supplierId: z.coerce.number().int().positive().optional(),
  sourceType: z.enum(SOURCE_TYPES).optional(),
  isActive: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === true || v === 'true')),
  page: pageSchema,
  pageSize: pageSizeSchema
});

export function firstZodError(error: z.ZodError): string {
  return error.errors[0]?.message ?? 'Invalid input';
}
