import { jsonError, jsonOk, parseQuery } from '@/lib/intelligence/http';
import { listPrices } from '@/lib/pricing/queries';
import { priceQuerySchema } from '@/lib/pricing/validation';
import { getCurrentPlanContext, historyCutoff } from '@/lib/billing/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const query = priceQuerySchema.parse(parseQuery(request.url));
    let since: Date | null = null;
    if (query.includeHistory) {
      const plan = await getCurrentPlanContext();
      since = historyCutoff(plan.entitlements.historyDays);
    }
    return jsonOk(await listPrices(query, { publicOnly: true, since }));
  } catch (err) {
    return jsonError(err);
  }
}
