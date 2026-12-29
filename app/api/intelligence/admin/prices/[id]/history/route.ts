import { jsonError, jsonOk, parseId, parseQuery, requireAdminApi } from '@/lib/intelligence/http';
import { IntelligenceError } from '@/lib/intelligence/service';
import { getPriceById, listPriceHistory } from '@/lib/pricing/queries';
import { RATE_TYPES, type RateType } from '@/lib/pricing/domain';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  try {
    await requireAdminApi();
    const price = await getPriceById(parseId((await params).id));
    if (!price) throw new IntelligenceError(404, 'NOT_FOUND', 'Price version not found.');
    const q = parseQuery(request.url);
    const rateType = q.rateType as RateType | undefined;
    if (rateType && !(RATE_TYPES as readonly string[]).includes(rateType)) {
      throw new IntelligenceError(400, 'VALIDATION_ERROR', 'Invalid rateType.');
    }
    return jsonOk(
      await listPriceHistory(price.modelId, {
        rateType,
        conditionsDigest: q.conditionsDigest
      })
    );
  } catch (err) {
    return jsonError(err);
  }
}
