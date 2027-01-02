import { deleteSource, updateSource } from '@/lib/intelligence/service';
import { getSourceById } from '@/lib/intelligence/queries';
import { IntelligenceError } from '@/lib/intelligence/service';
import {
  cancelCapturedScheduleJobs,
  captureSourceScheduleJobs,
  resyncSourceScheduleSafe
} from '@/lib/jobs/scheduler';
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
    const id = parseId((await params).id);
    const updated = await updateSource(id, await parseJsonBody(request));
    await resyncSourceScheduleSafe(id, 'source_updated');
    return jsonOk(updated);
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    await requireAdminApi();
    const id = parseId((await params).id);
    const pendingScheduleRefs = await captureSourceScheduleJobs(id);
    const deleted = await deleteSource(id);
    if (pendingScheduleRefs.length > 0) {
      await cancelCapturedScheduleJobs(pendingScheduleRefs, 'SOURCE_DELETED');
    }
    return jsonOk(deleted);
  } catch (err) {
    return jsonError(err);
  }
}
