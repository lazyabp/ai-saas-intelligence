import 'server-only';
import { and, count, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import {
  notificationDeliveries,
  priceAlertEvents,
  priceMonitors,
  teamMembers,
  users
} from '@/lib/db/schema';
import { aiModels, aiPriceVersions, aiSuppliers } from '@/lib/db/intelligence-schema';
import { getPlanContextForTeam } from './server';
import { appUrl, notifyUser } from '@/lib/email/service';
import { Decimal } from '@/lib/pricing/decimal';

function normalizeDecimal(value: string): string {
  try {
    return Decimal.from(value).toString();
  } catch {
    return value;
  }
}

/** Maximum email delivery attempts before a delivery stays failed permanently. */
export const MAX_NOTIFICATION_ATTEMPTS = 3;
export const DEFAULT_PROCESS_LIMIT = 50;
export const MAX_PROCESS_LIMIT = 200;

type TeamAlertState = { allowed: boolean; shared: boolean };

export type NotificationDeliveryMode = 'inline' | 'queued';

export function notificationDeliveryMode(): NotificationDeliveryMode {
  const raw = (process.env.NOTIFICATION_DELIVERY_MODE ?? '').trim().toLowerCase();
  return raw === 'queued' ? 'queued' : 'inline';
}

export type DispatchPriceAlertsResult = {
  priceVersionId: number;
  status: 'dispatched' | 'skipped' | 'failed';
  reason?: string;
  monitorsMatched: number;
  monitorsEligible: number;
  eventsCreated: number;
  eventsExisting: number;
  deliveriesCreated: number;
  deliveriesExisting: number;
  deliverySummary?: DeliveryProcessSummary;
};

export type DeliveryProcessSummary = {
  attempted: number;
  sent: number;
  failed: number;
  skipped: number;
};

export type DeliveryProcessOptions = {
  eventIds?: number[];
  deliveryIds?: number[];
  includeFailed?: boolean;
  limit?: number;
  maxAttempts?: number;
};

type EventPriceContext = {
  priceVersionId: number;
  modelSlug: string;
  modelName: string;
  providerName: string;
  rateType: string | null;
  amount: string;
  currency: string;
  billingUnit: string;
  unitQuantity: string;
  sourceUrl: string;
  effectiveFrom: Date;
  parentAmount: string | null;
};

function clampLimit(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value)) return DEFAULT_PROCESS_LIMIT;
  return Math.min(Math.max(value, 1), MAX_PROCESS_LIMIT);
}

async function loadEventPriceContext(
  priceVersionId: number | null,
  cache: Map<number, EventPriceContext | null>
): Promise<EventPriceContext | null> {
  if (priceVersionId === null) return null;
  if (cache.has(priceVersionId)) return cache.get(priceVersionId) ?? null;
  const [row] = await db
    .select({
      id: aiPriceVersions.id,
      parentVersionId: aiPriceVersions.parentVersionId,
      modelSlug: aiModels.slug,
      modelName: aiModels.modelName,
      providerName: aiSuppliers.name,
      rateType: aiPriceVersions.rateType,
      amount: aiPriceVersions.amount,
      currency: aiPriceVersions.currency,
      billingUnit: aiPriceVersions.billingUnit,
      unitQuantity: aiPriceVersions.unitQuantity,
      sourceUrl: aiPriceVersions.sourceUrl,
      effectiveFrom: aiPriceVersions.effectiveFrom
    })
    .from(aiPriceVersions)
    .innerJoin(aiModels, eq(aiModels.id, aiPriceVersions.modelId))
    .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceVersions.supplierId))
    .where(eq(aiPriceVersions.id, priceVersionId))
    .limit(1);
  if (!row) {
    cache.set(priceVersionId, null);
    return null;
  }
  let parentAmount: string | null = null;
  if (row.parentVersionId !== null) {
    const [parent] = await db
      .select({ amount: aiPriceVersions.amount })
      .from(aiPriceVersions)
      .where(eq(aiPriceVersions.id, row.parentVersionId))
      .limit(1);
    parentAmount = parent ? String(parent.amount) : null;
  }
  const ctx: EventPriceContext = {
    priceVersionId: row.id,
    modelSlug: row.modelSlug,
    modelName: row.modelName,
    providerName: row.providerName,
    rateType: row.rateType,
    amount: String(row.amount),
    currency: row.currency,
    billingUnit: row.billingUnit,
    unitQuantity: String(row.unitQuantity),
    sourceUrl: row.sourceUrl,
    effectiveFrom: row.effectiveFrom,
    parentAmount
  };
  cache.set(priceVersionId, ctx);
  return ctx;
}

/**
 * Create durable alert events and delivery rows for a published, verified price
 * version. Idempotent: repeated calls for the same price version never create a
 * second event per monitor or a second delivery per event/channel/recipient.
 *
 * Notifications use the `notification_deliveries` table as a durable outbox.
 * In `inline` mode (default) queued email deliveries are attempted right away;
 * in `queued` mode only durable rows are created and `processNotificationDeliveries`
 * (or the admin retry endpoint) performs delivery later. Workers never hold
 * email provider secrets.
 */
export async function dispatchPriceAlerts(input: {
  priceVersionId: number;
  previousAmount?: string | null;
}): Promise<DispatchPriceAlertsResult> {
  const empty: DispatchPriceAlertsResult = {
    priceVersionId: input.priceVersionId,
    status: 'skipped',
    monitorsMatched: 0,
    monitorsEligible: 0,
    eventsCreated: 0,
    eventsExisting: 0,
    deliveriesCreated: 0,
    deliveriesExisting: 0
  };
  try {
    const [price] = await db
      .select({
        id: aiPriceVersions.id,
        parentVersionId: aiPriceVersions.parentVersionId,
        modelSlug: aiModels.slug,
        modelName: aiModels.modelName,
        providerName: aiSuppliers.name,
        rateType: aiPriceVersions.rateType,
        amount: aiPriceVersions.amount,
        currency: aiPriceVersions.currency,
        billingUnit: aiPriceVersions.billingUnit,
        unitQuantity: aiPriceVersions.unitQuantity,
        effectiveFrom: aiPriceVersions.effectiveFrom,
        sourceUrl: aiPriceVersions.sourceUrl,
        publicationStatus: aiPriceVersions.publicationStatus,
        verificationStatus: aiPriceVersions.verificationStatus
      })
      .from(aiPriceVersions)
      .innerJoin(aiModels, eq(aiModels.id, aiPriceVersions.modelId))
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceVersions.supplierId))
      .where(eq(aiPriceVersions.id, input.priceVersionId))
      .limit(1);

    if (!price) {
      return { ...empty, reason: 'PRICE_VERSION_NOT_FOUND' };
    }
    if (price.publicationStatus !== 'published' || price.verificationStatus !== 'verified') {
      return { ...empty, reason: 'NOT_PUBLISHED_OR_UNVERIFIED' };
    }

    let previousAmount = input.previousAmount ?? null;
    if (previousAmount === null && price.parentVersionId !== null) {
      const [parent] = await db
        .select({ amount: aiPriceVersions.amount })
        .from(aiPriceVersions)
        .where(eq(aiPriceVersions.id, price.parentVersionId))
        .limit(1);
      previousAmount = parent ? String(parent.amount) : null;
    }

    const monitors = await db
      .select()
      .from(priceMonitors)
      .where(
        and(
          eq(priceMonitors.modelSlug, price.modelSlug),
          eq(priceMonitors.active, true),
          or(isNull(priceMonitors.rateType), eq(priceMonitors.rateType, price.rateType))!
        )
      )
      .limit(1000);

    const result: DispatchPriceAlertsResult = {
      ...empty,
      status: 'dispatched',
      monitorsMatched: monitors.length
    };
    if (monitors.length === 0) return result;

    const planCache = new Map<number, TeamAlertState>();
    const teamUsersCache = new Map<number, number[]>();
    const summary = `${price.modelName} (${price.modelSlug}) ${price.rateType}${
      previousAmount ? `: ${normalizeDecimal(previousAmount)} →` : ':'
    } ${normalizeDecimal(price.amount)} ${price.currency} / ${normalizeDecimal(price.unitQuantity)} ${price.billingUnit}`;
    const touchedEventIds: number[] = [];
    const now = new Date();

    for (const monitor of monitors) {
      let plan = planCache.get(monitor.teamId);
      if (!plan) {
        const ctx = await getPlanContextForTeam(monitor.teamId);
        plan = {
          allowed: ctx.entitlements.priceAlerts,
          shared: ctx.entitlements.teamSharing
        };
        planCache.set(monitor.teamId, plan);
      }
      if (!plan.allowed) continue;
      result.monitorsEligible += 1;

      const insertedEvents = await db
        .insert(priceAlertEvents)
        .values({
          teamId: monitor.teamId,
          userId: monitor.userId,
          monitorId: monitor.id,
          priceVersionId: price.id,
          modelSlug: price.modelSlug,
          rateType: price.rateType,
          summary
        })
        .onConflictDoNothing()
        .returning({ id: priceAlertEvents.id });
      let eventId = insertedEvents[0]?.id ?? null;
      const eventCreated = eventId !== null;
      if (eventId === null) {
        const [existing] = await db
          .select({ id: priceAlertEvents.id })
          .from(priceAlertEvents)
          .where(
            and(
              eq(priceAlertEvents.priceVersionId, price.id),
              eq(priceAlertEvents.monitorId, monitor.id)
            )
          )
          .limit(1);
        eventId = existing?.id ?? null;
      }
      if (eventId === null) continue;
      touchedEventIds.push(eventId);
      if (eventCreated) {
        result.eventsCreated += 1;
        await db
          .update(priceMonitors)
          .set({ lastAlertedAt: now })
          .where(eq(priceMonitors.id, monitor.id));
      } else {
        result.eventsExisting += 1;
      }

      // In-app notification: the alert event itself is the in-app record. The
      // delivery row records it as delivered immediately (deduplicated).
      const inAppRows = await db
        .insert(notificationDeliveries)
        .values({
          eventId,
          channel: 'in_app',
          userId: monitor.userId,
          status: 'sent',
          attempts: 1,
          sentAt: now
        })
        .onConflictDoNothing()
        .returning({ id: notificationDeliveries.id });
      if (inAppRows.length > 0) result.deliveriesCreated += 1;
      else result.deliveriesExisting += 1;

      if (!monitor.emailEnabled) continue;

      const recipients = new Set<number>([monitor.userId]);
      if (plan.shared) {
        let teamUsers = teamUsersCache.get(monitor.teamId);
        if (!teamUsers) {
          const owners = await db
            .select({ userId: teamMembers.userId })
            .from(teamMembers)
            .innerJoin(users, eq(users.id, teamMembers.userId))
            .where(
              and(
                eq(teamMembers.teamId, monitor.teamId),
                eq(teamMembers.role, 'owner'),
                isNull(users.deletedAt)
              )
            );
          teamUsers = owners.map((r) => r.userId);
          teamUsersCache.set(monitor.teamId, teamUsers);
        }
        for (const id of teamUsers) recipients.add(id);
      }

      for (const userId of recipients) {
        const deliveryRows = await db
          .insert(notificationDeliveries)
          .values({
            eventId,
            channel: 'email',
            userId,
            status: 'queued'
          })
          .onConflictDoNothing()
          .returning({ id: notificationDeliveries.id });
        if (deliveryRows.length > 0) result.deliveriesCreated += 1;
        else result.deliveriesExisting += 1;
      }
    }

    if (touchedEventIds.length > 0 && notificationDeliveryMode() === 'inline') {
      result.deliverySummary = await processNotificationDeliveries({
        eventIds: touchedEventIds
      });
    }
    return result;
  } catch (err) {
    console.error('[alerts] dispatchPriceAlerts failed:', err);
    return {
      ...empty,
      status: 'failed',
      reason: err instanceof Error ? err.message : String(err)
    };
  }
}

/**
 * Process queued (and optionally failed, retryable) email deliveries through
 * the control-plane email service. Generic auth/billing emails are untouched;
 * price alerts bypass the 60-second content duplicate suppression because
 * deduplication is enforced per delivery row.
 */
export async function processNotificationDeliveries(
  options: DeliveryProcessOptions = {}
): Promise<DeliveryProcessSummary> {
  const summary: DeliveryProcessSummary = { attempted: 0, sent: 0, failed: 0, skipped: 0 };
  const limit = clampLimit(options.limit);
  const maxAttempts =
    options.maxAttempts !== undefined &&
    Number.isInteger(options.maxAttempts) &&
    options.maxAttempts > 0
      ? options.maxAttempts
      : MAX_NOTIFICATION_ATTEMPTS;

  if (options.eventIds && options.eventIds.length === 0) return summary;
  if (options.deliveryIds && options.deliveryIds.length === 0) return summary;

  const conditions = [
    eq(notificationDeliveries.channel, 'email'),
    sql`${notificationDeliveries.attempts} < ${maxAttempts}`
  ];
  if (options.deliveryIds && options.deliveryIds.length > 0) {
    conditions.push(inArray(notificationDeliveries.id, options.deliveryIds));
  }
  if (options.eventIds && options.eventIds.length > 0) {
    conditions.push(inArray(notificationDeliveries.eventId, options.eventIds));
  }
  if (options.includeFailed) {
    conditions.push(inArray(notificationDeliveries.status, ['queued', 'failed']));
  } else {
    conditions.push(eq(notificationDeliveries.status, 'queued'));
  }

  const rows = await db
    .select()
    .from(notificationDeliveries)
    .where(and(...conditions))
    .orderBy(notificationDeliveries.id)
    .limit(limit);

  if (rows.length === 0) return summary;

  const priceCache = new Map<number, EventPriceContext | null>();
  const planCache = new Map<number, boolean>();

  for (const delivery of rows) {
    summary.attempted += 1;
    const now = new Date();

    const [eventRow] = await db
      .select({
        id: priceAlertEvents.id,
        teamId: priceAlertEvents.teamId,
        monitorId: priceAlertEvents.monitorId,
        priceVersionId: priceAlertEvents.priceVersionId,
        modelSlug: priceAlertEvents.modelSlug,
        rateType: priceAlertEvents.rateType,
        summary: priceAlertEvents.summary,
        monitorActive: priceMonitors.active,
        monitorEmailEnabled: priceMonitors.emailEnabled
      })
      .from(priceAlertEvents)
      .leftJoin(priceMonitors, eq(priceMonitors.id, priceAlertEvents.monitorId))
      .where(eq(priceAlertEvents.id, delivery.eventId))
      .limit(1);

    const mark = async (
      status: 'sent' | 'failed' | 'skipped',
      error: string | null,
      providerId: string | null = null
    ) => {
      await db
        .update(notificationDeliveries)
        .set({
          status,
          attempts: sql`${notificationDeliveries.attempts} + 1`,
          providerId,
          lastError: error ? error.slice(0, 1000) : null,
          sentAt: status === 'sent' ? now : null,
          updatedAt: now
        })
        .where(eq(notificationDeliveries.id, delivery.id));
      if (status === 'sent') summary.sent += 1;
      else if (status === 'failed') summary.failed += 1;
      else summary.skipped += 1;
    };

    if (!eventRow) {
      await mark('skipped', 'EVENT_NOT_FOUND');
      continue;
    }
    if (eventRow.monitorId === null || eventRow.monitorActive === null) {
      await mark('skipped', 'MONITOR_DELETED');
      continue;
    }
    if (!eventRow.monitorActive) {
      await mark('skipped', 'MONITOR_INACTIVE');
      continue;
    }
    if (!eventRow.monitorEmailEnabled) {
      await mark('skipped', 'EMAIL_DISABLED');
      continue;
    }
    if (delivery.userId === null) {
      await mark('skipped', 'USER_MISSING');
      continue;
    }

    let planAllowed = planCache.get(eventRow.teamId);
    if (planAllowed === undefined) {
      const ctx = await getPlanContextForTeam(eventRow.teamId);
      planAllowed = ctx.entitlements.priceAlerts;
      planCache.set(eventRow.teamId, planAllowed);
    }
    if (!planAllowed) {
      await mark('skipped', 'PLAN_NO_ALERTS');
      continue;
    }

    const price = await loadEventPriceContext(eventRow.priceVersionId, priceCache);
    if (!price) {
      await mark('skipped', 'PRICE_VERSION_MISSING');
      continue;
    }

    const variables = {
      modelName: price.modelName,
      providerName: price.providerName,
      modelSlug: price.modelSlug,
      rateType: price.rateType ?? eventRow.rateType ?? '',
      oldAmount: price.parentAmount ? normalizeDecimal(price.parentAmount) : '—',
      newAmount: `${normalizeDecimal(price.amount)} ${price.currency}`,
      currency: price.currency,
      unit: `${normalizeDecimal(price.unitQuantity)} ${price.billingUnit}`,
      sourceUrl: price.sourceUrl,
      effectiveFrom: price.effectiveFrom.toISOString().slice(0, 10),
      alertsUrl: appUrl('/dashboard/alerts')
    };

    let result;
    try {
      result = await notifyUser(delivery.userId, 'price_alert', variables, undefined, {
        allowDuplicate: true
      });
    } catch (err) {
      result = {
        ok: false,
        status: 'failed' as const,
        error: err instanceof Error ? err.message : String(err)
      };
    }
    if (result.status === 'sent') {
      await mark('sent', null, result.providerId ?? null);
    } else if (result.status === 'skipped') {
      await mark('skipped', result.error ?? 'SKIPPED');
    } else {
      await mark('failed', result.error ?? 'DELIVERY_FAILED');
    }
  }

  return summary;
}

/** Mark pending email deliveries for a monitor as skipped (deactivated/deleted/toggled). */
export async function cancelPendingDeliveriesForMonitor(
  monitorId: number,
  reason: 'MONITOR_INACTIVE' | 'MONITOR_DELETED' | 'EMAIL_DISABLED'
): Promise<number> {
  const eventIds = await db
    .select({ id: priceAlertEvents.id })
    .from(priceAlertEvents)
    .where(eq(priceAlertEvents.monitorId, monitorId));
  if (eventIds.length === 0) return 0;
  const updated = await db
    .update(notificationDeliveries)
    .set({
      status: 'skipped',
      lastError: reason,
      updatedAt: new Date()
    })
    .where(
      and(
        eq(notificationDeliveries.channel, 'email'),
        inArray(notificationDeliveries.status, ['queued', 'failed']),
        inArray(
          notificationDeliveries.eventId,
          eventIds.map((row) => row.id)
        )
      )
    )
    .returning({ id: notificationDeliveries.id });
  return updated.length;
}

export type NotificationDeliveryStats = {
  total: number;
  queued: number;
  sent: number;
  failed: number;
  skipped: number;
  email: { total: number; queued: number; sent: number; failed: number; skipped: number };
  inApp: { total: number; queued: number; sent: number; failed: number; skipped: number };
  deliverySuccessRate: number | null;
};

function emptyChannelStats() {
  return { total: 0, queued: 0, sent: 0, failed: 0, skipped: 0 };
}

/** Aggregate delivery status metrics for monitoring/observability. */
export async function getNotificationDeliveryStats(): Promise<NotificationDeliveryStats> {
  const rows = await db
    .select({
      channel: notificationDeliveries.channel,
      status: notificationDeliveries.status,
      value: count()
    })
    .from(notificationDeliveries)
    .groupBy(notificationDeliveries.channel, notificationDeliveries.status);

  const stats: NotificationDeliveryStats = {
    total: 0,
    queued: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    email: emptyChannelStats(),
    inApp: emptyChannelStats(),
    deliverySuccessRate: null
  };

  for (const row of rows) {
    const value = Number(row.value);
    stats.total += value;
    const status = row.status as 'queued' | 'sent' | 'failed' | 'skipped';
    if (status in stats && (status === 'queued' || status === 'sent' || status === 'failed' || status === 'skipped')) {
      stats[status] += value;
    }
    const bucket = row.channel === 'email' ? stats.email : row.channel === 'in_app' ? stats.inApp : null;
    if (bucket) {
      bucket.total += value;
      if (status === 'queued' || status === 'sent' || status === 'failed' || status === 'skipped') {
        bucket[status] += value;
      }
    }
  }

  const terminal = stats.email.sent + stats.email.failed;
  stats.deliverySuccessRate = terminal > 0 ? Math.round((stats.email.sent / terminal) * 10000) / 10000 : null;
  return stats;
}

export async function listNotificationDeliveries(options: {
  status?: string;
  channel?: string;
  eventId?: number;
  limit?: number;
} = {}) {
  const limit = clampLimit(options.limit);
  const conditions = [];
  if (options.status && ['queued', 'sent', 'failed', 'skipped'].includes(options.status)) {
    conditions.push(eq(notificationDeliveries.status, options.status));
  }
  if (options.channel && ['email', 'in_app'].includes(options.channel)) {
    conditions.push(eq(notificationDeliveries.channel, options.channel));
  }
  if (options.eventId !== undefined) {
    conditions.push(eq(notificationDeliveries.eventId, options.eventId));
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const rows = await db
    .select()
    .from(notificationDeliveries)
    .where(where)
    .orderBy(sql`${notificationDeliveries.id} DESC`)
    .limit(limit);
  return rows;
}
