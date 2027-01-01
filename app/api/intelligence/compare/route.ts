import { jsonError, jsonOk, parseJsonBody } from '@/lib/intelligence/http';
import { IntelligenceError } from '@/lib/intelligence/service';
import { getCurrentPlanContext } from '@/lib/billing/server';
import { compareModels } from '@/lib/pricing/calculator';
import { getModelRateSetsForCalculation } from '@/lib/pricing/queries';
import { compareRequestSchema } from '@/lib/pricing/validation';

export async function POST(request: Request) {
  try {
    const { modelSlugs, workload } = compareRequestSchema.parse(
      await parseJsonBody(request)
    );
    const plan = await getCurrentPlanContext();
    if (modelSlugs.length > plan.entitlements.compareModels) {
      throw new IntelligenceError(
        403,
        'PLAN_LIMIT_REACHED',
        `Your ${plan.entitlements.name} plan compares up to ${plan.entitlements.compareModels} models at once.`
      );
    }
    const sets = await getModelRateSetsForCalculation(modelSlugs, {
      at: workload.at
    });
    const missing = modelSlugs.filter((slug) => !sets.some((s) => s.modelSlug === slug));
    if (missing.length > 0) {
      throw new IntelligenceError(
        404,
        'MODEL_NOT_FOUND',
        `Public model(s) not found: ${missing.join(', ')}`
      );
    }
    return jsonOk(compareModels(workload, sets));
  } catch (err) {
    return jsonError(err);
  }
}
