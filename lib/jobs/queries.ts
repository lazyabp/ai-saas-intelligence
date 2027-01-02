import 'server-only';
import { and, count, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { aiSuppliers } from '@/lib/db/intelligence-schema';
import { collectionJobLogs, collectionJobs } from '@/lib/db/worker-schema';
import { JOB_STATUSES } from './contracts';
import { getQueueHealth } from './queue';
import { countStaleRuns } from './recovery';
import { serializeJob } from './service';
import { getWorkerHealth } from './worker-registry';
import { getNotificationDeliveryStats } from '@/lib/billing/alerts';

function isoFromSql(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function roundRate(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 10000) / 10000;
}

async function getJobMetrics(now: Date) {
  const statusRows = await db
    .select({
      status: collectionJobs.status,
      value: count()
    })
    .from(collectionJobs)
    .groupBy(collectionJobs.status);

  const byStatus: Record<string, number> = {};
  for (const status of JOB_STATUSES) byStatus[status] = 0;
  let total = 0;
  for (const row of statusRows) {
    byStatus[row.status] = Number(row.value);
    total += Number(row.value);
  }

  const [aggregate] = await db
    .select({
      retries: sql<number>`coalesce(sum(greatest(${collectionJobs.attemptCount} - 1, 0)), 0)::int`,
      avgExecutionMs: sql<number | null>`avg(extract(epoch from (${collectionJobs.finishedAt} - ${collectionJobs.startedAt})) * 1000) filter (where ${collectionJobs.finishedAt} is not null and ${collectionJobs.startedAt} is not null)::float8`
    })
    .from(collectionJobs);

  const [stalledRow] = await db
    .select({ value: count() })
    .from(collectionJobs)
    .where(
      and(
        eq(collectionJobs.status, 'active'),
        isNotNull(collectionJobs.startedAt),
        sql`${collectionJobs.startedAt} + (${collectionJobs.timeoutMs} * interval '1 millisecond') < ${now.toISOString()}`
      )
    );

  return {
    total,
    byStatus,
    queued: byStatus.queued ?? 0,
    active: byStatus.active ?? 0,
    completed: byStatus.completed ?? 0,
    failed: byStatus.failed ?? 0,
    deadLetter: byStatus.dead_letter ?? 0,
    cancelled: byStatus.cancelled ?? 0,
    stalled: Number(stalledRow?.value ?? 0),
    retries: Number(aggregate?.retries ?? 0),
    avgExecutionMs:
      aggregate?.avgExecutionMs !== null && aggregate?.avgExecutionMs !== undefined
        ? Math.round(Number(aggregate.avgExecutionMs))
        : null
  };
}

async function getResultLogMetrics() {
  const [row] = await db
    .select({
      totalResultSubmissions: sql<number>`count(*) filter (where ${collectionJobLogs.stage} in ('result', 'result_rejected'))::int`,
      failedResults: sql<number>`count(*) filter (where (${collectionJobLogs.stage} = 'result_rejected') or (${collectionJobLogs.stage} = 'result' and ${collectionJobLogs.level} = 'error'))::int`,
      parserFailures: sql<number>`count(*) filter (where (${collectionJobLogs.stage} = 'result_rejected' and (coalesce(${collectionJobLogs.metadata}->>'code', '') like '%PARSER%' or coalesce(${collectionJobLogs.metadata}->>'code', '') = 'INVALID_STRUCTURED_DATA')) or (${collectionJobLogs.stage} = 'result' and ${collectionJobLogs.level} = 'error'))::int`
    })
    .from(collectionJobLogs);

  return {
    totalResultSubmissions: Number(row?.totalResultSubmissions ?? 0),
    failedResults: Number(row?.failedResults ?? 0),
    parserFailures: Number(row?.parserFailures ?? 0)
  };
}

export async function getMonitoringOverview() {
  const now = new Date();
  const [workerHealth, queue, jobMetrics, logMetrics, runMetrics, notificationMetrics] =
    await Promise.all([
      getWorkerHealth(now),
      getQueueHealth(),
      getJobMetrics(now),
      getResultLogMetrics(),
      countStaleRuns(now),
      getNotificationDeliveryStats()
    ]);

  const terminal = jobMetrics.completed + jobMetrics.failed + jobMetrics.deadLetter;
  const providerSuccessRate = terminal > 0 ? jobMetrics.completed / terminal : null;
  const validationFailureRate =
    logMetrics.totalResultSubmissions > 0
      ? logMetrics.failedResults / logMetrics.totalResultSubmissions
      : null;
  const parserFailureRate =
    logMetrics.totalResultSubmissions > 0
      ? logMetrics.parserFailures / logMetrics.totalResultSubmissions
      : null;

  return {
    generatedAt: now.toISOString(),
    workers: workerHealth.summary,
    queue,
    jobs: jobMetrics,
    runs: runMetrics,
    notifications: notificationMetrics,
    rates: {
      providerSuccessRate: roundRate(providerSuccessRate),
      parserFailureRate: roundRate(parserFailureRate),
      validationFailureRate: roundRate(validationFailureRate),
      notificationDeliveryRate: notificationMetrics.deliverySuccessRate
    }
  };
}

export async function getProviderMonitoring() {
  const rows = await db
    .select({
      supplierId: aiSuppliers.id,
      supplierSlug: aiSuppliers.slug,
      supplierName: aiSuppliers.name,
      totalJobs: sql<number>`count(${collectionJobs.id})::int`,
      queued: sql<number>`count(*) filter (where ${collectionJobs.status} = 'queued')::int`,
      active: sql<number>`count(*) filter (where ${collectionJobs.status} = 'active')::int`,
      completed: sql<number>`count(*) filter (where ${collectionJobs.status} = 'completed')::int`,
      failed: sql<number>`count(*) filter (where ${collectionJobs.status} = 'failed')::int`,
      deadLetter: sql<number>`count(*) filter (where ${collectionJobs.status} = 'dead_letter')::int`,
      cancelled: sql<number>`count(*) filter (where ${collectionJobs.status} = 'cancelled')::int`,
      avgExecutionMs: sql<number | null>`avg(extract(epoch from (${collectionJobs.finishedAt} - ${collectionJobs.startedAt})) * 1000) filter (where ${collectionJobs.finishedAt} is not null and ${collectionJobs.startedAt} is not null)::float8`,
      lastJobAt: sql<unknown>`max(${collectionJobs.createdAt})`,
      lastErrorCode: sql<string | null>`(array_agg(${collectionJobs.errorCode} order by ${collectionJobs.updatedAt} desc) filter (where ${collectionJobs.errorCode} is not null))[1]`
    })
    .from(aiSuppliers)
    .leftJoin(collectionJobs, eq(collectionJobs.supplierId, aiSuppliers.id))
    .groupBy(aiSuppliers.id, aiSuppliers.slug, aiSuppliers.name)
    .orderBy(aiSuppliers.slug);

  return {
    providers: rows.map((row) => {
      const completed = Number(row.completed);
      const failed = Number(row.failed);
      const deadLetter = Number(row.deadLetter);
      const terminal = completed + failed + deadLetter;
      return {
        supplierId: row.supplierId,
        supplierSlug: row.supplierSlug,
        supplierName: row.supplierName,
        totalJobs: Number(row.totalJobs),
        queued: Number(row.queued),
        active: Number(row.active),
        completed,
        failed,
        deadLetter,
        cancelled: Number(row.cancelled),
        successRate: terminal > 0 ? roundRate(completed / terminal) : null,
        avgExecutionMs:
          row.avgExecutionMs !== null && row.avgExecutionMs !== undefined
            ? Math.round(Number(row.avgExecutionMs))
            : null,
        lastJobAt: isoFromSql(row.lastJobAt),
        lastErrorCode: row.lastErrorCode ?? null
      };
    })
  };
}

export async function getWorkerMonitoring() {
  const [health, activeRows] = await Promise.all([
    getWorkerHealth(),
    db
      .select({ workerId: collectionJobs.workerId, activeJobs: count() })
      .from(collectionJobs)
      .where(and(eq(collectionJobs.status, 'active'), isNotNull(collectionJobs.workerId)))
      .groupBy(collectionJobs.workerId)
  ]);
  const activeByWorker = new Map<string, number>();
  for (const row of activeRows) {
    if (row.workerId) activeByWorker.set(row.workerId, Number(row.activeJobs));
  }
  return {
    workers: health.workers.map((worker) => ({
      ...worker,
      activeJobs: activeByWorker.get(worker.workerId) ?? 0
    })),
    summary: health.summary
  };
}

export async function listFailedJobs(options: {
  supplierSlug?: string;
  limit?: number;
  offset?: number;
} = {}) {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);
  const conditions = [
    inArray(collectionJobs.status, ['failed', 'dead_letter'])
  ];
  if (options.supplierSlug) conditions.push(eq(aiSuppliers.slug, options.supplierSlug));
  const where = and(...conditions);

  const [rows, totalRows] = await Promise.all([
    db
      .select({ job: collectionJobs, supplierSlug: aiSuppliers.slug })
      .from(collectionJobs)
      .leftJoin(aiSuppliers, eq(aiSuppliers.id, collectionJobs.supplierId))
      .where(where)
      .orderBy(desc(collectionJobs.updatedAt), desc(collectionJobs.id))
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
