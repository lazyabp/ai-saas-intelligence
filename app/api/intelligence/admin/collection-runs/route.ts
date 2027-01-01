import { z } from 'zod';
import {
  jsonError,
  jsonOk,
  parseJsonBody,
  parseQuery,
  requireAdminApi
} from '@/lib/intelligence/http';
import { IntelligenceError } from '@/lib/intelligence/service';
import { getCollectionOverview, listCollectionRuns } from '@/lib/collection/queries';
import { runCollection } from '@/lib/collection/service';
import { collectionExecutionMode } from '@/lib/jobs/execution-mode';
import { createCollectionJob } from '@/lib/jobs/service';

const triggerSchema = z.object({
  supplierSlug: z.enum(['openai', 'anthropic', 'google-gemini', 'deepseek', 'mistral']),
  sourceId: z.number().int().positive().optional(),
  triggerType: z.enum(['manual', 'scheduled', 'api', 'test']).default('manual'),
  useFixture: z.boolean().optional()
});

function optionalInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export async function GET(request: Request) {
  try {
    await requireAdminApi();
    const q = parseQuery(request.url);
    const data = await listCollectionRuns({
      supplierId: optionalInt(q.supplierId),
      status: q.status,
      limit: optionalInt(q.limit),
      offset: optionalInt(q.offset)
    });
    const overview = await getCollectionOverview();
    return jsonOk({ runs: data, overview });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdminApi();
    const body = triggerSchema.parse(await parseJsonBody(request));
    // Never accept a caller-supplied filesystem path; only the server-configured
    // COLLECTION_FIXTURE_DIR may be used for deterministic offline runs.
    const fixtureDir = body.useFixture ? process.env.COLLECTION_FIXTURE_DIR : undefined;
    if (body.useFixture && !fixtureDir) {
      throw new IntelligenceError(
        400,
        'FIXTURE_NOT_CONFIGURED',
        'COLLECTION_FIXTURE_DIR is not configured on the server.'
      );
    }
    const mode = collectionExecutionMode();
    if (mode === 'queued') {
      const jobType =
        body.triggerType === 'scheduled' ? 'scheduled_collection' : 'manual_collection';
      const payload: Record<string, unknown> = { supplierSlug: body.supplierSlug };
      if (body.sourceId) payload.sourceId = body.sourceId;
      const created = await createCollectionJob(
        {
          jobType,
          supplierSlug: body.supplierSlug,
          sourceId: body.sourceId,
          payload
        },
        { createdByUserId: admin.id }
      );
      return jsonOk(
        { mode: 'queued', job: created.job, deduplicated: created.deduplicated },
        202
      );
    }
    const result = await runCollection(
      {
        supplierSlug: body.supplierSlug,
        sourceId: body.sourceId,
        triggerType: body.triggerType,
        ...(fixtureDir ? { fixtureDir } : {})
      },
      admin.id
    );
    return jsonOk(result, result.status === 'failed' ? 502 : 200);
  } catch (err) {
    return jsonError(err);
  }
}
