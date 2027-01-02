import { z } from 'zod';
import { jsonError, jsonOk, parseJsonBody, requireAdminApi } from '@/lib/intelligence/http';
import { dispatchPriceAlerts } from '@/lib/billing/alerts';

export const dynamic = 'force-dynamic';

const dispatchSchema = z
  .object({
    priceVersionId: z.coerce.number().int().positive(),
    previousAmount: z.string().trim().max(64).nullable().optional()
  })
  .strict();

export async function POST(request: Request) {
  try {
    await requireAdminApi();
    const body = dispatchSchema.parse(await parseJsonBody(request));
    const result = await dispatchPriceAlerts({
      priceVersionId: body.priceVersionId,
      previousAmount: body.previousAmount ?? null
    });
    return jsonOk(result);
  } catch (err) {
    return jsonError(err);
  }
}
