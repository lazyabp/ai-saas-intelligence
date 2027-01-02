import { jsonError, jsonOk, requireAdminApi } from '@/lib/intelligence/http';
import { runJobRecovery } from '@/lib/jobs/recovery';

export const dynamic = 'force-dynamic';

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
    const body = await parseOptionalBody(request);
    return jsonOk(await runJobRecovery(body));
  } catch (err) {
    return jsonError(err);
  }
}
