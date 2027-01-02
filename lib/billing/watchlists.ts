import 'server-only';
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/drizzle';
import {
  ActivityType,
  activityLogs,
  notificationDeliveries,
  priceAlertEvents,
  priceMonitors
} from '@/lib/db/schema';
import { aiModels } from '@/lib/db/intelligence-schema';
import { getUser, getUserWithTeam } from '@/lib/db/queries';
import { IntelligenceError } from '@/lib/intelligence/service';
import { parseId } from '@/lib/intelligence/http';
import { slugSchema } from '@/lib/intelligence/validation';
import { RATE_TYPES } from '@/lib/pricing/domain';
import { getPlanContextForTeam } from './server';
import { cancelPendingDeliveriesForMonitor } from './alerts';

type MonitorRow = typeof priceMonitors.$inferSelect;

export type WatchlistItem = {
  id: number;
  modelSlug: string;
  rateType: string | null;
  active: boolean;
  emailEnabled: boolean;
  lastAlertedAt: string | null;
  createdAt: string;
};

export type WatchlistResponse = {
  id: number;
  teamId: number;
  name: string;
  plan: {
    tier: string;
    priceAlerts: boolean;
    priceMonitorsLimit: number;
  };
  items: WatchlistItem[];
};

export const createWatchlistItemSchema = z
  .object({
    modelSlug: slugSchema,
    rateType: z.enum(RATE_TYPES).nullable().optional(),
    emailEnabled: z.boolean().optional()
  })
  .strict();

export const patchWatchlistItemSchema = z
  .object({
    active: z.boolean().optional(),
    emailEnabled: z.boolean().optional()
  })
  .strict()
  .refine((value) => value.active !== undefined || value.emailEnabled !== undefined, {
    message: 'Provide at least one of active or emailEnabled'
  });

export function serializeMonitor(row: MonitorRow): WatchlistItem {
  return {
    id: row.id,
    modelSlug: row.modelSlug,
    rateType: row.rateType,
    active: row.active,
    emailEnabled: row.emailEnabled,
    lastAlertedAt: row.lastAlertedAt ? row.lastAlertedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString()
  };
}

/**
 * Watchlists are stored as team-scoped `price_monitors` rows (the existing
 * subscription model). A watchlist resource id therefore equals the caller's
 * team id; no separate watchlist table is required. Subscriptions never create
 * collection jobs — collection schedules are shared per provider source.
 */
export async function requireWatchlistContext() {
  const user = await getUser();
  if (!user) {
    throw new IntelligenceError(401, 'UNAUTHENTICATED', 'Authentication required.');
  }
  const membership = await getUserWithTeam(user.id);
  if (!membership?.teamId) {
    throw new IntelligenceError(403, 'FORBIDDEN', 'A team membership is required.');
  }
  return {
    userId: user.id,
    platformRole: user.platformRole,
    teamId: membership.teamId,
    teamRole: membership.teamRole ?? 'member'
  };
}

export function assertWatchlistAccess(
  context: { teamId: number },
  rawWatchlistId: string
): number {
  const id = parseId(rawWatchlistId);
  if (id !== context.teamId) {
    throw new IntelligenceError(404, 'WATCHLIST_NOT_FOUND', 'Watchlist not found.');
  }
  return id;
}

export async function parseEmptyWatchlistBody(request: Request): Promise<void> {
  const text = await request.text();
  if (!text.trim()) return;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new IntelligenceError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length > 0) {
    throw new IntelligenceError(
      400,
      'VALIDATION_ERROR',
      'A watchlist is the implicit team subscription list; request body must be empty.'
    );
  }
}

export async function getWatchlistForTeam(teamId: number): Promise<WatchlistResponse> {
  const [plan, rows] = await Promise.all([
    getPlanContextForTeam(teamId),
    db
      .select()
      .from(priceMonitors)
      .where(eq(priceMonitors.teamId, teamId))
      .orderBy(desc(priceMonitors.id))
      .limit(500)
  ]);
  return {
    id: teamId,
    teamId,
    name: 'Default watchlist',
    plan: {
      tier: plan.tier,
      priceAlerts: plan.entitlements.priceAlerts,
      priceMonitorsLimit: plan.entitlements.priceMonitors
    },
    items: rows.map(serializeMonitor)
  };
}

async function logMonitorActivity(teamId: number, userId: number) {
  try {
    await db.insert(activityLogs).values({
      teamId,
      userId,
      action: ActivityType.CREATE_MONITOR,
      ipAddress: ''
    });
  } catch (err) {
    console.error('[watchlists] activity log failed:', err);
  }
}

export async function createWatchlistItem(
  teamId: number,
  userId: number,
  raw: unknown
): Promise<WatchlistItem> {
  const input = createWatchlistItemSchema.parse(raw);
  const plan = await getPlanContextForTeam(teamId);
  const limit = plan.entitlements.priceMonitors;
  if (limit <= 0) {
    throw new IntelligenceError(
      403,
      'PLAN_LIMIT_REACHED',
      'Watchlists require an active Plus or Pro subscription.'
    );
  }
  const [usage] = await db
    .select({ value: count() })
    .from(priceMonitors)
    .where(eq(priceMonitors.teamId, teamId));
  if (Number(usage?.value ?? 0) >= limit) {
    throw new IntelligenceError(
      403,
      'PLAN_LIMIT_REACHED',
      `Watchlist limit reached for your plan (${limit}).`
    );
  }

  const [model] = await db
    .select({ id: aiModels.id })
    .from(aiModels)
    .where(eq(aiModels.slug, input.modelSlug))
    .limit(1);
  if (!model) {
    throw new IntelligenceError(404, 'MODEL_NOT_FOUND', `Model "${input.modelSlug}" not found.`);
  }

  const rateType = input.rateType ?? null;
  const [duplicate] = await db
    .select({ id: priceMonitors.id })
    .from(priceMonitors)
    .where(
      and(
        eq(priceMonitors.teamId, teamId),
        eq(priceMonitors.modelSlug, input.modelSlug),
        rateType ? eq(priceMonitors.rateType, rateType) : isNull(priceMonitors.rateType)
      )
    )
    .limit(1);
  if (duplicate) {
    throw new IntelligenceError(
      409,
      'MONITOR_EXISTS',
      'This model is already in the watchlist.'
    );
  }

  // Email alerts are a paid entitlement; plans without alerts default the
  // preference off rather than rejecting the whole subscription.
  const emailEnabled = (input.emailEnabled ?? true) && plan.entitlements.priceAlerts;
  const [inserted] = await db
    .insert(priceMonitors)
    .values({
      teamId,
      userId,
      modelSlug: input.modelSlug,
      rateType,
      emailEnabled
    })
    .returning();
  await logMonitorActivity(teamId, userId);
  return serializeMonitor(inserted);
}

export async function applyMonitorPreferenceChanges(
  teamId: number,
  monitorId: number,
  patch: { active?: boolean; emailEnabled?: boolean }
): Promise<MonitorRow | null> {
  const [row] = await db
    .select()
    .from(priceMonitors)
    .where(and(eq(priceMonitors.id, monitorId), eq(priceMonitors.teamId, teamId)))
    .limit(1);
  if (!row) return null;

  const nextActive = patch.active ?? row.active;
  const nextEmailEnabled = patch.emailEnabled ?? row.emailEnabled;
  if (nextActive === row.active && nextEmailEnabled === row.emailEnabled) return row;

  const [updated] = await db
    .update(priceMonitors)
    .set({ active: nextActive, emailEnabled: nextEmailEnabled })
    .where(and(eq(priceMonitors.id, monitorId), eq(priceMonitors.teamId, teamId)))
    .returning();
  if (!updated) return null;

  if (row.active && !nextActive) {
    await cancelPendingDeliveriesForMonitor(monitorId, 'MONITOR_INACTIVE');
  } else if (row.emailEnabled && !nextEmailEnabled) {
    await cancelPendingDeliveriesForMonitor(monitorId, 'EMAIL_DISABLED');
  }
  return updated;
}

export async function updateWatchlistItem(
  teamId: number,
  rawItemId: string,
  raw: unknown
): Promise<WatchlistItem> {
  const itemId = parseId(rawItemId);
  const patch = patchWatchlistItemSchema.parse(raw);
  const plan = await getPlanContextForTeam(teamId);
  if (patch.emailEnabled === true && !plan.entitlements.priceAlerts) {
    throw new IntelligenceError(
      403,
      'PLAN_LIMIT_REACHED',
      'Email price alerts are not included in your plan.'
    );
  }
  const updated = await applyMonitorPreferenceChanges(teamId, itemId, patch);
  if (!updated) {
    throw new IntelligenceError(404, 'ITEM_NOT_FOUND', 'Watchlist item not found.');
  }
  return serializeMonitor(updated);
}

/**
 * Delete a monitor while preserving alert history. Historical alert events keep
 * their audit rows but have `monitor_id` cleared before the monitor row is
 * removed (the FK has no cascade), and pending deliveries are skipped.
 */
export async function deleteMonitorForTeam(teamId: number, monitorId: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [monitor] = await tx
      .select({ id: priceMonitors.id })
      .from(priceMonitors)
      .where(and(eq(priceMonitors.id, monitorId), eq(priceMonitors.teamId, teamId)))
      .limit(1);
    if (!monitor) return false;

    const events = await tx
      .select({ id: priceAlertEvents.id })
      .from(priceAlertEvents)
      .where(eq(priceAlertEvents.monitorId, monitorId));
    if (events.length > 0) {
      const eventIds = events.map((row) => row.id);
      await tx
        .update(notificationDeliveries)
        .set({ status: 'skipped', lastError: 'MONITOR_DELETED', updatedAt: new Date() })
        .where(
          and(
            eq(notificationDeliveries.channel, 'email'),
            inArray(notificationDeliveries.status, ['queued', 'failed']),
            inArray(notificationDeliveries.eventId, eventIds)
          )
        );
      await tx
        .update(priceAlertEvents)
        .set({ monitorId: null })
        .where(eq(priceAlertEvents.monitorId, monitorId));
    }
    await tx
      .delete(priceMonitors)
      .where(and(eq(priceMonitors.id, monitorId), eq(priceMonitors.teamId, teamId)));
    return true;
  });
}

export async function deleteWatchlistItem(
  teamId: number,
  rawItemId: string
): Promise<{ itemId: number; removed: true }> {
  const itemId = parseId(rawItemId);
  const removed = await deleteMonitorForTeam(teamId, itemId);
  if (!removed) {
    throw new IntelligenceError(404, 'ITEM_NOT_FOUND', 'Watchlist item not found.');
  }
  return { itemId, removed: true };
}
