import { jsonError, jsonOk, requireAdminApi } from '@/lib/intelligence/http';
import { getScheduleOverview } from '@/lib/jobs/scheduler';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await requireAdminApi();
    return jsonOk(await getScheduleOverview());
  } catch (err) {
    return jsonError(err);
  }
}
