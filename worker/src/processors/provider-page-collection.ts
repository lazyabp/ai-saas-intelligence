import type { JobPayloadMap, WorkerResultInput } from '../../../lib/jobs/contracts';
import {
  adapterForSlug,
  collectPricingWorkerResult,
  resolveCollectionTarget,
  type ProcessorContext
} from './collection-common';

export async function processProviderPageCollection(
  payload: JobPayloadMap['provider_page_collection'],
  ctx: ProcessorContext
): Promise<WorkerResultInput> {
  const adapter = adapterForSlug(payload.supplierSlug);
  const target = resolveCollectionTarget(ctx, payload.supplierSlug, payload.sourceId);
  return collectPricingWorkerResult({
    ctx,
    adapter,
    target,
    structuredMode: 'candidates'
  });
}
