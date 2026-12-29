import { supplierQuerySchema } from '@/lib/intelligence/validation';
import { listSuppliers } from '@/lib/intelligence/queries';
import { jsonError, jsonOk, parseQuery } from '@/lib/intelligence/http';

export async function GET(request: Request) {
  try {
    const query = supplierQuerySchema.parse(parseQuery(request.url));
    const page = await listSuppliers(query, { publicOnly: true });
    return jsonOk(page);
  } catch (err) {
    return jsonError(err);
  }
}
