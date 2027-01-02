import { sourceQuerySchema } from '@/lib/intelligence/validation';
import { listSources } from '@/lib/intelligence/queries';
import { createSource } from '@/lib/intelligence/service';
import { resyncSourceScheduleSafe } from '@/lib/jobs/scheduler';
import {
  jsonError,
  jsonOk,
  parseJsonBody,
  parseQuery,
  requireAdminApi
} from '@/lib/intelligence/http';

export async function GET(request: Request) {
  try {
    await requireAdminApi();
    const query = sourceQuerySchema.parse(parseQuery(request.url));
    return jsonOk(await listSources(query));
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    await requireAdminApi();
    const body = await parseJsonBody(request);
    const created = await createSource(body);
    await resyncSourceScheduleSafe(created.id, 'source_created');
    return jsonOk(created, 201);
  } catch (err) {
    return jsonError(err);
  }
}
