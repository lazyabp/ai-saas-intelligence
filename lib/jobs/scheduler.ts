import 'server-only';
import crypto from 'node:crypto';
import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { assertAllowedOfficialUrl } from '@/lib/collection/fetcher';
import { db } from '@/lib/db/drizzle';
import { aiPriceSources, aiSuppliers } from '@/lib/db/intelligence-schema';
import { collectionJobLogs, collectionJobs } from '@/lib/db/worker-schema';
import {
  COLLECTION_SUPPLIER_SLUGS,
  DEFAULT_JOB_PRIORITY,
  DEFAULT_JOB_TIMEOUT_MS,
  DEFAULT_MAX_ATTEMPTS,
  buildIdempotencyKey,
  parseJobPayload
} from './contracts';
import { enqueueJob, removeQueueJob } from './queue';

// Shared-schedule monitoring. Each eligible active official pricing source has
// exactly one queued/delayed `scheduled_collection` job in BullMQ. Job ids and
// idempotency keys are deterministic for a given source + interval + anchor, so
// repeated syncs dedupe instead of scheduling duplicates, and source mutations
// resync (cancel + recreate) the schedule when configuration changes.

const COLLECTION_SLUG_SET = new Set<string>(COLLECTION_SUPPLIER_SLUGS);

export type ScheduleSyncAction =
  | 'created'
  | 'updated'
  | 'cancelled'
  | 'unchanged'
  | 'skipped'
  | 'failed';

export type SourceScheduleSyncResult = {
  sourceId: number;
  supplierSlug: string | null;
  action: ScheduleSyncAction;
  jobId: number | null;
  scheduledAt: string | null;
  reason: string;
  detail?: string;
};

export type SchedulerSyncSummary = {
  generatedAt: string;
  schedulerEnabled: boolean;
  synced: number;
  created: number;
  updated: number;
  cancelled: number;
  unchanged: number;
  skipped: number;
  errors: number;
  results: SourceScheduleSyncResult[];
};

export function collectionSchedulerEnabled(): boolean {
  const raw = (process.env.COLLECTION_SCHEDULER_ENABLED ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

type SourceRow = typeof aiPriceSources.$inferSelect;

function eligibility(
  source: SourceRow,
  supplierSlug: string | null
): { eligible: boolean; reason?: string } {
  if (!supplierSlug || !COLLECTION_SLUG_SET.has(supplierSlug)) {
    return { eligible: false, reason: 'SUPPLIER_NOT_COLLECTION_PROVIDER' };
  }
  if (!source.isActive) return { eligible: false, reason: 'SOURCE_INACTIVE' };
  if (source.sourceType !== 'pricing_page') {
    return { eligible: false, reason: 'SOURCE_NOT_PRICING_PAGE' };
  }
  if (!Number.isInteger(source.fetchIntervalSeconds) || source.fetchIntervalSeconds <= 0) {
    return { eligible: false, reason: 'INVALID_FETCH_INTERVAL' };
  }
  return { eligible: true };
}

function assertOfficialSourceUrl(url: string, supplierSlug: string): string | null {
  try {
    assertAllowedOfficialUrl(url, supplierSlug as (typeof COLLECTION_SUPPLIER_SLUGS)[number]);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

type QueuedRef = { id: number; bullJobId: string | null };

async function cancelQueuedJobs(
  refs: QueuedRef[],
  reason: string,
  detail: string,
  stage = 'schedule_cancelled'
): Promise<number> {
  if (refs.length === 0) return 0;
  const now = new Date();
  await db
    .update(collectionJobs)
    .set({
      status: 'cancelled',
      finishedAt: now,
      errorCode: reason,
      errorMessage: detail.slice(0, 2000),
      updatedAt: now
    })
    .where(
      and(
        inArray(
          collectionJobs.id,
          refs.map((ref) => ref.id)
        ),
        eq(collectionJobs.status, 'queued')
      )
    );
  for (const ref of refs) {
    if (ref.bullJobId) {
      try {
        await removeQueueJob(ref.bullJobId);
      } catch {
        // Queue outage: DB row is already cancelled so worker start will be
        // rejected; stale Redis entries expire with queue retention.
      }
    }
  }
  for (const ref of refs) {
    await db.insert(collectionJobLogs).values({
      jobId: ref.id,
      attempt: 1,
      stage,
      level: 'warn',
      message: detail.slice(0, 500),
      metadata: { reason, scheduler: true } as Record<string, unknown>
    });
  }
  return refs.length;
}

export async function captureSourceScheduleJobs(sourceId: number): Promise<QueuedRef[]> {
  const rows = await db
    .select({ id: collectionJobs.id, bullJobId: collectionJobs.bullJobId })
    .from(collectionJobs)
    .where(
      and(
        eq(collectionJobs.sourceId, sourceId),
        eq(collectionJobs.jobType, 'scheduled_collection'),
        eq(collectionJobs.status, 'queued')
      )
    );
  return rows;
}

export async function cancelCapturedScheduleJobs(
  refs: QueuedRef[],
  reason: string
): Promise<number> {
  return cancelQueuedJobs(refs, reason, `Scheduled collection cancelled: ${reason}`);
}

async function enqueueScheduledJob(params: {
  jobId: number;
  payload: Record<string, unknown>;
  scheduledAt: Date;
  idempotencyKey: string;
  priority: number;
  maxAttempts: number;
  supplierSlug: string;
}): Promise<{ bullJobId: string }> {
  const delayMs = Math.max(0, params.scheduledAt.getTime() - Date.now());
  const enqueued = await enqueueJob({
    jobType: 'scheduled_collection',
    payload: params.payload,
    priority: params.priority,
    delayMs,
    attempts: params.maxAttempts,
    idempotencyKey: params.idempotencyKey
  });
  await db
    .update(collectionJobs)
    .set({ bullJobId: enqueued.jobId, updatedAt: new Date() })
    .where(eq(collectionJobs.id, params.jobId));
  await db.insert(collectionJobLogs).values({
    jobId: params.jobId,
    attempt: 1,
    stage: 'enqueued',
    level: 'info',
    message: `Scheduled collection job enqueued for ${params.supplierSlug}`,
    metadata: {
      bullJobId: enqueued.jobId,
      jobType: 'scheduled_collection',
      priority: params.priority,
      delayMs,
      scheduledAt: params.scheduledAt.toISOString(),
      idempotencyKey: params.idempotencyKey,
      scheduler: true
    } as Record<string, unknown>
  });
  return { bullJobId: enqueued.jobId };
}

export async function syncSourceSchedule(
  sourceId: number,
  reason = 'manual_sync'
): Promise<SourceScheduleSyncResult> {
  const cancelledBeforeCreate: QueuedRef[] = [];
  const txOutcome = await db.transaction(async (tx) => {
    const [source] = await tx
      .select()
      .from(aiPriceSources)
      .where(eq(aiPriceSources.id, sourceId))
      .limit(1)
      .for('update');
    if (!source) {
      return {
        result: {
          sourceId,
          supplierSlug: null,
          action: 'skipped' as ScheduleSyncAction,
          jobId: null,
          scheduledAt: null,
          reason,
          detail: 'SOURCE_NOT_FOUND'
        },
        create: null as null | {
          jobId: number;
          payload: Record<string, unknown>;
          scheduledAt: Date;
          idempotencyKey: string;
          priority: number;
          maxAttempts: number;
        }
      };
    }
    const [supplier] = await tx
      .select({ slug: aiSuppliers.slug })
      .from(aiSuppliers)
      .where(eq(aiSuppliers.id, source.supplierId))
      .limit(1);
    const supplierSlug = supplier?.slug ?? null;
    const check = eligibility(source, supplierSlug);
    const urlError =
      check.eligible && supplierSlug
        ? assertOfficialSourceUrl(source.url, supplierSlug)
        : null;
    const effective = urlError ? { eligible: false, reason: 'SOURCE_URL_NOT_ALLOWED' } : check;

    const queuedRows = await tx
      .select({
        id: collectionJobs.id,
        bullJobId: collectionJobs.bullJobId,
        idempotencyKey: collectionJobs.idempotencyKey,
        scheduledAt: collectionJobs.scheduledAt
      })
      .from(collectionJobs)
      .where(
        and(
          eq(collectionJobs.sourceId, source.id),
          eq(collectionJobs.jobType, 'scheduled_collection'),
          eq(collectionJobs.status, 'queued')
        )
      )
      .orderBy(desc(collectionJobs.id));

    if (!effective.eligible) {
      const refs = queuedRows.map((row) => ({ id: row.id, bullJobId: row.bullJobId }));
      cancelledBeforeCreate.push(...refs);
      return {
        result: {
          sourceId,
          supplierSlug,
          action: refs.length > 0 ? ('cancelled' as ScheduleSyncAction) : ('skipped' as ScheduleSyncAction),
          jobId: null,
          scheduledAt: null,
          reason,
          detail: effective.reason
        },
        create: null
      };
    }

    // An active scheduled job is already executing; leave it alone and let its
    // completion hook schedule the next cycle.
    const [active] = await tx
      .select({ id: collectionJobs.id, scheduledAt: collectionJobs.scheduledAt })
      .from(collectionJobs)
      .where(
        and(
          eq(collectionJobs.sourceId, source.id),
          eq(collectionJobs.jobType, 'scheduled_collection'),
          eq(collectionJobs.status, 'active')
        )
      )
      .limit(1);
    if (active) {
      return {
        result: {
          sourceId,
          supplierSlug,
          action: 'unchanged' as ScheduleSyncAction,
          jobId: active.id,
          scheduledAt: active.scheduledAt.toISOString(),
          reason,
          detail: 'ACTIVE_JOB_RUNNING'
        },
        create: null
      };
    }

    const [latestFinished] = await tx
      .select({ finishedAt: collectionJobs.finishedAt })
      .from(collectionJobs)
      .where(
        and(
          eq(collectionJobs.sourceId, source.id),
          eq(collectionJobs.jobType, 'scheduled_collection'),
          isNotNull(collectionJobs.finishedAt),
          inArray(collectionJobs.status, ['completed', 'failed', 'dead_letter'])
        )
      )
      .orderBy(desc(collectionJobs.finishedAt), desc(collectionJobs.id))
      .limit(1);

    const baseMs = Math.max(
      source.lastFetchedAt?.getTime() ?? 0,
      latestFinished?.finishedAt?.getTime() ?? 0,
      source.createdAt.getTime()
    );
    const baseSec = Math.floor(baseMs / 1000);
    const now = new Date();
    const anchorMs = (baseSec + source.fetchIntervalSeconds) * 1000;
    const desiredAt = new Date(Math.max(now.getTime(), anchorMs));
    // The key prefix is deterministic per (source, provider, interval, anchor)
    // so repeated syncs dedupe. The random suffix keeps historical cancelled
    // rows from colliding when configuration reverts to earlier values.
    const keyPrefix = buildIdempotencyKey(
      'schedule',
      source.id,
      supplierSlug ?? 'unknown',
      `i${source.fetchIntervalSeconds}`,
      `a${baseSec}`
    );
    const idempotencyKey = `${keyPrefix}:${crypto.randomUUID().slice(0, 8)}`;

    if (queuedRows.length > 0) {
      const primary = queuedRows[0];
      const same = primary.idempotencyKey.startsWith(`${keyPrefix}:`);
      if (same && queuedRows.length === 1) {
        return {
          result: {
            sourceId,
            supplierSlug,
            action: 'unchanged' as ScheduleSyncAction,
            jobId: primary.id,
            scheduledAt: primary.scheduledAt.toISOString(),
            reason,
            detail: 'SCHEDULE_CURRENT'
          },
          create: null
        };
      }
      const staleRefs = queuedRows.map((row) => ({ id: row.id, bullJobId: row.bullJobId }));
      cancelledBeforeCreate.push(...staleRefs);
    }

    const payload = parseJobPayload('scheduled_collection', {
      supplierSlug,
      sourceId: source.id,
      scheduledAt: desiredAt.toISOString()
    }) as unknown as Record<string, unknown>;

    const [inserted] = await tx
      .insert(collectionJobs)
      .values({
        jobType: 'scheduled_collection',
        supplierId: source.supplierId,
        sourceId: source.id,
        priority: DEFAULT_JOB_PRIORITY,
        payload,
        status: 'queued',
        scheduledAt: desiredAt,
        attemptCount: 0,
        maxAttempts: DEFAULT_MAX_ATTEMPTS,
        timeoutMs: DEFAULT_JOB_TIMEOUT_MS,
        idempotencyKey,
        createdByUserId: null
      })
      .returning();

    return {
      result: {
        sourceId,
        supplierSlug,
        action: (queuedRows.length > 0 ? 'updated' : 'created') as ScheduleSyncAction,
        jobId: inserted.id,
        scheduledAt: desiredAt.toISOString(),
        reason,
        detail: queuedRows.length > 0 ? 'SCHEDULE_RESYNCED' : 'SCHEDULE_CREATED'
      },
      create: {
        jobId: inserted.id,
        payload,
        scheduledAt: desiredAt,
        idempotencyKey,
        priority: DEFAULT_JOB_PRIORITY,
        maxAttempts: DEFAULT_MAX_ATTEMPTS
      }
    };
  });

  if (cancelledBeforeCreate.length > 0) {
    await cancelQueuedJobs(
      cancelledBeforeCreate,
      'SCHEDULE_RESYNCED',
      `Scheduled collection cancelled during resync: ${reason}`,
      'schedule_resynced'
    );
  }

  if (!txOutcome.create) {
    return txOutcome.result;
  }

  try {
    await enqueueScheduledJob({
      jobId: txOutcome.create.jobId,
      payload: txOutcome.create.payload,
      scheduledAt: txOutcome.create.scheduledAt,
      idempotencyKey: txOutcome.create.idempotencyKey,
      priority: txOutcome.create.priority,
      maxAttempts: txOutcome.create.maxAttempts,
      supplierSlug: txOutcome.result.supplierSlug ?? 'unknown'
    });
    return txOutcome.result;
  } catch (err) {
    const code = (err as { code?: string })?.code ?? 'QUEUE_UNAVAILABLE';
    const message = err instanceof Error ? err.message : String(err);
    const failedAt = new Date();
    await db
      .update(collectionJobs)
      .set({
        status: 'failed',
        errorCode: code,
        errorMessage: message.slice(0, 2000),
        finishedAt: failedAt,
        updatedAt: failedAt
      })
      .where(eq(collectionJobs.id, txOutcome.create.jobId));
    await db.insert(collectionJobLogs).values({
      jobId: txOutcome.create.jobId,
      attempt: 1,
      stage: 'enqueue_failed',
      level: 'error',
      message: message.slice(0, 2000),
      metadata: { code, jobType: 'scheduled_collection', scheduler: true } as Record<string, unknown>
    });
    return {
      sourceId,
      supplierSlug: txOutcome.result.supplierSlug,
      action: 'failed',
      jobId: txOutcome.create.jobId,
      scheduledAt: txOutcome.create.scheduledAt.toISOString(),
      reason,
      detail: `${code}: ${message}`.slice(0, 500)
    };
  }
}

export async function syncAllSchedules(
  options: { reason?: string; sourceId?: number } = {}
): Promise<SchedulerSyncSummary> {
  const reason = options.reason ?? 'sync_all';
  const current = new Date();
  const generatedAt = current.toISOString();

  let sourceIds: number[];
  if (options.sourceId) {
    sourceIds = [options.sourceId];
  } else {
    const rows = await db
      .select({ id: aiPriceSources.id })
      .from(aiPriceSources)
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceSources.supplierId))
      .where(
        and(
          eq(aiPriceSources.sourceType, 'pricing_page'),
          inArray(aiSuppliers.slug, [...COLLECTION_SUPPLIER_SLUGS])
        )
      )
      .orderBy(aiPriceSources.id);
    sourceIds = rows.map((row) => row.id);
  }

  const results: SourceScheduleSyncResult[] = [];
  for (const sourceId of sourceIds) {
    try {
      results.push(await syncSourceSchedule(sourceId, reason));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({
        sourceId,
        supplierSlug: null,
        action: 'failed',
        jobId: null,
        scheduledAt: null,
        reason,
        detail: message.slice(0, 500)
      });
    }
  }

  // Orphaned queued schedules whose source was deleted (FK sets source_id null).
  if (!options.sourceId) {
    const orphanRows = await db
      .select({ id: collectionJobs.id, bullJobId: collectionJobs.bullJobId })
      .from(collectionJobs)
      .where(
        and(
          eq(collectionJobs.jobType, 'scheduled_collection'),
          eq(collectionJobs.status, 'queued'),
          isNull(collectionJobs.sourceId)
        )
      );
    if (orphanRows.length > 0) {
      await cancelQueuedJobs(
        orphanRows,
        'SOURCE_DELETED',
        'Scheduled collection cancelled because the official source no longer exists',
        'schedule_cancelled'
      );
    }
  }

  const count = (action: ScheduleSyncAction) =>
    results.filter((result) => result.action === action).length;
  const summary: SchedulerSyncSummary = {
    generatedAt,
    schedulerEnabled: collectionSchedulerEnabled(),
    synced: results.length,
    created: count('created'),
    updated: count('updated'),
    cancelled: count('cancelled'),
    unchanged: count('unchanged'),
    skipped: count('skipped'),
    errors: count('failed'),
    results
  };
  return summary;
}

export type ScheduleOverviewItem = {
  sourceId: number;
  supplierSlug: string | null;
  url: string;
  isActive: boolean;
  sourceType: string;
  fetchIntervalSeconds: number;
  lastFetchedAt: string | null;
  eligible: boolean;
  eligibilityReason: string | null;
  nextJobId: number | null;
  nextJobStatus: string | null;
  nextScheduledAt: string | null;
};

export async function getScheduleOverview() {
  const rows = await db
    .select({
      source: aiPriceSources,
      supplierSlug: aiSuppliers.slug
    })
    .from(aiPriceSources)
    .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceSources.supplierId))
    .where(inArray(aiSuppliers.slug, [...COLLECTION_SUPPLIER_SLUGS]))
    .orderBy(aiPriceSources.id);

  const pendingJobs = await db
    .select({
      id: collectionJobs.id,
      sourceId: collectionJobs.sourceId,
      status: collectionJobs.status,
      scheduledAt: collectionJobs.scheduledAt
    })
    .from(collectionJobs)
    .where(
      and(
        eq(collectionJobs.jobType, 'scheduled_collection'),
        inArray(collectionJobs.status, ['queued', 'active'])
      )
    );

  const jobsBySource = new Map<number, (typeof pendingJobs)[number]>();
  for (const job of pendingJobs) {
    if (job.sourceId !== null) jobsBySource.set(job.sourceId, job);
  }

  const items: ScheduleOverviewItem[] = rows.map(({ source, supplierSlug }) => {
    const check = eligibility(source, supplierSlug);
    const urlError = check.eligible ? assertOfficialSourceUrl(source.url, supplierSlug) : null;
    const effective = urlError ? { eligible: false, reason: 'SOURCE_URL_NOT_ALLOWED' } : check;
    const job = jobsBySource.get(source.id);
    return {
      sourceId: source.id,
      supplierSlug,
      url: source.url,
      isActive: source.isActive,
      sourceType: source.sourceType,
      fetchIntervalSeconds: source.fetchIntervalSeconds,
      lastFetchedAt: source.lastFetchedAt ? source.lastFetchedAt.toISOString() : null,
      eligible: effective.eligible,
      eligibilityReason: effective.eligible ? null : effective.reason ?? null,
      nextJobId: job?.id ?? null,
      nextJobStatus: job?.status ?? null,
      nextScheduledAt: job?.scheduledAt ? job.scheduledAt.toISOString() : null
    };
  });

  const nextScheduledAt =
    items
      .map((item) => item.nextScheduledAt)
      .filter((value): value is string => typeof value === 'string')
      .sort()[0] ?? null;

  return {
    generatedAt: new Date().toISOString(),
    schedulerEnabled: collectionSchedulerEnabled(),
    summary: {
      totalSources: items.length,
      eligibleSources: items.filter((item) => item.eligible).length,
      scheduledQueued: items.filter((item) => item.nextJobStatus === 'queued').length,
      scheduledActive: items.filter((item) => item.nextJobStatus === 'active').length,
      nextScheduledAt
    },
    sources: items
  };
}

// Fire-and-forget source mutation hooks. Never throws; a queue outage must not
// block admin source CRUD operations.
export async function resyncSourceScheduleSafe(sourceId: number, reason: string): Promise<void> {
  if (!collectionSchedulerEnabled()) return;
  try {
    const result = await syncSourceSchedule(sourceId, reason);
    if (result.action === 'failed') {
      console.error(
        `[jobs/scheduler] resync failed for source ${sourceId} (${reason}): ${result.detail ?? 'unknown'}`
      );
    }
  } catch (err) {
    console.error(
      `[jobs/scheduler] resync error for source ${sourceId} (${reason}):`,
      err instanceof Error ? err.stack ?? err.message : String(err)
    );
  }
}

export async function cancelSourceSchedulesSafe(sourceId: number, reason: string): Promise<void> {
  if (!collectionSchedulerEnabled()) return;
  try {
    await syncSourceSchedule(sourceId, reason).catch(() => undefined);
    const refs = await captureSourceScheduleJobs(sourceId);
    if (refs.length > 0) {
      await cancelCapturedScheduleJobs(refs, reason);
    }
  } catch (err) {
    console.error(
      `[jobs/scheduler] cancel error for source ${sourceId} (${reason}):`,
      err instanceof Error ? err.stack ?? err.message : String(err)
    );
  }
}

// Captures queued schedule jobs before a source is deleted, then cancels them
// after the delete succeeds (the FK sets source_id to null on deletion).
export async function cancelDeletedSourceSchedules(
  refs: QueuedRef[],
  reason = 'SOURCE_DELETED'
): Promise<number> {
  try {
    return await cancelCapturedScheduleJobs(refs, reason);
  } catch (err) {
    console.error(
      `[jobs/scheduler] delete cleanup error (${reason}):`,
      err instanceof Error ? err.stack ?? err.message : String(err)
    );
    return 0;
  }
}

