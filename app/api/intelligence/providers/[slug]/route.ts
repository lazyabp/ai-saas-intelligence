import { getSupplierBySlug } from '@/lib/intelligence/queries';
import { IntelligenceError } from '@/lib/intelligence/service';
import { jsonError, jsonOk } from '@/lib/intelligence/http';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const supplier = await getSupplierBySlug(slug, true);
    if (!supplier) {
      throw new IntelligenceError(404, 'NOT_FOUND', 'Provider not found.');
    }
    return jsonOk(supplier);
  } catch (err) {
    return jsonError(err);
  }
}
