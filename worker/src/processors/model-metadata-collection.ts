import type { JobPayloadMap, WorkerResultInput } from '../../../lib/jobs/contracts';
import {
  adapterForSlug,
  collectModelMetadataWorkerResult,
  resolveCollectionTarget,
  type ProcessorContext
} from './collection-common';

export async function processModelMetadataCollection(
  payload: JobPayloadMap['model_metadata_collection'],
  ctx: ProcessorContext
): Promise<WorkerResultInput> {
  const adapter = adapterForSlug(payload.supplierSlug);
  const target = resolveCollectionTarget(ctx, payload.supplierSlug, payload.sourceId);
  return collectModelMetadataWorkerResult({ ctx, adapter, target });
}
