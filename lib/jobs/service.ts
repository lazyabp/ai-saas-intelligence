import 'server-only';
import crypto from 'node:crypto';
import { and, count, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import {
  aiModels,
  aiPriceSources,
  aiSuppliers
} from '@/lib/db/intelligence-schema';
import { collectionJobLogs, collectionJobs } from '@/lib/db/worker-schema';
import { IntelligenceError } from '@/lib/intelligence/service';
import {
  DEFAULT_JOB_PRIORITY,
  DEFAULT_JOB_TIMEOUT_MS,
  DEFAULT_MAX_ATTEMPTS,
  JOB_STATUSES,
  PRODUCTION_JOB_TYPES,
  buildIdempotencyKey,
  parseJobPayload,
  supplierSlugSchema,
  type JobStatus,
  type JobType,
  type ProductionJobType
} from './contracts';
import { enqueueJob, getQueueJobState, removeQueueJob } from './queue';
import { z } from 'zod';

// Admin-facing job lifecycle service. Every method is invoked after
// requireAdminApi() from the route layer.

const positiveInt = z.number().int().positive();

export const createCollectionJobSchema = z
  .object({
    jobType: z.enum(PRODUCTION_JOB_TYPES),
    supplierSlug: supplierSlugSchema,
    sourceId: positiveInt.optional(),
    modelId: positiveInt.optional(),
    priority: z.number().int().min(1).max(9).optional(),
    scheduledAt: z.string().datetime({ offset: true }).optional(),
    maxAttempts: z.number().int().min(1).max(20).optional(),
    timeoutMs: z.number().int().min(1000).max(600_000).optional(),
    idempotencyKey: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9._:-]+$/, 'idempotencyKey may contain letters, digits, dot, underscore, colon or hyphen')
      .optional(),
    payload: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

export type CreateCollectionJobInput = z.infer<typeof createCollectionJobSchema>;

export const listCollectionJobsQuerySchema = z.object({
  status: z.enum(JOB_STATUSES).optional(),
  jobType: z.enum(PRODUCTION_JOB_TYPES).optional(),
  supplierSlug: supplierSlugSchema.optional(),
  sourceId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional()
});

type JobRow = typeof collectionJobs.$inferSelect;
type JobLogRow = typeof collectionJobLogs.$inferSelect;

export type SerializedJob = ReturnType<typeof serializeJob>;
export type SerializedJobLog = ReturnType<typeof serializeJobLog>;

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export function serializeJob(row: JobRow, supplierSlug: string | null) {
  return {
    id: row.id,
    jobType: row.jobType,
    status: row.status,
    priority: row.priority,
    supplierId: row.supplierId,
    supplierSlug,
    sourceId: row.sourceId,
    modelId: row.modelId,
    payload: row.payload,
    scheduledAt: iso(row.scheduledAt),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    timeoutMs: row.timeoutMs,
    idempotencyKey: row.idempotencyKey,
    bullJobId: row.bullJobId,
    workerId: row.workerId,
    collectionRunId: row.collectionRunId,
    createdByUserId: row.createdByUserId,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt)
  };
}

function serializeJobLog(row: JobLogRow) {
  return {
    id: row.id,
    jobId: row.jobId,
    attempt: row.attempt,
    stage: row.stage,
    level: row.level,
    message: row.message,
    metadata: row.metadata,
    workerId: row.workerId,
    createdAt: row.createdAt.toISOString()
  };
}

async function supplierSlugById(supplierId: number): Promise<string | null> {
  const [row] = await db
    .select({ slug: aiSuppliers.slug })
    .from(aiSuppliers)
    .where(eq(aiSuppliers.id, supplierId))
    .limit(1);
  return row?.slug ?? null;
}

export async function writeJobLog(values: {
  jobId: number;
  attempt?: number;
  stage: string;
  level?: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  metadata?: Record<string, unknown>;
  workerId?: string | null;
}) {
  await db.insert(collectionJobLogs).values({
    jobId: values.jobId,
    attempt: values.attempt && values.attempt > 0 ? values.attempt : 1,
    stage: values.stage,
    level: values.level ?? 'info',
    message: values.message,
    metadata: values.metadata ?? {},
    workerId: values.workerId ?? null
  });
}

const SOURCE_REQUIRED_TYPES = new Set<string>([
  'provider_page_collection',
  'provider_price_collection',
  'model_metadata_collection',
  'price_change_detection',
  'source_snapshot_creation',
  'candidate_validation',
  'scheduled_collection'
]);

async function resolveSource(supplierId: number, supplierSlug: string, sourceId: number | undefined) {
  if (sourceId) {
    const [source] = await db
      .select()
      .from(aiPriceSources)
      .where(and(eq(aiPriceSources.id, sourceId), eq(aiPriceSources.supplierId, supplierId)))
      .limit(1);
    if (!source) {
      throw new IntelligenceError(
        400,
        'SOURCE_NOT_FOUND',
        `Source ${sourceId} does not belong to ${supplierSlug}.`
      );
    }
    if (!source.isActive) {
      throw new IntelligenceError(400, 'SOURCE_INACTIVE', 'The official source is inactive.');
    }
    return source;
  }
  const [source] = await db
    .select()
    .from(aiPriceSources)
    .where(
      and(
        eq(aiPriceSources.supplierId, supplierId),
        eq(aiPriceSources.isActive, true),
        eq(aiPriceSources.sourceType, 'pricing_page')
      )
    )
    .orderBy(aiPriceSources.id)
    .limit(1);
  return source ?? null;
}

function buildPayloadForJob(input: {
  jobType: ProductionJobType;
  supplierSlug: string;
  source: { id: number } | null;
  scheduledAt: Date;
  rawPayload: Record<string, unknown>;
}): Record<string, unknown> {
  const raw = input.rawPayload;
  switch (input.jobType) {
    case 'source_snapshot_creation':
      if (!input.source) {
        throw new IntelligenceError(400, 'SOURCE_NOT_FOUND', 'sourceId is required for source_snapshot_creation.');
      }
      return { ...raw, sourceId: input.source.id };
    case 'monitoring_check':
    case 'failed_job_recovery':
      return { ...raw };
    case 'scheduled_collection': {
      if (!input.source) {
        throw new IntelligenceError(400, 'SOURCE_NOT_FOUND', 'sourceId is required for scheduled_collection.');
      }
      const scheduledAtValue =
        typeof raw.scheduledAt === 'string' ? raw.scheduledAt : input.scheduledAt.toISOString();
      return {
        ...raw,
        supplierSlug: input.supplierSlug,
        sourceId: input.source.id,
        scheduledAt: scheduledAtValue
      };
    }
    case 'manual_collection':
      return {
        ...raw,
        supplierSlug: input.supplierSlug,
        ...(input.source ? { sourceId: input.source.id } : {})
      };
    default:
      return {
        ...raw,
        supplierSlug: input.supplierSlug,
        ...(input.source ? { sourceId: input.source.id } : {})
      };
  }
}

export async function createCollectionJob(
  raw: unknown,
  options: { createdByUserId?: number | null } = {}
): Promise<{ job: SerializedJob; deduplicated: boolean }> {
  const input = createCollectionJobSchema.parse(raw);
  const jobType = input.jobType;

  const [supplier] = await db
    .select()
    .from(aiSuppliers)
    .where(eq(aiSuppliers.slug, input.supplierSlug))
    .limit(1);
  if (!supplier) {
    throw new IntelligenceError(
      404,
      'SUPPLIER_NOT_FOUND',
      `Supplier ${input.supplierSlug} must be created before scheduling collection jobs.`
    );
  }

  let source = await resolveSource(supplier.id, supplier.slug, input.sourceId);
  if (!source && SOURCE_REQUIRED_TYPES.has(jobType)) {
    throw new IntelligenceError(
      400,
      'SOURCE_NOT_FOUND',
      `No active official pricing source configured for ${input.supplierSlug}.`
    );
  }

  if (input.modelId) {
    const [model] = await db
      .select({ id: aiModels.id, supplierId: aiModels.supplierId })
      .from(aiModels)
      .where(eq(aiModels.id, input.modelId))
      .limit(1);
    if (!model || model.supplierId !== supplier.id) {
      throw new IntelligenceError(400, 'MODEL_NOT_FOUND', `Model ${input.modelId} does not belong to ${input.supplierSlug}.`);
    }
  }

  const now = new Date();
  let scheduledAt = now;
  if (input.scheduledAt) {
    const parsedDate = new Date(input.scheduledAt);
    if (Number.isNaN(parsedDate.getTime())) {
      throw new IntelligenceError(400, 'INVALID_SCHEDULED_AT', 'scheduledAt must be a valid ISO timestamp.');
    }
    scheduledAt = parsedDate;
  }

  const mergedRaw = buildPayloadForJob({
    jobType,
    supplierSlug: supplier.slug,
    source,
    scheduledAt,
    rawPayload: input.payload ?? {}
  });
  const validatedPayload = parseJobPayload(jobType, mergedRaw) as unknown as Record<string, unknown>;

  const payloadRecord = validatedPayload as Record<string, unknown>;
  const payloadRunId =
    typeof payloadRecord.collectionRunId === 'number' && Number.isInteger(payloadRecord.collectionRunId)
      ? payloadRecord.collectionRunId
      : null;

  const priority = input.priority ?? DEFAULT_JOB_PRIORITY;
  const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const timeoutMs = input.timeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  const idempotencyKey =
    input.idempotencyKey ??
    buildIdempotencyKey('admin', jobType, supplier.slug, Date.now(), crypto.randomUUID().slice(0, 8));

  const [existing] = await db
    .select()
    .from(collectionJobs)
    .where(eq(collectionJobs.idempotencyKey, idempotencyKey))
    .limit(1);
  if (existing) {
    if (existing.jobType !== jobType || existing.supplierId !== supplier.id) {
      throw new IntelligenceError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'idempotencyKey was already used for a different job request.'
      );
    }
    return {
      job: serializeJob(existing, supplier.slug),
      deduplicated: true
    };
  }

  let inserted: JobRow;
  try {
    [inserted] = await db
      .insert(collectionJobs)
      .values({
        jobType,
        supplierId: supplier.id,
        modelId: input.modelId ?? null,
        sourceId: source?.id ?? null,
        priority,
        payload: validatedPayload,
        status: 'queued',
        scheduledAt,
        attemptCount: 0,
        maxAttempts,
        timeoutMs,
        idempotencyKey,
        collectionRunId: payloadRunId,
        createdByUserId: options.createdByUserId ?? null
      })
      .returning();
  } catch (err) {
    if ((err as { code?: string })?.code === '23505') {
      const [raced] = await db
        .select()
        .from(collectionJobs)
        .where(eq(collectionJobs.idempotencyKey, idempotencyKey))
        .limit(1);
      if (raced) {
        if (raced.jobType !== jobType || raced.supplierId !== supplier.id) {
          throw new IntelligenceError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'idempotencyKey was already used for a different job request.'
          );
        }
        return { job: serializeJob(raced, supplier.slug), deduplicated: true };
      }
    }
    throw err;
  }

  const delayMs = scheduledAt.getTime() > now.getTime() ? scheduledAt.getTime() - now.getTime() : 0;
  let bullJobId: string;
  try {
    const enqueued = await enqueueJob({
      jobType: jobType as JobType,
      payload: validatedPayload,
      priority,
      delayMs,
      attempts: maxAttempts,
      idempotencyKey
    });
    bullJobId = enqueued.jobId;
  } catch (err) {
    const code = err instanceof IntelligenceError ? err.code : 'QUEUE_UNAVAILABLE';
    const message = err instanceof Error ? err.message : String(err);
    const failedAt = new Date();
    await db
      .update(collectionJobs)
      .set({
        status: 'failed',
        errorCode: code,
        errorMessage: message,
        finishedAt: failedAt,
        updatedAt: failedAt
      })
      .where(eq(collectionJobs.id, inserted.id));
    await writeJobLog({
      jobId: inserted.id,
      stage: 'enqueue_failed',
      level: 'error',
      message,
      metadata: { code, jobType }
    });
    if (err instanceof IntelligenceError) throw err;
    throw new IntelligenceError(503, 'QUEUE_UNAVAILABLE', 'Queue backend is currently unavailable.');
  }

  const [updated] = await db
    .update(collectionJobs)
    .set({ bullJobId, updatedAt: new Date() })
    .where(eq(collectionJobs.id, inserted.id))
    .returning();
  await writeJobLog({
    jobId: inserted.id,
    stage: 'enqueued',
    level: 'info',
    message: `Job ${jobType} enqueued for supplier ${supplier.slug}`,
    metadata: {
      bullJobId,
      jobType,
      priority,
      delayMs,
      scheduledAt: scheduledAt.toISOString(),
      sourceId: source?.id ?? null,
      idempotencyKey
    }
  });

  return { job: serializeJob(updated ?? inserted, supplier.slug), deduplicated: false };
}

export async function listCollectionJobs(rawQuery: Record<string, string> = {}) {
  const query = listCollectionJobsQuerySchema.parse(rawQuery);
  const limit = query.limit ?? 50;
  const offset = query.offset ?? 0;
  const conditions = [];
  if (query.status) conditions.push(eq(collectionJobs.status, query.status));
  if (query.jobType) conditions.push(eq(collectionJobs.jobType, query.jobType));
  if (query.supplierSlug) conditions.push(eq(aiSuppliers.slug, query.supplierSlug));
  if (query.sourceId) conditions.push(eq(collectionJobs.sourceId, query.sourceId));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, totalRows] = await Promise.all([
    db
      .select({ job: collectionJobs, supplierSlug: aiSuppliers.slug })
      .from(collectionJobs)
      .leftJoin(aiSuppliers, eq(aiSuppliers.id, collectionJobs.supplierId))
      .where(where)
      .orderBy(desc(collectionJobs.createdAt), desc(collectionJobs.id))
      .limit(limit)
      .offset(offset),
    db
      .select({ value: count() })
      .from(collectionJobs)
      .leftJoin(aiSuppliers, eq(aiSuppliers.id, collectionJobs.supplierId))
      .where(where)
  ]);

  return {
    jobs: rows.map((row) => serializeJob(row.job, row.supplierSlug)),
    total: totalRows[0]?.value ?? 0,
    limit,
    offset
  };
}

export async function getCollectionJobDetail(id: number) {
  const [row] = await db
    .select({ job: collectionJobs, supplierSlug: aiSuppliers.slug })
    .from(collectionJobs)
    .leftJoin(aiSuppliers, eq(aiSuppliers.id, collectionJobs.supplierId))
    .where(eq(collectionJobs.id, id))
    .limit(1);
  if (!row) {
    throw new IntelligenceError(404, 'JOB_NOT_FOUND', `Collection job ${id} was not found.`);
  }

  const [logs, queueState] = await Promise.all([
    db
      .select()
      .from(collectionJobLogs)
      .where(eq(collectionJobLogs.jobId, id))
      .orderBy(collectionJobLogs.createdAt, collectionJobLogs.id)
      .limit(500),
    (async () => {
      if (!row.job.bullJobId) {
        return { state: null as string | null, available: true as boolean, error: undefined as string | undefined };
      }
      try {
        const state = await getQueueJobState(row.job.bullJobId);
        return { state, available: true, error: undefined };
      } catch {
        return { state: null, available: false, error: 'QUEUE_UNAVAILABLE' };
      }
    })()
  ]);

  return {
    job: serializeJob(row.job, row.supplierSlug),
    logs: logs.map(serializeJobLog),
    queue: queueState
  };
}

export async function retryCollectionJob(id: number) {
  const [row] = await db
    .select()
    .from(collectionJobs)
    .where(eq(collectionJobs.id, id))
    .limit(1);
  if (!row) {
    throw new IntelligenceError(404, 'JOB_NOT_FOUND', `Collection job ${id} was not found.`);
  }
  if (!['failed', 'dead_letter', 'cancelled'].includes(row.status)) {
    throw new IntelligenceError(
      409,
      'JOB_NOT_RETRYABLE',
      `Job ${id} with status ${row.status} cannot be retried.`
    );
  }

  const now = new Date();
  const newKey = buildIdempotencyKey(
    row.idempotencyKey.slice(0, 120),
    'retry',
    Date.now(),
    crypto.randomUUID().slice(0, 8)
  );
  const [queued] = await db
    .update(collectionJobs)
    .set({
      status: 'queued',
      attemptCount: 0,
      startedAt: null,
      finishedAt: null,
      workerId: null,
      errorCode: null,
      errorMessage: null,
      idempotencyKey: newKey,
      bullJobId: null,
      scheduledAt: now,
      updatedAt: now
    })
    .where(eq(collectionJobs.id, id))
    .returning();
  await writeJobLog({
    jobId: id,
    stage: 'retry',
    level: 'warn',
    message: `Job ${id} retried by administrator`,
    metadata: { previousStatus: row.status, newIdempotencyKey: newKey }
  });

  try {
    const enqueued = await enqueueJob({
      jobType: row.jobType as JobType,
      payload: row.payload,
      priority: row.priority,
      attempts: row.maxAttempts,
      idempotencyKey: newKey
    });
    const [updated] = await db
      .update(collectionJobs)
      .set({ bullJobId: enqueued.jobId, updatedAt: new Date() })
      .where(eq(collectionJobs.id, id))
      .returning();
    await writeJobLog({
      jobId: id,
      stage: 'enqueued',
      level: 'info',
      message: `Retry job ${id} enqueued`,
      metadata: { bullJobId: enqueued.jobId, retry: true } as Record<string, unknown>
    });
    const slug = await supplierSlugById(updated.supplierId);
    return { job: serializeJob(updated, slug) };
  } catch (err) {
    const code = err instanceof IntelligenceError ? err.code : 'QUEUE_UNAVAILABLE';
    const message = err instanceof Error ? err.message : String(err);
    const failedAt = new Date();
    await db
      .update(collectionJobs)
      .set({
        status: 'failed',
        errorCode: code,
        errorMessage: message,
        finishedAt: failedAt,
        updatedAt: failedAt
      })
      .where(eq(collectionJobs.id, id));
    await writeJobLog({
      jobId: id,
      stage: 'enqueue_failed',
      level: 'error',
      message,
      metadata: { code, retry: true }
    });
    if (err instanceof IntelligenceError) throw err;
    throw new IntelligenceError(503, 'QUEUE_UNAVAILABLE', 'Queue backend is currently unavailable.');
  }
}

export async function cancelCollectionJob(id: number) {
  const [row] = await db
    .select()
    .from(collectionJobs)
    .where(eq(collectionJobs.id, id))
    .limit(1);
  if (!row) {
    throw new IntelligenceError(404, 'JOB_NOT_FOUND', `Collection job ${id} was not found.`);
  }
  if (row.status !== 'queued') {
    throw new IntelligenceError(
      409,
      'JOB_NOT_CANCELLABLE',
      `Job ${id} with status ${row.status} cannot be cancelled.`
    );
  }

  let removed = false;
  if (row.bullJobId) {
    removed = await removeQueueJob(row.bullJobId);
  }
  const now = new Date();
  const [updated] = await db
    .update(collectionJobs)
    .set({
      status: 'cancelled',
      finishedAt: now,
      errorCode: null,
      errorMessage: null,
      updatedAt: now
    })
    .where(eq(collectionJobs.id, id))
    .returning();
  await writeJobLog({
    jobId: id,
    stage: 'cancelled',
    level: 'warn',
    message: `Job ${id} cancelled by administrator`,
    metadata: { removedQueueJob: removed, previousBullJobId: row.bullJobId }
  });
  const slug = await supplierSlugById(updated.supplierId);
  return { job: serializeJob(updated, slug) };
}

export async function getJobStatusCounts() {
  const rows = await db
    .select({ status: collectionJobs.status, value: count() })
    .from(collectionJobs)
    .groupBy(collectionJobs.status);
  const counts: Record<string, number> = {};
  for (const status of JOB_STATUSES) counts[status] = 0;
  for (const row of rows) counts[row.status] = Number(row.value);
  return counts;
}

export type { JobStatus };
