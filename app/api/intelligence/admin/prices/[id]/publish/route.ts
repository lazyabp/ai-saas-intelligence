import { jsonError, jsonOk, parseId, parseJsonBody, requireAdminApi } from '@/lib/intelligence/http';
import { publishPriceChange } from '@/lib/pricing/service';
import { publishPriceChangeSchema } from '@/lib/pricing/validation';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  try {
    const admin = await requireAdminApi();
    const body = publishPriceChangeSchema.parse(await parseJsonBody(request));
    const created = await publishPriceChange(parseId((await params).id), body, admin.id);
    return jsonOk(created, 201);
  } catch (err) {
    return jsonError(err);
  }
}
