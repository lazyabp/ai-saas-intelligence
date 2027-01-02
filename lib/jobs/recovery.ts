import 'server-only';
import { and, eq, isNotNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { CollectionDbClient } from '@/lib/collection/persistence';
import { db } from '@/lib/db/drizzle';
import { aiCollectionRuns } from '@/lib/db/intelligence-schema';
import { collectionJobLogs, collectionJobs } from '@/lib/db/worker-schema';

// Recovery sweep for crashed workers / stuck collection runs. Keeps the
// ai_collection_runs active partial unique index from deadlocking a source and
// moves hung jobs to a terminal state so administrators can retry them.

const DEFAULT_STALE_RUN_MS = 5 * 60_000;

export function staleRunThresholdMs(): number {
  const raw = Number(process.env.COLLECTION_STALE_RUN_MS);
  if (Number.isFinite(raw) && raw >= 1000) return Math.floor(raw);
  return DEFAULT_STALE_RUN_MS;
}

export const recoveryScopeInputSchema = z
  .object({
    scope: z.enum(['stalled', 'stale_runs', 'all']).default('all')
  })
  .strict();

export async function recoverStaleRuns(options: {
  olderThanMs?: number;
  now?: Date;
} = {}): Promise<{ staleRunIds: number[] }> {
  const now = options.now ?? new Date();
  const threshold = options.olderThanMs ?? staleRunThresholdMs();
  const cutoff = new Date(now.getTime() - threshold);
  const rows = await db
    .update(aiCollectionRuns)
    .set({
      status: 'failed',
      errorMessage:
        'STALE_RUN_RECOVERED: running collection exceeded stale threshold and was closed by recovery',
      finishedAt: now
    })
    .where(
      and(
        eq(aiCollectionRuns.status, 'running'),
        lt(aiCollectionRuns.startedAt, cutoff)
      )
    )
    .returning({ id: aiCollectionRuns.id });
  return { staleRunIds: rows.map((row) => row.id) };
}

export async function recoverStalledJobs(options: { now?: Date } = {}): Promise<{
  recoveredJobIds: number[];
  staleRunIds: number[];
}> {
  const now = options.now ?? new Date();
  const candidates = await db
    .select({ id: collectionJobs.id })
    .from(collectionJobs)
    .where(
      and(
        eq(collectionJobs.status, 'active'),
        isNotNull(collectionJobs.startedAt),
        sql`${collectionJobs.startedAt} + (${collectionJobs.timeoutMs} * interval '1 millisecond') < ${now.toISOString()}`
      )
    );

  const recoveredJobIds: number[] = [];
  const staleRunIds: number[] = [];

  for (const candidate of candidates) {
    const outcome = await db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(collectionJobs)
        .where(eq(collectionJobs.id, candidate.id))
        .limit(1)
        .for('update');
      if (!locked || locked.status !== 'active') return null;
      if (
        !locked.startedAt ||
        locked.startedAt.getTime() + locked.timeoutMs >= now.getTime()
      ) {
        return null;
      }
      const [updated] = await tx
        .update(collectionJobs)
        .set({
          status: 'dead_letter',
          errorCode: 'JOB_STALLED',
          errorMessage:
            'STALLED_JOB_RECOVERED: job exceeded its timeout while active and was moved to dead_letter by recovery',
          finishedAt: now,
          updatedAt: now
        })
        .where(eq(collectionJobs.id, locked.id))
        .returning();

      let closedRunId: number | null = null;
      if (locked.collectionRunId) {
        const [closed] = await tx
          .update(aiCollectionRuns)
          .set({
            status: 'failed',
            errorMessage: `STALE_RUN_RECOVERED: linked job ${locked.id} stalled past timeout (${locked.timeoutMs}ms)`,
            finishedAt: now
          })
          .where(
            and(
              eq(aiCollectionRuns.id, locked.collectionRunId),
              eq(aiCollectionRuns.status, 'running')
            )
          )
          .returning({ id: aiCollectionRuns.id });
        closedRunId = closed?.id ?? null;
      }

      await tx.insert(collectionJobLogs).values({
        jobId: locked.id,
        attempt: Math.max(1, locked.attemptCount || 1),
        stage: 'stalled_recovery',
        level: 'warn',
        message: `Job ${locked.id} recovered as stalled past timeout ${locked.timeoutMs}ms`,
        metadata: {
          jobType: locked.jobType,
          previousStatus: 'active',
          newStatus: 'dead_letter',
          workerId: locked.workerId,
          collectionRunId: locked.collectionRunId,
          closedRunId
        } as Record<string, unknown>,
        workerId: locked.workerId
      });
      return { jobId: updated?.id ?? locked.id, closedRunId };
    });
    if (outcome) {
      recoveredJobIds.push(outcome.jobId);
      if (outcome.closedRunId) staleRunIds.push(outcome.closedRunId);
    }
  }

  return { recoveredJobIds, staleRunIds };
}

export async function runJobRecovery(raw: unknown = {}): Promise<{
  scope: 'stalled' | 'stale_runs' | 'all';
  recoveredJobIds: number[];
  staleRunIds: number[];
  generatedAt: string;
}> {
  const parsed = recoveryScopeInputSchema.parse(raw ?? {});
  const scope = parsed.scope;
  const recoveredJobIds = new Set<number>();
  const staleRunIds = new Set<number>();

  if (scope === 'stalled' || scope === 'all') {
    const stalled = await recoverStalledJobs();
    for (const id of stalled.recoveredJobIds) recoveredJobIds.add(id);
    for (const id of stalled.staleRunIds) staleRunIds.add(id);
  }
  if (scope === 'stale_runs' || scope === 'all') {
    const stale = await recoverStaleRuns();
    for (const id of stale.staleRunIds) staleRunIds.add(id);
  }

  if (recoveredJobIds.size > 0 || staleRunIds.size > 0) {
    console.warn(
      `[jobs/recovery] scope=${scope} recoveredJobs=${recoveredJobIds.size} staleRuns=${staleRunIds.size}`
    );
  }

  return {
    scope,
    recoveredJobIds: [...recoveredJobIds].sort((a, b) => a - b),
    staleRunIds: [...staleRunIds].sort((a, b) => a - b),
    generatedAt: new Date().toISOString()
  };
}

export async function closeRunningRunForJob(
  client: CollectionDbClient,
  params: { jobId: number; runId: number | null; errorCode: string; errorMessage: string; now: Date }
): Promise<number | null> {
  if (!params.runId) return null;
  const message = `${params.errorCode}: ${params.errorMessage}`.slice(0, 2000);
  const rows = await client
    .update(aiCollectionRuns)
    .set({ status: 'failed', errorMessage: message, finishedAt: params.now })
    .where(
      and(
        eq(aiCollectionRuns.id, params.runId),
        eq(aiCollectionRuns.status, 'running')
      )
    )
    .returning({ id: aiCollectionRuns.id });
  return rows[0]?.id ?? null;
}

export async function countStaleRuns(now: Date = new Date()): Promise<{
  runningRuns: number;
  staleRuns: number;
}> {
  const cutoff = new Date(now.getTime() - staleRunThresholdMs());
  const [row] = await db
    .select({
      runningRuns: sql<number>`count(*) filter (where ${aiCollectionRuns.status} = 'running')::int`,
      staleRuns: sql<number>`count(*) filter (where ${aiCollectionRuns.status} = 'running' and ${aiCollectionRuns.startedAt} < ${cutoff.toISOString()})::int`
    })
    .from(aiCollectionRuns);
  return {
    runningRuns: Number(row?.runningRuns ?? 0),
    staleRuns: Number(row?.staleRuns ?? 0)
  };
}
