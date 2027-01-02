import { jsonError, jsonOk } from '@/lib/intelligence/http';
import { getQueueHealth } from '@/lib/jobs/queue';
import { getScheduleOverview } from '@/lib/jobs/scheduler';
import { requireWorkerApi } from '@/lib/jobs/worker-auth';
import { getWorkerHealth } from '@/lib/jobs/worker-registry';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    await requireWorkerApi(request, 'worker:health');
    const [health, queue, schedules] = await Promise.all([
      getWorkerHealth(),
      getQueueHealth(),
      getScheduleOverview()
    ]);
    return jsonOk({
      workers: health.workers,
      summary: health.summary,
      queue,
      schedules: schedules.summary
    });
  } catch (err) {
    return jsonError(err);
  }
}
