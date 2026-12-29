import { jsonError, jsonOk, parseJsonBody } from '@/lib/intelligence/http';
import { IntelligenceError } from '@/lib/intelligence/service';
import { calculateCost } from '@/lib/pricing/calculator';
import { getModelRateSetsForCalculation } from '@/lib/pricing/queries';
import { calculateRequestSchema } from '@/lib/pricing/validation';

export async function POST(request: Request) {
  try {
    const { modelSlug, workload } = calculateRequestSchema.parse(
      await parseJsonBody(request)
    );
    const sets = await getModelRateSetsForCalculation([modelSlug], {
      at: workload.at
    });
    if (sets.length === 0) {
      throw new IntelligenceError(404, 'MODEL_NOT_FOUND', `Public model "${modelSlug}" not found.`);
    }
    return jsonOk(calculateCost(modelSlug, workload, sets[0].rates));
  } catch (err) {
    return jsonError(err);
  }
}
