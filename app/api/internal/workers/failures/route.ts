import { jsonError, jsonOk } from '@/lib/intelligence/http';
import { workerFailureSchema } from '@/lib/jobs/contracts';
import { recordJobFailure } from '@/lib/jobs/ingest';
import { parseLimitedJsonBody, requireWorkerApi } from '@/lib/jobs/worker-auth';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    await requireWorkerApi(request, 'worker:failures');
    const body = await parseLimitedJsonBody(request, 16 * 1024);
    const input = workerFailureSchema.parse(body);
    const result = await recordJobFailure(input);
    return jsonOk(result);
  } catch (err) {
    return jsonError(err);
  }
}
