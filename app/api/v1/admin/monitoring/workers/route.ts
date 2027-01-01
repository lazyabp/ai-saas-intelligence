import { jsonError, jsonOk, requireAdminApi } from '@/lib/intelligence/http';
import { getWorkerMonitoring } from '@/lib/jobs/queries';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await requireAdminApi();
    return jsonOk(await getWorkerMonitoring());
  } catch (err) {
    return jsonError(err);
  }
}
