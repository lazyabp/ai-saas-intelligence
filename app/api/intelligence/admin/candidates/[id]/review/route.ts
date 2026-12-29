import {
  jsonError,
  jsonOk,
  parseId,
  parseJsonBody,
  requireAdminApi
} from '@/lib/intelligence/http';
import { reviewChangeCandidate } from '@/lib/collection/review-state';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireAdminApi();
    const { id } = await params;
    const body = await parseJsonBody(request);
    return jsonOk(await reviewChangeCandidate(parseId(id), admin.id, body));
  } catch (err) {
    return jsonError(err);
  }
}
