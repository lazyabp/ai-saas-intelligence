import {
  deleteModel,
  setModelVerificationStatus,
  updateModel
} from '@/lib/intelligence/service';
import { getModelById } from '@/lib/intelligence/queries';
import { IntelligenceError } from '@/lib/intelligence/service';
import {
  jsonError,
  jsonOk,
  parseId,
  parseJsonBody,
  requireAdminApi
} from '@/lib/intelligence/http';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  try {
    await requireAdminApi();
    const model = await getModelById(parseId((await params).id));
    if (!model) throw new IntelligenceError(404, 'NOT_FOUND', 'Model not found.');
    return jsonOk(model);
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(request: Request, { params }: Ctx) {
  try {
    await requireAdminApi();
    const id = parseId((await params).id);
    const body = await parseJsonBody(request);
    if (Object.keys(body).length === 1 && 'verificationStatus' in body) {
      return jsonOk(await setModelVerificationStatus(id, body));
    }
    return jsonOk(await updateModel(id, body));
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    await requireAdminApi();
    return jsonOk(await deleteModel(parseId((await params).id)));
  } catch (err) {
    return jsonError(err);
  }
}
