import { jsonError, jsonOk } from '@/lib/intelligence/http';
import { runJobRecovery } from '@/lib/jobs/recovery';
import { parseLimitedJsonBody, requireWorkerApi } from '@/lib/jobs/worker-auth';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    await requireWorkerApi(request, 'worker:jobs');
    const body = await parseLimitedJsonBody(request, 16 * 1024);
    const result = await runJobRecovery(body);
    return jsonOk(result);
  } catch (err) {
    return jsonError(err);
  }
}
