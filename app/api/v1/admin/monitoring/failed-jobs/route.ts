import { z } from 'zod';
import {
  jsonError,
  jsonOk,
  parseQuery,
  requireAdminApi
} from '@/lib/intelligence/http';
import { supplierSlugSchema } from '@/lib/jobs/contracts';
import { listFailedJobs } from '@/lib/jobs/queries';

export const dynamic = 'force-dynamic';

const failedJobsQuerySchema = z.object({
  supplierSlug: supplierSlugSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional()
});

export async function GET(request: Request) {
  try {
    await requireAdminApi();
    const query = failedJobsQuerySchema.parse(parseQuery(request.url));
    return jsonOk(await listFailedJobs(query));
  } catch (err) {
    return jsonError(err);
  }
}
