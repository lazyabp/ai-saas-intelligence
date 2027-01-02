import { UnrecoverableError } from 'bullmq';
import type { JobPayloadMap, WorkerResultInput } from '../../../lib/jobs/contracts';
import { WorkerApiError } from '../api-client';
import { serializeError } from '../logger';
import { buildOperationalWorkerResult, type ProcessorContext } from './collection-common';

type RecoveryPayload = {
  recoveredJobIds?: unknown;
  staleRunIds?: unknown;
  scope?: unknown;
};

export async function processFailedJobRecovery(
  payload: JobPayloadMap['failed_job_recovery'],
  ctx: ProcessorContext
): Promise<WorkerResultInput> {
  const scope = payload.scope ?? 'all';
  let raw: RecoveryPayload | null = null;
  try {
    const response = await ctx.apiClient.runRecovery({ scope });
    const data = (response as { data?: unknown } | null)?.data;
    if (data && typeof data === 'object') raw = data as RecoveryPayload;
  } catch (err) {
    if (
      err instanceof WorkerApiError &&
      err.status >= 400 &&
      err.status < 500 &&
      err.status !== 429
    ) {
      throw new UnrecoverableError(
        `RECOVERY_REJECTED:${err.code}: ${err.message.slice(0, 1600)}`
      );
    }
    const detail = serializeError(err);
    throw new Error(`RECOVERY_REQUEST_FAILED: ${detail.message ?? 'recovery request failed'}`);
  }

  const recoveredJobIds = Array.isArray(raw?.recoveredJobIds)
    ? raw.recoveredJobIds
        .filter((value): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0)
        .slice(0, 1000)
    : [];
  const staleRunIds = Array.isArray(raw?.staleRunIds)
    ? raw.staleRunIds.filter(
        (value): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0
      )
    : [];
  const warnings: string[] = [];
  if (staleRunIds.length > 0) {
    warnings.push(
      `STALE_RUNS_RECOVERED: ${staleRunIds.slice(0, 50).join(',')}`.slice(0, 500)
    );
  }
  if (raw === null) {
    warnings.push('RECOVERY_EMPTY_RESPONSE: control plane returned no recovery data');
  }

  const structuredData = {
    recoveredJobIds,
    warnings: warnings.slice(0, 200)
  };
  return buildOperationalWorkerResult({ ctx, structuredData });
}
