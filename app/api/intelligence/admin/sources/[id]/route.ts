import { deleteSource, updateSource } from '@/lib/intelligence/service';
import { getSourceById } from '@/lib/intelligence/queries';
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
    const source = await getSourceById(parseId((await params).id));
    if (!source) throw new IntelligenceError(404, 'NOT_FOUND', 'Source not found.');
    return jsonOk(source);
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(request: Request, { params }: Ctx) {
  try {
    await requireAdminApi();
    return jsonOk(await updateSource(parseId((await params).id), await parseJsonBody(request)));
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    await requireAdminApi();
    return jsonOk(await deleteSource(parseId((await params).id)));
  } catch (err) {
    return jsonError(err);
  }
}
