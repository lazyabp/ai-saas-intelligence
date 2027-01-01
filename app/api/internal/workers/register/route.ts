import { jsonError, jsonOk } from '@/lib/intelligence/http';
import { workerRegisterSchema } from '@/lib/jobs/contracts';
import { parseLimitedJsonBody, requireWorkerApi } from '@/lib/jobs/worker-auth';
import { registerWorker } from '@/lib/jobs/worker-registry';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    await requireWorkerApi(request, 'worker:register');
    const body = await parseLimitedJsonBody(request, 16 * 1024);
    const input = workerRegisterSchema.parse(body);
    const row = await registerWorker(input);
    return jsonOk({
      worker: {
        workerId: row.workerId,
        status: row.status,
        concurrency: row.concurrency,
        registeredAt: row.registeredAt.toISOString(),
        lastHeartbeatAt: row.lastHeartbeatAt?.toISOString() ?? null
      }
    });
  } catch (err) {
    return jsonError(err);
  }
}
