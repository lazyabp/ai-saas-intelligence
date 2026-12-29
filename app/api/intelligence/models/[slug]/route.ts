import { getModelBySlug } from '@/lib/intelligence/queries';
import { IntelligenceError } from '@/lib/intelligence/service';
import { jsonError, jsonOk } from '@/lib/intelligence/http';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const model = await getModelBySlug(slug, true);
    if (!model) {
      throw new IntelligenceError(404, 'NOT_FOUND', 'Model not found.');
    }
    return jsonOk(model);
  } catch (err) {
    return jsonError(err);
  }
}
