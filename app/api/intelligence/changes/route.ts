import { jsonError, jsonOk, parseQuery } from '@/lib/intelligence/http';
import { listChangeRows } from '@/lib/pricing/queries';
import { priceQuerySchema } from '@/lib/pricing/validation';
import { getCurrentPlanContext, historyCutoff } from '@/lib/billing/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const query = priceQuerySchema.parse(parseQuery(request.url));
    const plan = await getCurrentPlanContext();
    const since = historyCutoff(plan.entitlements.historyDays);
    return jsonOk(await listChangeRows(query, { publicOnly: true, since }));
  } catch (err) {
    return jsonError(err);
  }
}
