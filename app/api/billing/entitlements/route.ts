import { jsonOk, jsonError } from '@/lib/intelligence/http';
import { getCurrentPlanContext, getUsageSummary } from '@/lib/billing/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const ctx = await getCurrentPlanContext();
    const usage = ctx.teamId
      ? await getUsageSummary(ctx.teamId)
      : {
          savedCalculations: 0,
          priceMonitors: 0,
          budgets: 0,
          csvExportsThisMonth: 0,
          apiRequestsThisMonth: 0,
          feedbackCount: 0
        };
    return jsonOk({
      authenticated: ctx.userId !== null,
      tier: ctx.tier,
      planName: ctx.planName,
      subscriptionStatus: ctx.subscriptionStatus,
      entitlements: ctx.entitlements,
      usage
    });
  } catch (err) {
    return jsonError(err);
  }
}
