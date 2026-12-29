import { modelQuerySchema } from '@/lib/intelligence/validation';
import { listModels } from '@/lib/intelligence/queries';
import { createModel } from '@/lib/intelligence/service';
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
    const query = modelQuerySchema.parse(parseQuery(request.url));
    return jsonOk(await listModels(query));
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    await requireAdminApi();
    const body = await parseJsonBody(request);
    return jsonOk(await createModel(body), 201);
  } catch (err) {
    return jsonError(err);
  }
}
