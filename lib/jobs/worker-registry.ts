import 'server-only';
import { desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { workerHeartbeats, workerInstances } from '@/lib/db/worker-schema';
import { IntelligenceError } from '@/lib/intelligence/service';
import type {
  WorkerHeartbeatInput,
  WorkerRegisterInput,
  WorkerStatus
} from './contracts';

const DEFAULT_OFFLINE_THRESHOLD_MS = 30_000;

export function offlineThresholdMs(): number {
  const raw = Number(process.env.WORKER_OFFLINE_THRESHOLD_MS);
  if (Number.isFinite(raw) && raw >= 1000) return Math.floor(raw);
  return DEFAULT_OFFLINE_THRESHOLD_MS;
}

export async function registerWorker(input: WorkerRegisterInput) {
  const now = new Date();
  const [row] = await db
    .insert(workerInstances)
    .values({
      workerId: input.workerId,
      hostname: input.hostname ?? null,
      pid: input.pid ?? null,
      version: input.version ?? null,
      capabilities: input.capabilities ?? {},
      concurrency: input.concurrency,
      status: 'active',
      lastHeartbeatAt: now,
      metadata: input.metadata ?? {}
    })
    .onConflictDoUpdate({
      target: workerInstances.workerId,
      set: {
        hostname: input.hostname ?? null,
        pid: input.pid ?? null,
        version: input.version ?? null,
        capabilities: input.capabilities ?? {},
        concurrency: input.concurrency,
        status: 'active',
        lastHeartbeatAt: now,
        stoppedAt: null,
        metadata: input.metadata ?? {}
      }
    })
    .returning();
  return row;
}

export async function recordHeartbeat(input: WorkerHeartbeatInput) {
  const now = new Date();
  const [row] = await db
    .update(workerInstances)
    .set({
      status: input.status,
      lastHeartbeatAt: now,
      stoppedAt: input.status === 'offline' ? now : null,
      metadata: input.metadata ?? undefined
    })
    .where(eq(workerInstances.workerId, input.workerId))
    .returning();
  if (!row) {
    throw new IntelligenceError(
      404,
      'WORKER_NOT_REGISTERED',
      `Worker ${input.workerId} is not registered.`
    );
  }
  await db.insert(workerHeartbeats).values({
    workerId: input.workerId,
    status: input.status,
    activeJobs: input.activeJobs,
    heartbeatAt: now,
    metadata: input.metadata ?? {}
  });
  return row;
}

export function effectiveWorkerStatus(
  status: WorkerStatus,
  lastHeartbeatAt: Date | null,
  now: Date,
  thresholdMs: number
): WorkerStatus {
  if (status === 'offline') return 'offline';
  if (!lastHeartbeatAt) return 'offline';
  if (now.getTime() - lastHeartbeatAt.getTime() > thresholdMs) return 'offline';
  return status;
}

export type WorkerHealthItem = {
  workerId: string;
  status: WorkerStatus;
  effectiveStatus: WorkerStatus;
  concurrency: number;
  version: string | null;
  capabilities: Record<string, unknown>;
  registeredAt: string;
  lastHeartbeatAt: string | null;
  heartbeatAgeMs: number | null;
  stoppedAt: string | null;
};

export async function getWorkerHealth(now: Date = new Date()) {
  const threshold = offlineThresholdMs();
  const rows = await db
    .select()
    .from(workerInstances)
    .orderBy(desc(workerInstances.lastHeartbeatAt), desc(workerInstances.id));
  const workers: WorkerHealthItem[] = rows.map((row) => {
    const heartbeatAgeMs = row.lastHeartbeatAt
      ? Math.max(0, now.getTime() - row.lastHeartbeatAt.getTime())
      : null;
    const status = row.status as WorkerStatus;
    return {
      workerId: row.workerId,
      status,
      effectiveStatus: effectiveWorkerStatus(status, row.lastHeartbeatAt, now, threshold),
      concurrency: row.concurrency,
      version: row.version,
      capabilities: row.capabilities ?? {},
      registeredAt: row.registeredAt.toISOString(),
      lastHeartbeatAt: row.lastHeartbeatAt ? row.lastHeartbeatAt.toISOString() : null,
      heartbeatAgeMs,
      stoppedAt: row.stoppedAt ? row.stoppedAt.toISOString() : null
    };
  });
  const summary = {
    total: workers.length,
    active: workers.filter((w) => w.effectiveStatus === 'active').length,
    draining: workers.filter((w) => w.effectiveStatus === 'draining').length,
    offline: workers.filter((w) => w.effectiveStatus === 'offline').length,
    offlineThresholdMs: threshold
  };
  return { workers, summary };
}

export async function getWorkerById(workerId: string) {
  const [row] = await db
    .select()
    .from(workerInstances)
    .where(eq(workerInstances.workerId, workerId))
    .limit(1);
  return row ?? null;
}
