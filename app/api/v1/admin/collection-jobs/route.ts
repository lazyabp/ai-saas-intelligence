import {
  jsonError,
  jsonOk,
  parseJsonBody,
  parseQuery,
  requireAdminApi
} from '@/lib/intelligence/http';
import { createCollectionJob, listCollectionJobs } from '@/lib/jobs/service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    await requireAdminApi();
    const data = await listCollectionJobs(parseQuery(request.url));
    return jsonOk(data);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdminApi();
    const body = await parseJsonBody(request);
    const result = await createCollectionJob(body, { createdByUserId: admin.id });
    return jsonOk(
      { job: result.job, deduplicated: result.deduplicated },
      result.deduplicated ? 200 : 201
    );
  } catch (err) {
    return jsonError(err);
  }
}
