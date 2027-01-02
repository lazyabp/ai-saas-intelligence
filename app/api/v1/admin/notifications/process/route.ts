import { z } from 'zod';
import { jsonError, jsonOk, requireAdminApi } from '@/lib/intelligence/http';
import { IntelligenceError } from '@/lib/intelligence/service';
import { processNotificationDeliveries } from '@/lib/billing/alerts';

export const dynamic = 'force-dynamic';

const processSchema = z
  .object({
    includeFailed: z.boolean().optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
    maxAttempts: z.coerce.number().int().min(1).max(10).optional(),
    eventIds: z.array(z.coerce.number().int().positive()).max(200).optional(),
    deliveryIds: z.array(z.coerce.number().int().positive()).max(200).optional()
  })
  .strict();

async function parseOptionalBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text.trim()) return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new IntelligenceError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new IntelligenceError(400, 'INVALID_JSON', 'Request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}

export async function POST(request: Request) {
  try {
    await requireAdminApi();
    const body = processSchema.parse(await parseOptionalBody(request));
    const summary = await processNotificationDeliveries({
      includeFailed: body.includeFailed,
      limit: body.limit,
      maxAttempts: body.maxAttempts,
      eventIds: body.eventIds,
      deliveryIds: body.deliveryIds
    });
    return jsonOk(summary);
  } catch (err) {
    return jsonError(err);
  }
}
