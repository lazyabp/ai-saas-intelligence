import { UnrecoverableError } from 'bullmq';
import type { JobPayloadMap, WorkerResultInput } from '../../../lib/jobs/contracts';
import type { CollectionSupplierSlug } from '../../../lib/collection/types';
import {
  adapterForSlug,
  collectSourceSnapshotWorkerResult,
  resolveCollectionTarget,
  type ProcessorContext
} from './collection-common';

export async function processSourceSnapshotCreation(
  payload: JobPayloadMap['source_snapshot_creation'],
  ctx: ProcessorContext
): Promise<WorkerResultInput> {
  const context = ctx.jobContext;
  const supplierSlug = (context?.supplierSlug ?? null) as CollectionSupplierSlug | null;
  if (!supplierSlug) {
    throw new UnrecoverableError('JOB_CONTEXT_UNAVAILABLE: missing supplier for source snapshot job');
  }
  const target = resolveCollectionTarget(ctx, supplierSlug, payload.sourceId);
  const adapter = adapterForSlug(target.supplierSlug);
  return collectSourceSnapshotWorkerResult({
    ctx,
    adapter,
    sourceUrl: target.sourceUrl
  });
}
