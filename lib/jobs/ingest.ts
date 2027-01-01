import 'server-only';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/drizzle';
import {
  aiPriceSources,
  aiSuppliers
} from '@/lib/db/intelligence-schema';
import { collectionJobLogs, collectionJobs, workerInstances } from '@/lib/db/worker-schema';
import { CollectionFetchError, assertAllowedOfficialUrl } from '@/lib/collection/fetcher';
import { getParser } from '@/lib/collection/parsers';
import { contentHashOf, parsedCandidateSchema } from '@/lib/collection/validation';
import { IntelligenceError } from '@/lib/intelligence/service';
import { officialUrlSchema } from '@/lib/intelligence/validation';
import { RATE_TYPES } from '@/lib/pricing/domain';
import { pricingConditionsSchema } from '@/lib/pricing/conditions';
import {
  PRODUCTION_JOB_TYPES,
  type ProductionJobType,
  type WorkerFailureInput,
  type WorkerJobStartedInput,
  type WorkerResultInput
} from './contracts';
import { writeJobLog } from './service';

// Worker ingestion service: validates untrusted worker submissions before any
// state change. Phase 2 intentionally persists only job state + audit logs;
// snapshot/candidate/run persistence is handled by Phase 3/4 ingestion hooks.
// Price publication is NEVER reachable from this module.

const MAX_SNAPSHOT_BYTES = 2_500_000;
const MAX_STRUCTURED_DATA_BYTES = 500_000;
const DEFAULT_CLOCK_SKEW_MS = 10 * 60_000;

type JobRow = typeof collectionJobs.$inferSelect;
type SupplierRow = typeof aiSuppliers.$inferSelect;

function clockSkewMs(): number {
  const raw = Number(process.env.WORKER_RESULT_CLOCK_SKEW_MS);
  if (Number.isFinite(raw) && raw >= 1000) return Math.floor(raw);
  return DEFAULT_CLOCK_SKEW_MS;
}

function intervalMs(attempt: number) {
  return Math.max(1, attempt);
}

async function findJobForWorker(jobId: number | string): Promise<JobRow | null> {
  if (typeof jobId === 'number') {
    const [row] = await db
      .select()
      .from(collectionJobs)
      .where(eq(collectionJobs.id, jobId))
      .limit(1);
    return row ?? null;
  }
  const [byBull] = await db
    .select()
    .from(collectionJobs)
    .where(eq(collectionJobs.bullJobId, jobId))
    .limit(1);
  if (byBull) return byBull;
  if (/^\d+$/.test(jobId)) {
    const numericId = Number(jobId);
    if (Number.isInteger(numericId) && numericId > 0) {
      const [byId] = await db
        .select()
        .from(collectionJobs)
        .where(eq(collectionJobs.id, numericId))
        .limit(1);
      return byId ?? null;
    }
  }
  return null;
}

async function workerExists(workerId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: workerInstances.id })
    .from(workerInstances)
    .where(eq(workerInstances.workerId, workerId))
    .limit(1);
  return Boolean(row);
}

async function supplierForJob(job: JobRow): Promise<SupplierRow | null> {
  const [row] = await db
    .select()
    .from(aiSuppliers)
    .where(eq(aiSuppliers.id, job.supplierId))
    .limit(1);
  return row ?? null;
}

async function latestResultLog(jobId: number) {
  const [row] = await db
    .select()
    .from(collectionJobLogs)
    .where(and(eq(collectionJobLogs.jobId, jobId), eq(collectionJobLogs.stage, 'result')))
    .orderBy(desc(collectionJobLogs.id))
    .limit(1);
  return row ?? null;
}

type WorkerJobView = {
  id: number;
  jobType: string;
  status: string;
  supplierId: number;
  sourceId: number | null;
  modelId: number | null;
  attemptCount: number;
  maxAttempts: number;
  timeoutMs: number;
  workerId: string | null;
  collectionRunId: number | null;
  errorCode: string | null;
  errorMessage: string | null;
};

function workerJobView(row: JobRow): WorkerJobView {
  return {
    id: row.id,
    jobType: row.jobType,
    status: row.status,
    supplierId: row.supplierId,
    sourceId: row.sourceId,
    modelId: row.modelId,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    timeoutMs: row.timeoutMs,
    workerId: row.workerId,
    collectionRunId: row.collectionRunId,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage
  };
}

// --- Structured data schemas per production job type ---

const candidateCollectionSchema = z
  .object({
    candidates: z.array(parsedCandidateSchema).max(500).default([]),
    rawModelIds: z.array(z.string().trim().min(1).max(160)).max(500).optional(),
    warnings: z.array(z.string().trim().max(500)).max(200).optional()
  })
  .strict();

const modelMetadataSchema = z
  .object({
    rawModelId: z.string().trim().min(1).max(160),
    rawModelName: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().max(2000).optional(),
    modalities: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    contextWindow: z.number().int().positive().max(100_000_000).optional(),
    maxOutputTokens: z.number().int().positive().max(100_000_000).optional(),
    sourceUrl: officialUrlSchema,
    warnings: z.array(z.string().trim().max(500)).max(50).optional()
  })
  .strict();

const modelMetadataCollectionSchema = z
  .object({
    models: z.array(modelMetadataSchema).max(200).default([]),
    warnings: z.array(z.string().trim().max(500)).max(200).optional()
  })
  .strict();

const priceChangeSchema = z
  .object({
    rawModelId: z.string().trim().min(1).max(160),
    rateType: z.enum(RATE_TYPES),
    previousAmount: z
      .string()
      .trim()
      .regex(/^\d+(?:\.\d{1,10})?$/)
      .optional(),
    newAmount: z
      .string()
      .trim()
      .regex(/^\d+(?:\.\d{1,10})?$/)
      .optional(),
    currency: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3}$/)
      .transform((v) => v.toUpperCase()),
    billingUnit: z.string().trim().min(1).max(40),
    unitQuantity: z
      .string()
      .trim()
      .regex(/^\d+(?:\.\d{1,10})?$/)
      .default('1'),
    conditions: pricingConditionsSchema,
    sourceUrl: officialUrlSchema
  })
  .strict();

const priceChangeDetectionSchema = z
  .object({
    changes: z.array(priceChangeSchema).max(500).default([]),
    warnings: z.array(z.string().trim().max(500)).max(200).optional()
  })
  .strict();

const sourceSnapshotCreationSchema = z
  .object({
    warnings: z.array(z.string().trim().max(500)).max(200).optional()
  })
  .strict();

const monitoringCheckSchema = z
  .object({
    status: z.enum(['ok', 'degraded', 'failed']).optional(),
    details: z
      .record(
        z.string(),
        z.union([z.string(), z.number(), z.boolean(), z.null()])
      )
      .optional(),
    warnings: z.array(z.string().trim().max(500)).max(200).optional()
  })
  .strict();

const failedJobRecoverySchema = z
  .object({
    recoveredJobIds: z.array(z.number().int().positive()).max(1000).optional(),
    warnings: z.array(z.string().trim().max(500)).max(200).optional()
  })
  .strict();

const STRUCTURED_DATA_SCHEMAS: Record<ProductionJobType, z.ZodTypeAny> = {
  provider_page_collection: candidateCollectionSchema,
  provider_price_collection: candidateCollectionSchema,
  model_metadata_collection: modelMetadataCollectionSchema,
  price_change_detection: priceChangeDetectionSchema,
  source_snapshot_creation: sourceSnapshotCreationSchema,
  candidate_validation: candidateCollectionSchema,
  manual_collection: candidateCollectionSchema,
  scheduled_collection: candidateCollectionSchema,
  monitoring_check: monitoringCheckSchema,
  failed_job_recovery: failedJobRecoverySchema
};

const RESULT_ALLOWED_JOB_TYPES = new Set<string>(PRODUCTION_JOB_TYPES);

const FORBIDDEN_FIELD_KEYS = new Set([
  'publicationstatus',
  'verificationstatus',
  'reviewstatus',
  'approved',
  'reviewed',
  'revieweruserid',
  'reviewedat',
  'reviewnote',
  'effectiveto',
  'effectivefrom',
  'published',
  'publishedat',
  'priceversionid',
  'resultingpriceversionid',
  'publicationstatusupdated'
]);

function findForbiddenField(value: unknown, path = ''): string | null {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const found = findForbiddenField(value[i], `${path}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.replace(/_/g, '').toLowerCase();
    if (FORBIDDEN_FIELD_KEYS.has(normalized)) {
      return path ? `${path}.${key}` : key;
    }
    const found = findForbiddenField(nested, path ? `${path}.${key}` : key);
    if (found) return found;
  }
  return null;
}

function forbiddenPublicationField(value: unknown): string | null {
  const found = findForbiddenField(value);
  if (found) return found;
  return null;
}

async function logResultRejected(
  job: JobRow,
  workerId: string,
  attempt: number,
  code: string,
  message: string,
  metadata: Record<string, unknown> = {}
) {
  await writeJobLog({
    jobId: job.id,
    attempt: intervalMs(attempt),
    stage: 'result_rejected',
    level: 'warn',
    message: `${code}: ${message}`.slice(0, 2000),
    metadata: { code, ...metadata },
    workerId
  });
}

async function rejectResult(
  job: JobRow,
  input: WorkerResultInput,
  attempt: number,
  code: string,
  message: string,
  metadata: Record<string, unknown> = {},
  status = 400
): Promise<never> {
  await logResultRejected(job, input.worker_id, attempt, code, message, {
    providerSlug: input.provider_slug,
    contentHash: input.content_hash,
    ...metadata
  });
  throw new IntelligenceError(status, code, message);
}

// --- Job started ---

export async function recordJobStarted(input: WorkerJobStartedInput) {
  const job = await findJobForWorker(input.job_id);
  if (!job) {
    throw new IntelligenceError(404, 'JOB_NOT_FOUND', `Job ${String(input.job_id)} was not found.`);
  }
  if (!(await workerExists(input.worker_id))) {
    throw new IntelligenceError(
      404,
      'WORKER_NOT_REGISTERED',
      `Worker ${input.worker_id} is not registered.`
    );
  }
  if (job.status === 'cancelled') {
    throw new IntelligenceError(409, 'JOB_CANCELLED', `Job ${job.id} is cancelled.`);
  }
  if (['completed', 'failed', 'dead_letter'].includes(job.status)) {
    throw new IntelligenceError(
      409,
      'JOB_ALREADY_FINALIZED',
      `Job ${job.id} is already ${job.status}.`
    );
  }

  const attempt = input.attempt ?? Math.max(1, job.attemptCount || 1);
  if (
    job.status === 'active' &&
    job.workerId === input.worker_id &&
    attempt <= job.attemptCount
  ) {
    return { job: workerJobView(job), duplicate: true };
  }

  const now = new Date();
  const [updated] = await db
    .update(collectionJobs)
    .set({
      status: 'active',
      workerId: input.worker_id,
      attemptCount: sql`greatest(${collectionJobs.attemptCount}, ${attempt})`,
      startedAt: now,
      finishedAt: null,
      errorCode: null,
      errorMessage: null,
      updatedAt: now
    })
    .where(eq(collectionJobs.id, job.id))
    .returning();
  await writeJobLog({
    jobId: job.id,
    attempt,
    stage: 'started',
    level: 'info',
    message: `Job ${job.id} started by worker ${input.worker_id}`,
    metadata: {
      attempt,
      jobType: job.jobType,
      jobReference: String(input.job_id),
      bullJobId: job.bullJobId
    },
    workerId: input.worker_id
  });
  return { job: workerJobView(updated ?? job), duplicate: false };
}

// --- Result ingestion ---

function allowedParserVersions(slug: WorkerResultInput['provider_slug']): {
  parserName: string;
  parserVersion: string;
  allowed: Set<string>;
} {
  const parser = getParser(slug);
  const allowed = new Set([
    parser.name,
    parser.version,
    `${parser.name}@${parser.version}`,
    `${parser.name}:${parser.version}`,
    `${parser.name}/${parser.version}`
  ]);
  return { parserName: parser.name, parserVersion: parser.version, allowed };
}

export async function ingestWorkerResult(input: WorkerResultInput) {
  const job = await findJobForWorker(input.job_id);
  if (!job) {
    throw new IntelligenceError(404, 'JOB_NOT_FOUND', `Job ${String(input.job_id)} was not found.`);
  }
  if (!(await workerExists(input.worker_id))) {
    throw new IntelligenceError(
      404,
      'WORKER_NOT_REGISTERED',
      `Worker ${input.worker_id} is not registered.`
    );
  }

  const attempt = input.attempt ?? Math.max(1, job.attemptCount || 1);
  const normalizedHash = input.content_hash.toLowerCase();

  if (job.status === 'cancelled') {
    throw new IntelligenceError(409, 'JOB_CANCELLED', `Job ${job.id} is cancelled.`);
  }
  if (['completed', 'failed', 'dead_letter'].includes(job.status)) {
    const latest = await latestResultLog(job.id);
    const previousHash =
      latest && typeof latest.metadata?.contentHash === 'string'
        ? latest.metadata.contentHash
        : null;
    if (previousHash && previousHash === normalizedHash) {
      return {
        accepted: true,
        duplicate: true,
        job: workerJobView(job),
        validation: {
          status: latest?.metadata?.validationStatus ?? null,
          parserName: latest?.metadata?.parserName ?? null,
          parserVersion: latest?.metadata?.parserVersion ?? null
        }
      };
    }
    throw new IntelligenceError(
      409,
      'JOB_ALREADY_FINALIZED',
      `Job ${job.id} is already ${job.status}.`
    );
  }
  if (!RESULT_ALLOWED_JOB_TYPES.has(job.jobType)) {
    throw new IntelligenceError(
      400,
      'UNSUPPORTED_JOB_TYPE',
      `Job type ${job.jobType} does not accept worker results.`
    );
  }

  const supplier = await supplierForJob(job);
  if (!supplier) {
    throw new IntelligenceError(
      500,
      'JOB_SUPPLIER_MISSING',
      `Supplier ${job.supplierId} for job ${job.id} no longer exists.`
    );
  }
  if (supplier.slug !== input.provider_slug) {
    await rejectResult(
      job,
      input,
      attempt,
      'PROVIDER_MISMATCH',
      `Result provider ${input.provider_slug} does not match job provider ${supplier.slug}.`
    );
  }

  // Source URL validation: official allowlist + configured source revalidation.
  try {
    assertAllowedOfficialUrl(input.source_url, input.provider_slug);
  } catch (err) {
    const detail =
      err instanceof CollectionFetchError || err instanceof Error ? err.message : String(err);
    await rejectResult(job, input, attempt, 'SOURCE_URL_NOT_ALLOWED', detail, {
      sourceUrl: input.source_url.slice(0, 500)
    });
  }
  if (job.sourceId) {
    const [source] = await db
      .select({ url: aiPriceSources.url })
      .from(aiPriceSources)
      .where(eq(aiPriceSources.id, job.sourceId))
      .limit(1);
    if (!source) {
      await rejectResult(
        job,
        input,
        attempt,
        'JOB_SOURCE_MISSING',
        `Configured source ${job.sourceId} no longer exists.`
      );
    } else {
      try {
        assertAllowedOfficialUrl(source.url, input.provider_slug);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        await rejectResult(
          job,
          input,
          attempt,
          'SOURCE_CONFIGURED_URL_INVALID',
          `Configured source URL is not an official URL: ${detail}`
        );
      }
    }
  }

  // Timestamp skew validation.
  const collectedAt = new Date(input.collected_at);
  if (Number.isNaN(collectedAt.getTime())) {
    await rejectResult(job, input, attempt, 'INVALID_COLLECTED_AT', 'collected_at is not a valid timestamp.');
  }
  const skew = clockSkewMs();
  const now = Date.now();
  if (collectedAt.getTime() > now + skew) {
    await rejectResult(
      job,
      input,
      attempt,
      'COLLECTED_AT_IN_FUTURE',
      'collected_at is too far in the future.'
    );
  }
  if (collectedAt.getTime() < now - skew) {
    await rejectResult(job, input, attempt, 'COLLECTED_AT_TOO_OLD', 'collected_at is too old.');
  }

  if (input.http_status < 200 || input.http_status >= 300) {
    await rejectResult(
      job,
      input,
      attempt,
      'HTTP_STATUS_NOT_SUCCESS',
      `Result http_status ${input.http_status} is not a 2xx success.`
    );
  }

  const { parserName, parserVersion, allowed } = allowedParserVersions(input.provider_slug);
  if (!allowed.has(input.parser_version)) {
    await rejectResult(
      job,
      input,
      attempt,
      'PARSER_VERSION_NOT_ALLOWED',
      `parser_version ${input.parser_version} is not allowlisted for ${input.provider_slug}.`
    );
  }

  // Snapshot content integrity.
  let snapshotByteSize: number | null = null;
  if (input.snapshot) {
    const computedBytes = Buffer.byteLength(input.snapshot.rawContent, 'utf8');
    if (computedBytes > MAX_SNAPSHOT_BYTES) {
      await rejectResult(
        job,
        input,
        attempt,
        'SNAPSHOT_TOO_LARGE',
        `Snapshot payload is ${computedBytes} bytes; limit is ${MAX_SNAPSHOT_BYTES}.`
      );
    }
    if (
      input.snapshot.byteSize !== undefined &&
      input.snapshot.byteSize !== computedBytes
    ) {
      await rejectResult(
        job,
        input,
        attempt,
        'SNAPSHOT_BYTE_SIZE_MISMATCH',
        `snapshot.byteSize ${input.snapshot.byteSize} does not match computed ${computedBytes}.`
      );
    }
    const recomputed = contentHashOf(input.snapshot.rawContent);
    if (recomputed !== normalizedHash) {
      await rejectResult(
        job,
        input,
        attempt,
        'CONTENT_HASH_MISMATCH',
        'content_hash does not match SHA-256 of snapshot.rawContent.'
      );
    }
    snapshotByteSize = computedBytes;
  }

  // Structured data validation + publication field rejection.
  const forbidden = forbiddenPublicationField(input.structured_data);
  if (forbidden) {
    await rejectResult(
      job,
      input,
      attempt,
      'FORBIDDEN_FIELD',
      `Worker results must not include publication field ${forbidden}.`
    );
  }
  let structuredSize = 0;
  try {
    structuredSize = Buffer.byteLength(JSON.stringify(input.structured_data), 'utf8');
  } catch {
    await rejectResult(
      job,
      input,
      attempt,
      'INVALID_STRUCTURED_DATA',
      'structured_data is not serializable.'
    );
  }
  if (structuredSize > MAX_STRUCTURED_DATA_BYTES) {
    await rejectResult(
      job,
      input,
      attempt,
      'STRUCTURED_DATA_TOO_LARGE',
      `structured_data is ${structuredSize} bytes; limit is ${MAX_STRUCTURED_DATA_BYTES}.`
    );
  }
  const structuredSchema = STRUCTURED_DATA_SCHEMAS[job.jobType as ProductionJobType];
  if (!structuredSchema) {
    await rejectResult(
      job,
      input,
      attempt,
      'UNSUPPORTED_JOB_TYPE',
      `No structured_data schema for job type ${job.jobType}.`
    );
  }
  const parsedStructured = structuredSchema.safeParse(input.structured_data);
  if (!parsedStructured.success) {
    const issue = parsedStructured.error.errors[0];
    const detail = issue ? `${issue.path.join('.') || 'structured_data'}: ${issue.message}` : 'Invalid structured_data';
    await rejectResult(job, input, attempt, 'INVALID_STRUCTURED_DATA', detail);
  }
  const structured = parsedStructured.data as Record<string, unknown>;

  // Candidate source URLs must belong to the provider allowlist too.
  const candidates = Array.isArray(structured.candidates)
    ? (structured.candidates as Array<{ sourceUrl: string }>)
    : [];
  for (const candidate of candidates) {
    try {
      assertAllowedOfficialUrl(candidate.sourceUrl, input.provider_slug);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      await rejectResult(
        job,
        input,
        attempt,
        'CANDIDATE_SOURCE_URL_NOT_ALLOWED',
        `Candidate sourceUrl is not allowed: ${detail}`
      );
    }
  }
  if (Array.isArray(structured.models)) {
    for (const model of structured.models as Array<{ sourceUrl: string }>) {
      try {
        assertAllowedOfficialUrl(model.sourceUrl, input.provider_slug);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        await rejectResult(
          job,
          input,
          attempt,
          'MODEL_SOURCE_URL_NOT_ALLOWED',
          `Model sourceUrl is not allowed: ${detail}`
        );
      }
    }
  }
  if (Array.isArray(structured.changes)) {
    for (const change of structured.changes as Array<{ sourceUrl: string }>) {
      try {
        assertAllowedOfficialUrl(change.sourceUrl, input.provider_slug);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        await rejectResult(
          job,
          input,
          attempt,
          'CHANGE_SOURCE_URL_NOT_ALLOWED',
          `Change sourceUrl is not allowed: ${detail}`
        );
      }
    }
  }

  const successfulResult = input.validation_status !== 'invalid' && !input.error;
  const outcomeStatus = successfulResult ? 'completed' : 'failed';
  const outcomeErrorCode = successfulResult
    ? null
    : (input.error?.code ?? 'VALIDATION_FAILED').slice(0, 64);
  const outcomeErrorMessage = successfulResult
    ? null
    : (input.error?.message ?? 'Worker reported an invalid result.').slice(0, 2000);

  const resultMetadata: Record<string, unknown> = {
    contentHash: normalizedHash,
    httpStatus: input.http_status,
    parserName,
    parserVersion,
    parserVersionReported: input.parser_version,
    providerSlug: input.provider_slug,
    sourceUrl: input.source_url,
    collectedAt: collectedAt.toISOString(),
    validationStatus: input.validation_status,
    candidateCount: candidates.length,
    modelCount: Array.isArray(structured.models) ? structured.models.length : 0,
    changeCount: Array.isArray(structured.changes) ? structured.changes.length : 0,
    snapshotProvided: Boolean(input.snapshot),
    snapshotBytes: snapshotByteSize,
    snapshotContentType: input.snapshot?.contentType ?? null,
    outcome: outcomeStatus,
    persisted: 'job_state_and_log_only'
  };

  const finalized = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(collectionJobs)
      .where(eq(collectionJobs.id, job.id))
      .limit(1)
      .for('update');
    if (!locked) {
      throw new IntelligenceError(404, 'JOB_NOT_FOUND', `Job ${job.id} was not found.`);
    }
    if (locked.status === 'cancelled') {
      throw new IntelligenceError(409, 'JOB_CANCELLED', `Job ${locked.id} is cancelled.`);
    }
    if (['completed', 'failed', 'dead_letter'].includes(locked.status)) {
      const latest = await latestResultLog(locked.id);
      const previousHash =
        latest && typeof latest.metadata?.contentHash === 'string'
          ? latest.metadata.contentHash
          : null;
      if (previousHash && previousHash === normalizedHash) {
        return {
          duplicate: true,
          job: locked
        } as const;
      }
      throw new IntelligenceError(
        409,
        'JOB_ALREADY_FINALIZED',
        `Job ${locked.id} is already ${locked.status}.`
      );
    }

    const finishedAt = new Date();
    const [updated] = await tx
      .update(collectionJobs)
      .set({
        status: outcomeStatus,
        workerId: input.worker_id,
        attemptCount: sql`greatest(${collectionJobs.attemptCount}, ${attempt})`,
        finishedAt,
        errorCode: outcomeErrorCode,
        errorMessage: outcomeErrorMessage,
        updatedAt: finishedAt
      })
      .where(eq(collectionJobs.id, locked.id))
      .returning();
    await tx.insert(collectionJobLogs).values({
      jobId: locked.id,
      attempt: intervalMs(attempt),
      stage: 'result',
      level: successfulResult ? 'info' : 'error',
      message: successfulResult
        ? `Result accepted for job ${locked.id} (${job.jobType})`
        : `Result marked job ${locked.id} failed: ${outcomeErrorCode}`,
      metadata: resultMetadata as Record<string, unknown>,
      workerId: input.worker_id
    });
    return { duplicate: false, job: updated ?? locked } as const;
  });

  if (finalized.duplicate) {
    const latest = await latestResultLog(finalized.job.id);
    return {
      accepted: true,
      duplicate: true,
      job: workerJobView(finalized.job),
      validation: {
        status: latest?.metadata?.validationStatus ?? null,
        parserName: latest?.metadata?.parserName ?? null,
        parserVersion: latest?.metadata?.parserVersion ?? null
      }
    };
  }

  return {
    accepted: true,
    duplicate: false,
    job: workerJobView(finalized.job),
    validation: {
      status: input.validation_status,
      parserName,
      parserVersion,
      candidateCount: candidates.length
    }
  };
}

// --- Failure reporting ---

export async function recordJobFailure(input: WorkerFailureInput) {
  const job = await findJobForWorker(input.job_id);
  if (!job) {
    throw new IntelligenceError(404, 'JOB_NOT_FOUND', `Job ${String(input.job_id)} was not found.`);
  }
  if (!(await workerExists(input.worker_id))) {
    throw new IntelligenceError(
      404,
      'WORKER_NOT_REGISTERED',
      `Worker ${input.worker_id} is not registered.`
    );
  }
  if (job.status === 'cancelled') {
    throw new IntelligenceError(409, 'JOB_CANCELLED', `Job ${job.id} is cancelled.`);
  }

  const attempt = input.attempt ?? Math.max(1, job.attemptCount || 1);
  const retryable = input.retryable !== false;
  const errorCode = input.error_code.slice(0, 64);
  const errorMessage = input.error_message.slice(0, 2000);

  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(collectionJobs)
      .where(eq(collectionJobs.id, job.id))
      .limit(1)
      .for('update');
    if (!locked) {
      throw new IntelligenceError(404, 'JOB_NOT_FOUND', `Job ${job.id} was not found.`);
    }
    if (locked.status === 'cancelled') {
      throw new IntelligenceError(409, 'JOB_CANCELLED', `Job ${locked.id} is cancelled.`);
    }
    if (['completed', 'failed', 'dead_letter'].includes(locked.status)) {
      if (attempt <= locked.attemptCount && locked.errorCode === errorCode) {
        return {
          accepted: true,
          duplicate: true,
          terminal: true,
          willRetry: false,
          status: locked.status,
          job: workerJobView(locked)
        };
      }
      throw new IntelligenceError(
        409,
        'JOB_ALREADY_FINALIZED',
        `Job ${locked.id} is already ${locked.status}.`
      );
    }

    const willRetry = retryable && attempt < locked.maxAttempts;
    const terminalStatus = willRetry ? 'queued' : retryable ? 'dead_letter' : 'failed';
    const now = new Date();
    const [updated] = await tx
      .update(collectionJobs)
      .set({
        status: terminalStatus,
        workerId: input.worker_id,
        attemptCount: sql`greatest(${collectionJobs.attemptCount}, ${attempt})`,
        errorCode,
        errorMessage,
        finishedAt: willRetry ? null : now,
        updatedAt: now
      })
      .where(eq(collectionJobs.id, locked.id))
      .returning();

    const stage = willRetry ? 'attempt_failed' : retryable ? 'dead_letter' : 'failed';
    await tx.insert(collectionJobLogs).values({
      jobId: locked.id,
      attempt: intervalMs(attempt),
      stage,
      level: willRetry ? 'warn' : 'error',
      message: `${errorCode}: ${errorMessage}`.slice(0, 2000),
      metadata: {
        attempt,
        maxAttempts: locked.maxAttempts,
        retryable,
        willRetry,
        status: terminalStatus,
        jobReference: String(input.job_id)
      } as Record<string, unknown>,
      workerId: input.worker_id
    });

    return {
      accepted: true,
      duplicate: false,
      terminal: !willRetry,
      willRetry,
      status: terminalStatus,
      job: workerJobView(updated ?? locked)
    };
  });
}
