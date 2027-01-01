import 'server-only';
import { and, eq, isNull, or } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { priceAlertEvents, priceMonitors, teamMembers, users } from '@/lib/db/schema';
import { aiModels, aiPriceVersions, aiSuppliers } from '@/lib/db/intelligence-schema';
import { getPlanContextForTeam } from './server';
import { appUrl, notifyUser } from '@/lib/email/service';

type TeamAlertState = { allowed: boolean; shared: boolean };

export async function dispatchPriceAlerts(input: {
  priceVersionId: number;
  previousAmount?: string | null;
}): Promise<void> {
  try {
    const [price] = await db
      .select({
        id: aiPriceVersions.id,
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

    if (!price || price.publicationStatus !== 'published' || price.verificationStatus !== 'verified') {
      return;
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
    if (monitors.length === 0) return;

    const planCache = new Map<number, TeamAlertState>();
    const teamUsersCache = new Map<number, number[]>();
    const summary = `${price.modelName} (${price.modelSlug}) ${price.rateType}${
      input.previousAmount ? `: ${input.previousAmount} →` : ':'
    } ${price.amount} ${price.currency} / ${price.unitQuantity} ${price.billingUnit}`;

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

      await db.insert(priceAlertEvents).values({
        teamId: monitor.teamId,
        userId: monitor.userId,
        monitorId: monitor.id,
        priceVersionId: price.id,
        modelSlug: price.modelSlug,
        rateType: price.rateType,
        summary
      });
      await db
        .update(priceMonitors)
        .set({ lastAlertedAt: new Date() })
        .where(eq(priceMonitors.id, monitor.id));

      if (!monitor.emailEnabled) continue;

      const recipients = new Set<number>([monitor.userId]);
      if (plan.shared) {
        let teamUsers = teamUsersCache.get(monitor.teamId);
        if (!teamUsers) {
          const owners = await db
            .select({ userId: teamMembers.userId })
            .from(teamMembers)
            .innerJoin(users, eq(users.id, teamMembers.userId))
            .where(and(eq(teamMembers.teamId, monitor.teamId), eq(teamMembers.role, 'owner'), isNull(users.deletedAt)));
          teamUsers = owners.map((r) => r.userId);
          teamUsersCache.set(monitor.teamId, teamUsers);
        }
        for (const id of teamUsers) recipients.add(id);
      }

      const variables = {
        modelName: price.modelName,
        providerName: price.providerName,
        modelSlug: price.modelSlug,
        rateType: price.rateType,
        oldAmount: input.previousAmount ?? '—',
        newAmount: `${price.amount} ${price.currency}`,
        currency: price.currency,
        unit: `${price.unitQuantity} ${price.billingUnit}`,
        sourceUrl: price.sourceUrl,
        effectiveFrom: price.effectiveFrom.toISOString().slice(0, 10),
        alertsUrl: appUrl('/dashboard/alerts')
      };
      await Promise.all(
        [...recipients].map((userId) =>
          notifyUser(userId, 'price_alert', variables).catch(() => undefined)
        )
      );
    }
  } catch (err) {
    console.error('[alerts] dispatchPriceAlerts failed:', err);
  }
}
