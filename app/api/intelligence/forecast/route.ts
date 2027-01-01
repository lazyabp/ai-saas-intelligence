import { jsonError, jsonOk, parseJsonBody } from '@/lib/intelligence/http';
import { IntelligenceError } from '@/lib/intelligence/service';
import { getCurrentPlanContext } from '@/lib/billing/server';
import { calculateCost } from '@/lib/pricing/calculator';
import { Decimal } from '@/lib/pricing/decimal';
import { getModelRateSetsForCalculation } from '@/lib/pricing/queries';
import { calculateRequestSchema } from '@/lib/pricing/validation';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const { modelSlug, workload } = calculateRequestSchema.parse(
      await parseJsonBody(request)
    );
    const plan = await getCurrentPlanContext();
    if (!plan.entitlements.forecast) {
      throw new IntelligenceError(
        403,
        'PLAN_LIMIT_REACHED',
        `Monthly cost forecasting is available on the Plus and Pro plans.`
      );
    }
    const sets = await getModelRateSetsForCalculation([modelSlug], {
      at: workload.at
    });
    if (sets.length === 0) {
      throw new IntelligenceError(404, 'MODEL_NOT_FOUND', `Public model "${modelSlug}" not found.`);
    }
    const result = calculateCost(modelSlug, workload, sets[0].rates);
    const months: { month: number; monthlyCost: string; cumulativeCost: string }[] = [];
    if (result.monthlyCost !== null) {
      const monthly = Decimal.from(result.monthlyCost);
      let cumulative = Decimal.from('0');
      for (let month = 1; month <= 12; month += 1) {
        cumulative = cumulative.add(monthly);
        months.push({
          month,
          monthlyCost: monthly.toString(),
          cumulativeCost: cumulative.toString()
        });
      }
    }
    return jsonOk({
      currency: result.currency,
      monthlyCost: result.monthlyCost,
      status: result.status,
      months
    });
  } catch (err) {
    return jsonError(err);
  }
}
