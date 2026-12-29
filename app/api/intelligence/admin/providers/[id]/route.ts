import {
  deleteSupplier,
  setSupplierVerificationStatus,
  updateSupplier
} from '@/lib/intelligence/service';
import { getSupplierById } from '@/lib/intelligence/queries';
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
    const supplier = await getSupplierById(parseId((await params).id));
    if (!supplier) throw new IntelligenceError(404, 'NOT_FOUND', 'Provider not found.');
    return jsonOk(supplier);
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
      return jsonOk(await setSupplierVerificationStatus(id, body));
    }
    return jsonOk(await updateSupplier(id, body));
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    await requireAdminApi();
    return jsonOk(await deleteSupplier(parseId((await params).id)));
  } catch (err) {
    return jsonError(err);
  }
}
