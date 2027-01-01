import { jsonError, jsonOk } from '@/lib/intelligence/http';
import { workerResultSchema } from '@/lib/jobs/contracts';
import { ingestWorkerResult } from '@/lib/jobs/ingest';
import { parseLimitedJsonBody, requireWorkerApi } from '@/lib/jobs/worker-auth';

export const dynamic = 'force-dynamic';

const MAX_RESULT_BODY_BYTES = 5 * 1024 * 1024;

export async function POST(request: Request) {
  try {
    await requireWorkerApi(request, 'worker:results');
    const body = await parseLimitedJsonBody(request, MAX_RESULT_BODY_BYTES);
    const input = workerResultSchema.parse(body);
    const result = await ingestWorkerResult(input);
    return jsonOk(result);
  } catch (err) {
    return jsonError(err);
  }
}
