import type { JobPayloadMap, WorkerResultInput } from '../../../lib/jobs/contracts';
import {
  adapterForSlug,
  collectPriceChangeDetectionWorkerResult,
  resolveCollectionTarget,
  type ProcessorContext
} from './collection-common';

export async function processPriceChangeDetection(
  payload: JobPayloadMap['price_change_detection'],
  ctx: ProcessorContext
): Promise<WorkerResultInput> {
  const adapter = adapterForSlug(payload.supplierSlug);
  const target = resolveCollectionTarget(ctx, payload.supplierSlug, payload.sourceId);
  return collectPriceChangeDetectionWorkerResult({ ctx, adapter, target });
}
