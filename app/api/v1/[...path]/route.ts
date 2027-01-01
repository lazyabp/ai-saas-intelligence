import { jsonError, jsonOk, parseJsonBody, parseQuery } from '@/lib/intelligence/http';
import { IntelligenceError } from '@/lib/intelligence/service';
import { authenticateApiRequest } from '@/lib/billing/api-auth';
import { listModels, listSuppliers } from '@/lib/intelligence/queries';
import { modelQuerySchema, supplierQuerySchema } from '@/lib/intelligence/validation';
import { listChangeRows, listPrices, getModelRateSetsForCalculation } from '@/lib/pricing/queries';
import { calculateCost, compareModels } from '@/lib/pricing/calculator';
import { calculateRequestSchema, compareRequestSchema, priceQuerySchema } from '@/lib/pricing/validation';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path: string[] }> };

function withRateHeaders(response: Response, auth: { limit: number; remaining: number }) {
  response.headers.set('X-RateLimit-Limit', String(auth.limit));
  response.headers.set('X-RateLimit-Remaining', String(auth.remaining));
  return response;
}

export async function GET(request: Request, context: Ctx) {
  try {
    const auth = await authenticateApiRequest(request);
    if (!auth.ok) {
      return Response.json(
        { error: { code: auth.code, message: auth.message } },
        { status: auth.status }
      );
    }
    const path = (await context.params).path.join('/');
    const query = parseQuery(request.url);
    let data: unknown;
    if (path === 'models') {
      data = await listModels(modelQuerySchema.parse(query), { publicOnly: true });
    } else if (path === 'providers') {
      data = await listSuppliers(supplierQuerySchema.parse(query), { publicOnly: true });
    } else if (path === 'prices') {
      data = await listPrices(priceQuerySchema.parse(query), { publicOnly: true });
    } else if (path === 'changes') {
      data = await listChangeRows(priceQuerySchema.parse(query), { publicOnly: true });
    } else {
      throw new IntelligenceError(404, 'NOT_FOUND', `Unknown API endpoint: GET /api/v1/${path}`);
    }
    return withRateHeaders(jsonOk(data), auth);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request, context: Ctx) {
  try {
    const auth = await authenticateApiRequest(request);
    if (!auth.ok) {
      return Response.json(
        { error: { code: auth.code, message: auth.message } },
        { status: auth.status }
      );
    }
    const path = (await context.params).path.join('/');
    if (path === 'calculate') {
      const { modelSlug, workload } = calculateRequestSchema.parse(await parseJsonBody(request));
      const sets = await getModelRateSetsForCalculation([modelSlug], { at: workload.at });
      if (sets.length === 0) {
        throw new IntelligenceError(404, 'MODEL_NOT_FOUND', `Public model "${modelSlug}" not found.`);
      }
      return withRateHeaders(jsonOk(calculateCost(modelSlug, workload, sets[0].rates)), auth);
    }
    if (path === 'compare') {
      const { modelSlugs, workload } = compareRequestSchema.parse(await parseJsonBody(request));
      if (modelSlugs.length > auth.compareModels) {
        throw new IntelligenceError(
          403,
          'PLAN_LIMIT_REACHED',
          `Your plan compares up to ${auth.compareModels} models at once.`
        );
      }
      const sets = await getModelRateSetsForCalculation(modelSlugs, { at: workload.at });
      const missing = modelSlugs.filter((slug) => !sets.some((s) => s.modelSlug === slug));
      if (missing.length > 0) {
        throw new IntelligenceError(
          404,
          'MODEL_NOT_FOUND',
          `Public model(s) not found: ${missing.join(', ')}`
        );
      }
      return withRateHeaders(jsonOk(compareModels(workload, sets)), auth);
    }
    throw new IntelligenceError(404, 'NOT_FOUND', `Unknown API endpoint: POST /api/v1/${path}`);
  } catch (err) {
    return jsonError(err);
  }
}
