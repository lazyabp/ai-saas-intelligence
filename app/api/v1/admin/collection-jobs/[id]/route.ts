import { jsonError, jsonOk, parseId, requireAdminApi } from '@/lib/intelligence/http';
import { getCollectionJobDetail } from '@/lib/jobs/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  try {
    await requireAdminApi();
    const id = parseId((await params).id);
    const detail = await getCollectionJobDetail(id);
    return jsonOk(detail);
  } catch (err) {
    return jsonError(err);
  }
}
