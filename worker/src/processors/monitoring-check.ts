import type { JobPayloadMap, WorkerResultInput } from '../../../lib/jobs/contracts';
import { serializeError } from '../logger';
import { buildOperationalWorkerResult, type ProcessorContext } from './collection-common';

type HealthPayload = {
  summary?: {
    total?: unknown;
    active?: unknown;
    draining?: unknown;
    offline?: unknown;
  };
  queue?: {
    available?: unknown;
    counts?: Record<string, unknown> | null;
  };
  schedules?: {
    totalSources?: unknown;
    eligibleSources?: unknown;
    scheduledQueued?: unknown;
    scheduledActive?: unknown;
    nextScheduledAt?: unknown;
  };
};

function numeric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export async function processMonitoringCheck(
  payload: JobPayloadMap['monitoring_check'],
  ctx: ProcessorContext
): Promise<WorkerResultInput> {
  const scope = payload.scope ?? 'all';
  const details: Record<string, string | number | boolean | null> = { scope };
  const warnings: string[] = [];
  let healthFailed = false;
  let queueUnavailable = false;
  let noActiveWorkers = false;
  let offlineWorkers = false;

  let health: HealthPayload | null = null;
  try {
    const raw = await ctx.apiClient.health();
    const data = (raw as { data?: unknown } | null)?.data;
    if (data && typeof data === 'object') {
      health = data as HealthPayload;
    }
  } catch (err) {
    warnings.push(
      `HEALTH_CHECK_FAILED: ${serializeError(err).message ?? 'control plane unreachable'}`.slice(0, 500)
    );
    healthFailed = true;
  }

  if (health) {
    const summary = health.summary ?? {};
    const workersTotal = numeric(summary.total);
    const workersActive = numeric(summary.active);
    const workersDraining = numeric(summary.draining);
    const workersOffline = numeric(summary.offline);
    const queue = health.queue ?? {};
    const queueAvailable = queue.available === true;

    if (scope === 'all' || scope === 'workers') {
      details.workersTotal = workersTotal;
      details.workersActive = workersActive;
      details.workersDraining = workersDraining;
      details.workersOffline = workersOffline;
      if ((workersActive ?? 0) === 0) {
        noActiveWorkers = true;
        warnings.push('NO_ACTIVE_WORKERS: no worker is currently reporting active');
      } else if ((workersOffline ?? 0) > 0) {
        offlineWorkers = true;
      }
    }
    if (scope === 'all' || scope === 'queue') {
      details.queueAvailable = queueAvailable;
      const counts = queue.counts ?? {};
      for (const key of ['waiting', 'active', 'delayed', 'failed', 'completed']) {
        const value = counts[key];
        if (typeof value === 'number') details[`queue_${key}`] = value;
      }
      if (!queueAvailable) {
        queueUnavailable = true;
        warnings.push('QUEUE_UNAVAILABLE: queue backend is not available');
      }
    }
    if (scope === 'all' || scope === 'schedules') {
      const schedules = health.schedules ?? {};
      details.schedulesTotalSources = numeric(schedules.totalSources);
      details.schedulesEligibleSources = numeric(schedules.eligibleSources);
      details.schedulesQueued = numeric(schedules.scheduledQueued);
      details.schedulesActive = numeric(schedules.scheduledActive);
      details.schedulesNextRunAt =
        typeof schedules.nextScheduledAt === 'string' ? schedules.nextScheduledAt : null;
    }
  }

  const status: 'ok' | 'degraded' | 'failed' = queueUnavailable
    ? 'failed'
    : healthFailed || noActiveWorkers || offlineWorkers
      ? 'degraded'
      : 'ok';

  const structuredData = { status, details, warnings: warnings.slice(0, 200) };
  return buildOperationalWorkerResult({ ctx, structuredData });
}
