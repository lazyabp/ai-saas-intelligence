import { modelQuerySchema } from '@/lib/intelligence/validation';
import { listModels } from '@/lib/intelligence/queries';
import { jsonError, jsonOk, parseQuery } from '@/lib/intelligence/http';

export async function GET(request: Request) {
  try {
    const query = modelQuerySchema.parse(parseQuery(request.url));
    const page = await listModels(query, { publicOnly: true });
    return jsonOk(page);
  } catch (err) {
    return jsonError(err);
  }
}
