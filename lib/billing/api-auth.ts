import 'server-only';
import crypto from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { apiKeys, apiUsage } from '@/lib/db/schema';
import { currentPeriod, getPlanContextForTeam } from './server';

export type ApiAuthSuccess = {
  ok: true;
  teamId: number;
  keyId: number;
  limit: number;
  used: number;
  remaining: number;
  compareModels: number;
};

export type ApiAuthFailure = {
  ok: false;
  status: number;
  code: string;
  message: string;
};

export async function authenticateApiRequest(
  request: Request
): Promise<ApiAuthSuccess | ApiAuthFailure> {
  const header = request.headers.get('authorization') ?? '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  const token = bearer || request.headers.get('x-api-key')?.trim() || '';
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Provide an API key via Authorization: Bearer <key> or X-API-Key.'
    };
  }
  const keyHash = crypto.createHash('sha256').update(token).digest('hex');
  const [key] = await db
    .select({
      id: apiKeys.id,
      teamId: apiKeys.teamId,
      revokedAt: apiKeys.revokedAt
    })
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, keyHash))
    .limit(1);
  if (!key || key.revokedAt) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_API_KEY',
      message: 'API key is invalid or revoked.'
    };
  }

  const plan = await getPlanContextForTeam(key.teamId);
  const limit = plan.entitlements.apiRequestsPerMonth;
  if (limit <= 0) {
    return {
      ok: false,
      status: 403,
      code: 'PLAN_LIMIT_REACHED',
      message: 'API access requires an active Pro subscription.'
    };
  }

  const period = currentPeriod();
  const [usage] = await db
    .insert(apiUsage)
    .values({ teamId: key.teamId, period, requestCount: 1 })
    .onConflictDoUpdate({
      target: [apiUsage.teamId, apiUsage.period],
      set: {
        requestCount: sql`${apiUsage.requestCount} + 1`,
        updatedAt: new Date()
      }
    })
    .returning({ requestCount: apiUsage.requestCount });

  await db
    .update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, key.id));

  const used = usage?.requestCount ?? 1;
  if (used > limit) {
    return {
      ok: false,
      status: 429,
      code: 'API_QUOTA_EXCEEDED',
      message: `Monthly API request limit reached (${limit}).`
    };
  }

  return {
    ok: true,
    teamId: key.teamId,
    keyId: key.id,
    limit,
    used,
    remaining: Math.max(0, limit - used),
    compareModels: plan.entitlements.compareModels
  };
}
