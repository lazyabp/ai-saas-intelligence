import { jsonError, jsonOk, parseId, requireAdminApi } from '@/lib/intelligence/http';
import { IntelligenceError } from '@/lib/intelligence/service';
import { getPriceById } from '@/lib/pricing/queries';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  try {
    await requireAdminApi();
    const price = await getPriceById(parseId((await params).id));
    if (!price) throw new IntelligenceError(404, 'NOT_FOUND', 'Price version not found.');
    return jsonOk(price);
  } catch (err) {
    return jsonError(err);
  }
}
