import type { JobPayloadMap, WorkerResultInput } from '../../../lib/jobs/contracts';
import {
  adapterForSlug,
  collectPricingWorkerResult,
  resolveCollectionTarget,
  type ProcessorContext
} from './collection-common';

// Validates candidate parsing by re-fetching the official source through the
// provider adapter and normalizing every parsed candidate through the shared
// validation schema. Optional candidateIndexes restrict the submitted subset
// (out-of-range indexes become warnings, never fabricated prices).
export async function processCandidateValidation(
  payload: JobPayloadMap['candidate_validation'],
  ctx: ProcessorContext
): Promise<WorkerResultInput> {
  const adapter = adapterForSlug(payload.supplierSlug);
  const target = resolveCollectionTarget(ctx, payload.supplierSlug, payload.sourceId);
  return collectPricingWorkerResult({
    ctx,
    adapter,
    target,
    structuredMode: 'candidates',
    candidateIndexes: payload.candidateIndexes
  });
}
