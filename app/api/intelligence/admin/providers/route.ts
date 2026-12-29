import { supplierQuerySchema } from '@/lib/intelligence/validation';
import { listSuppliers } from '@/lib/intelligence/queries';
import { createSupplier } from '@/lib/intelligence/service';
import {
  jsonError,
  jsonOk,
  parseJsonBody,
  parseQuery,
  requireAdminApi
} from '@/lib/intelligence/http';

export async function GET(request: Request) {
  try {
    await requireAdminApi();
    const query = supplierQuerySchema.parse(parseQuery(request.url));
    return jsonOk(await listSuppliers(query));
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    await requireAdminApi();
    const body = await parseJsonBody(request);
    return jsonOk(await createSupplier(body), 201);
  } catch (err) {
    return jsonError(err);
  }
}
