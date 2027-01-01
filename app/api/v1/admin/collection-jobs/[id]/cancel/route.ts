import { jsonError, jsonOk, parseId, requireAdminApi } from '@/lib/intelligence/http';
import { cancelCollectionJob } from '@/lib/jobs/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, { params }: Ctx) {
  try {
    await requireAdminApi();
    const id = parseId((await params).id);
    const result = await cancelCollectionJob(id);
    return jsonOk(result);
  } catch (err) {
    return jsonError(err);
  }
}
