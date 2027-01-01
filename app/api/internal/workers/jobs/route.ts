import { jsonError, jsonOk } from '@/lib/intelligence/http';
import { workerJobStartedSchema } from '@/lib/jobs/contracts';
import { recordJobStarted } from '@/lib/jobs/ingest';
import { parseLimitedJsonBody, requireWorkerApi } from '@/lib/jobs/worker-auth';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    await requireWorkerApi(request, 'worker:jobs');
    const body = await parseLimitedJsonBody(request, 16 * 1024);
    const input = workerJobStartedSchema.parse(body);
    const result = await recordJobStarted(input);
    return jsonOk(result);
  } catch (err) {
    return jsonError(err);
  }
}
