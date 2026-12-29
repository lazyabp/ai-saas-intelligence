import {
  jsonError,
  jsonOk,
  parseId,
  parseJsonBody,
  requireAdminApi
} from '@/lib/intelligence/http';
import { candidatePatchSchema, linkCandidateModel } from '@/lib/collection/review-state';

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireAdminApi();
    const { id } = await params;
    const body = candidatePatchSchema.parse(await parseJsonBody(request));
    return jsonOk(await linkCandidateModel(parseId(id), body.modelId));
  } catch (err) {
    return jsonError(err);
  }
}
