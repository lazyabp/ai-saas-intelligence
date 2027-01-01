import { jsonError, jsonOk } from '@/lib/intelligence/http';
import { workerHeartbeatSchema } from '@/lib/jobs/contracts';
import { parseLimitedJsonBody, requireWorkerApi } from '@/lib/jobs/worker-auth';
import { recordHeartbeat } from '@/lib/jobs/worker-registry';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    await requireWorkerApi(request, 'worker:heartbeat');
    const body = await parseLimitedJsonBody(request, 16 * 1024);
    const input = workerHeartbeatSchema.parse(body);
    const row = await recordHeartbeat(input);
    return jsonOk({
      worker: {
        workerId: row.workerId,
        status: row.status,
        lastHeartbeatAt: row.lastHeartbeatAt?.toISOString() ?? null,
        stoppedAt: row.stoppedAt ? row.stoppedAt.toISOString() : null
      }
    });
  } catch (err) {
    return jsonError(err);
  }
}
