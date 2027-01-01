import { jsonError, jsonOk, requireAdminApi } from '@/lib/intelligence/http';
import { getMonitoringOverview } from '@/lib/jobs/queries';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await requireAdminApi();
    return jsonOk(await getMonitoringOverview());
  } catch (err) {
    return jsonError(err);
  }
}
