import {
  jsonError,
  jsonOk,
  parseId,
  requireAdminApi
} from '@/lib/intelligence/http';
import { getSnapshotById } from '@/lib/collection/queries';
import { IntelligenceError } from '@/lib/intelligence/service';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireAdminApi();
    const { id } = await params;
    const snapshot = await getSnapshotById(parseId(id));
    if (!snapshot) {
      throw new IntelligenceError(404, 'NOT_FOUND', `Snapshot ${id} not found.`);
    }
    return jsonOk(snapshot);
  } catch (err) {
    return jsonError(err);
  }
}
