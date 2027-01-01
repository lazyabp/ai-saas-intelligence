import { z } from 'zod';

// Shared worker/job contracts. Imported by both the Next.js control plane and
// the standalone worker process, so this module must stay free of Node-only or
// Next-specific imports.

export const JOB_QUEUE_NAME = 'ai-collection-jobs';
export const WORKER_VERSION = '1.0.0';

export const PRODUCTION_JOB_TYPES = [
  'provider_page_collection',
  'provider_price_collection',
  'model_metadata_collection',
  'price_change_detection',
  'source_snapshot_creation',
  'candidate_validation',
  'manual_collection',
  'scheduled_collection',
  'monitoring_check',
  'failed_job_recovery'
] as const;

export type ProductionJobType = (typeof PRODUCTION_JOB_TYPES)[number];

// Infrastructure test job used by Phase 1 worker/queue verification. It is not
// written to collection_jobs (whose CHECK constraint lists production types).
export const TEST_JOB_TYPE = 'test_job' as const;

export const ALL_JOB_TYPES = [...PRODUCTION_JOB_TYPES, TEST_JOB_TYPE] as const;

export type JobType = (typeof ALL_JOB_TYPES)[number];

export const JOB_STATUSES = [
  'queued',
  'active',
  'completed',
  'failed',
  'cancelled',
  'dead_letter'
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const WORKER_STATUSES = ['active', 'draining', 'offline'] as const;
export type WorkerStatus = (typeof WORKER_STATUSES)[number];

export const WORKER_SCOPES = [
  'worker:register',
  'worker:heartbeat',
  'worker:jobs',
  'worker:results',
  'worker:failures',
  'worker:health'
] as const;
export type WorkerScope = (typeof WORKER_SCOPES)[number];

export const COLLECTION_SUPPLIER_SLUGS = [
  'openai',
  'anthropic',
  'google-gemini',
  'deepseek',
  'mistral'
] as const;

export type SupplierSlug = (typeof COLLECTION_SUPPLIER_SLUGS)[number];

export const supplierSlugSchema = z.enum(COLLECTION_SUPPLIER_SLUGS);

export const JOB_PRIORITY = {
  high: 1,
  normal: 5,
  low: 9
} as const;

export const DEFAULT_JOB_PRIORITY = JOB_PRIORITY.normal;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_JOB_TIMEOUT_MS = 60_000;
export const BACKOFF_BASE_DELAY_MS = 2_000;
export const BACKOFF_MAX_DELAY_MS = 60_000;
export const BACKOFF_JITTER_RATIO = 0.3;
export const CUSTOM_BACKOFF_TYPE = 'exponential-jitter';

// Exponential backoff with jitter for retries (attempt >= 1).
export function computeBackoffDelayMs(
  attempt: number,
  random: () => number = Math.random
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const base = Math.min(
    BACKOFF_MAX_DELAY_MS,
    BACKOFF_BASE_DELAY_MS * 2 ** (safeAttempt - 1)
  );
  const jitter = base * BACKOFF_JITTER_RATIO * Math.max(0, Math.min(1, random()));
  return Math.round(base + jitter);
}

export const workerIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/,
    'workerId must contain only letters, digits, dot, underscore, colon or hyphen'
  );

const positiveInt = z.number().int().positive();
const metadataSchema = z.record(z.string(), z.unknown());

// --- Job payloads (identifiers and small parameters only; no raw HTML) ---

export const providerPageCollectionPayloadSchema = z
  .object({
    supplierSlug: supplierSlugSchema,
    sourceId: positiveInt,
    collectionRunId: positiveInt.optional()
  })
  .strict();

export const providerPriceCollectionPayloadSchema = z
  .object({
    supplierSlug: supplierSlugSchema,
    sourceId: positiveInt,
    collectionRunId: positiveInt.optional()
  })
  .strict();

export const modelMetadataCollectionPayloadSchema = z
  .object({
    supplierSlug: supplierSlugSchema,
    sourceId: positiveInt,
    collectionRunId: positiveInt.optional()
  })
  .strict();

export const priceChangeDetectionPayloadSchema = z
  .object({
    supplierSlug: supplierSlugSchema,
    sourceId: positiveInt,
    snapshotId: positiveInt,
    collectionRunId: positiveInt
  })
  .strict();

export const sourceSnapshotCreationPayloadSchema = z
  .object({
    sourceId: positiveInt,
    collectionRunId: positiveInt
  })
  .strict();

export const candidateValidationPayloadSchema = z
  .object({
    supplierSlug: supplierSlugSchema,
    sourceId: positiveInt,
    snapshotId: positiveInt,
    collectionRunId: positiveInt,
    candidateIndexes: z.array(z.number().int().min(0)).max(1000).optional()
  })
  .strict();

export const manualCollectionPayloadSchema = z
  .object({
    supplierSlug: supplierSlugSchema,
    sourceId: positiveInt.optional(),
    requestId: z.string().trim().min(1).max(100).optional()
  })
  .strict();

export const scheduledCollectionPayloadSchema = z
  .object({
    supplierSlug: supplierSlugSchema,
    sourceId: positiveInt,
    scheduledAt: z.string().datetime({ offset: true }).optional()
  })
  .strict();

export const monitoringCheckPayloadSchema = z
  .object({
    scope: z.enum(['all', 'workers', 'queue', 'schedules']).optional()
  })
  .strict();

export const failedJobRecoveryPayloadSchema = z
  .object({
    scope: z.enum(['stalled', 'stale_runs', 'all']).optional()
  })
  .strict();

export const testJobPayloadSchema = z
  .object({
    message: z.string().trim().max(200).optional(),
    sleepMs: z.number().int().min(0).max(30_000).default(0)
  })
  .strict();

export const JOB_PAYLOAD_SCHEMAS = {
  provider_page_collection: providerPageCollectionPayloadSchema,
  provider_price_collection: providerPriceCollectionPayloadSchema,
  model_metadata_collection: modelMetadataCollectionPayloadSchema,
  price_change_detection: priceChangeDetectionPayloadSchema,
  source_snapshot_creation: sourceSnapshotCreationPayloadSchema,
  candidate_validation: candidateValidationPayloadSchema,
  manual_collection: manualCollectionPayloadSchema,
  scheduled_collection: scheduledCollectionPayloadSchema,
  monitoring_check: monitoringCheckPayloadSchema,
  failed_job_recovery: failedJobRecoveryPayloadSchema,
  test_job: testJobPayloadSchema
} as const;

export type JobPayloadMap = {
  [K in keyof typeof JOB_PAYLOAD_SCHEMAS]: z.infer<(typeof JOB_PAYLOAD_SCHEMAS)[K]>;
};

export function parseJobPayload<T extends JobType>(
  jobType: T,
  data: unknown
): JobPayloadMap[T] {
  const schema = JOB_PAYLOAD_SCHEMAS[jobType];
  if (!schema) {
    throw new Error(`Unknown job type: ${String(jobType)}`);
  }
  return schema.parse(data) as JobPayloadMap[T];
}

// Deterministic idempotency key helper (e.g. buildIdempotencyKey('manual', 'req-1')).
export function buildIdempotencyKey(...parts: (string | number)[]): string {
  return parts
    .map((part) => String(part).trim().replace(/\s+/g, '_'))
    .filter(Boolean)
    .join(':')
    .slice(0, 200);
}

// --- Worker control-plane API contracts ---

export const workerRegisterSchema = z
  .object({
    workerId: workerIdSchema,
    hostname: z.string().trim().max(255).optional(),
    pid: z.number().int().positive().max(2_000_000).optional(),
    version: z.string().trim().max(64).optional(),
    capabilities: metadataSchema.optional(),
    concurrency: z.number().int().min(1).max(64).default(1),
    metadata: metadataSchema.optional()
  })
  .strict();

export type WorkerRegisterInput = z.infer<typeof workerRegisterSchema>;

export const workerHeartbeatSchema = z
  .object({
    workerId: workerIdSchema,
    status: z.enum(WORKER_STATUSES),
    activeJobs: z.number().int().min(0).max(1000).default(0),
    metadata: metadataSchema.optional()
  })
  .strict();

export type WorkerHeartbeatInput = z.infer<typeof workerHeartbeatSchema>;

export const workerJobStartedSchema = z
  .object({
    job_id: z.union([
      z.number().int().positive(),
      z.string().trim().min(1).max(128)
    ]),
    worker_id: workerIdSchema,
    attempt: z.number().int().positive().max(100).optional()
  })
  .strict();

export type WorkerJobStartedInput = z.infer<typeof workerJobStartedSchema>;

export const workerFailureSchema = z
  .object({
    job_id: z.union([
      z.number().int().positive(),
      z.string().trim().min(1).max(128)
    ]),
    worker_id: workerIdSchema,
    error_code: z.string().trim().min(1).max(64),
    error_message: z.string().trim().min(1).max(2000),
    attempt: z.number().int().positive().optional(),
    retryable: z.boolean().optional()
  })
  .strict();

export type WorkerFailureInput = z.infer<typeof workerFailureSchema>;

const snapshotPayloadSchema = z
  .object({
    contentType: z.string().max(100).nullable().optional(),
    rawContent: z.string().max(2_500_000),
    byteSize: z.number().int().nonnegative().max(2_500_000).optional()
  })
  .strict();

export const workerResultSchema = z
  .object({
    job_id: z.union([
      z.number().int().positive(),
      z.string().trim().min(1).max(128)
    ]),
    worker_id: workerIdSchema,
    provider_slug: supplierSlugSchema,
    source_url: z.string().trim().url().max(2048),
    collected_at: z.string().datetime({ offset: true }),
    http_status: z.number().int().min(100).max(599),
    content_hash: z.string().regex(/^[a-f0-9]{64}$/i),
    parser_version: z.string().trim().min(1).max(64),
    structured_data: metadataSchema,
    validation_status: z.enum(['valid', 'invalid', 'skipped']),
    attempt: z.number().int().positive().max(100).optional(),
    snapshot: snapshotPayloadSchema.optional(),
    error: z
      .object({
        code: z.string().trim().min(1).max(64),
        message: z.string().trim().min(1).max(2000)
      })
      .strict()
      .optional()
  })
  .strict();

export type WorkerResultInput = z.infer<typeof workerResultSchema>;

// Queue-time job data validation before enqueueing from the control plane.
export function validateQueueJob(
  jobType: string,
  payload: unknown
): { ok: true; jobType: JobType; payload: unknown } | { ok: false; message: string } {
  if (!(ALL_JOB_TYPES as readonly string[]).includes(jobType)) {
    return { ok: false, message: `Unknown job type: ${jobType}` };
  }
  const parsed = JOB_PAYLOAD_SCHEMAS[jobType as JobType].safeParse(payload);
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.errors[0]?.message ?? 'Invalid job payload'
    };
  }
  return { ok: true, jobType: jobType as JobType, payload: parsed.data };
}
