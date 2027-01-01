import type { JobPayloadMap } from '../../../lib/jobs/contracts';
import {
  adapterForSlug,
  collectPricingWorkerResult,
  resolveCollectionTarget,
  type ProcessorContext
} from './collection-common';
import type { WorkerResultInput } from '../../../lib/jobs/contracts';

export async function processProviderPriceCollection(
  payload: JobPayloadMap['provider_price_collection'],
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
