import { jsonError, jsonOk, parseQuery } from '@/lib/intelligence/http';
import { listPrices } from '@/lib/pricing/queries';
import { priceQuerySchema } from '@/lib/pricing/validation';

export async function GET(request: Request) {
  try {
    const query = priceQuerySchema.parse(parseQuery(request.url));
    return jsonOk(await listPrices(query, { publicOnly: true }));
  } catch (err) {
    return jsonError(err);
  }
}
