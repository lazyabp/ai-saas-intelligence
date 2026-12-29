import { jsonError, jsonOk, parseJsonBody, parseQuery, requireAdminApi } from '@/lib/intelligence/http';
import { listPrices } from '@/lib/pricing/queries';
import { createPrice } from '@/lib/pricing/service';
import { priceInputSchema, priceQuerySchema } from '@/lib/pricing/validation';

export async function GET(request: Request) {
  try {
    await requireAdminApi();
    const query = priceQuerySchema.parse(parseQuery(request.url));
    return jsonOk(await listPrices(query, { publicOnly: false }));
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdminApi();
    const body = await parseJsonBody(request);
    const created = await createPrice(priceInputSchema.parse(body), admin.id);
    return jsonOk(created, 201);
  } catch (err) {
    return jsonError(err);
  }
}
