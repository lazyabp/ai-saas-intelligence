import {
  jsonError,
  jsonOk,
  parseQuery,
  requireAdminApi
} from '@/lib/intelligence/http';
import { listReviewQueue } from '@/lib/collection/review-state';

function optionalInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export async function GET(request: Request) {
  try {
    await requireAdminApi();
    const q = parseQuery(request.url);
    return jsonOk(
      await listReviewQueue({
        status: q.status,
        supplierId: optionalInt(q.supplierId),
        limit: optionalInt(q.limit),
        offset: optionalInt(q.offset)
      })
    );
  } catch (err) {
    return jsonError(err);
  }
}
