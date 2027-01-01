import { jsonError, jsonOk } from '@/lib/intelligence/http';
import { requireWorkerApi } from '@/lib/jobs/worker-auth';
import { getQueueHealth } from '@/lib/jobs/queue';
import { getWorkerHealth } from '@/lib/jobs/worker-registry';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    await requireWorkerApi(request, 'worker:health');
    const [health, queue] = await Promise.all([getWorkerHealth(), getQueueHealth()]);
    return jsonOk({
      workers: health.workers,
      summary: health.summary,
      queue
    });
  } catch (err) {
    return jsonError(err);
  }
}
