import { z } from 'zod';
import { jsonError, jsonOk, requireAdminApi } from '@/lib/intelligence/http';
import { syncAllSchedules } from '@/lib/jobs/scheduler';

export const dynamic = 'force-dynamic';

const syncBodySchema = z
  .object({
    sourceId: z.number().int().positive().optional(),
    reason: z.string().trim().min(1).max(80).optional()
  })
  .strict();

async function parseOptionalBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function POST(request: Request) {
  try {
    await requireAdminApi();
    const data = syncBodySchema.parse(await parseOptionalBody(request));
    const summary = await syncAllSchedules({
      reason: data.reason ?? 'admin_sync',
      ...(data.sourceId ? { sourceId: data.sourceId } : {})
    });
    return jsonOk(summary);
  } catch (err) {
    return jsonError(err);
  }
}
