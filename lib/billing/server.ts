import 'server-only';
import { and, count, eq, gte } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import {
  apiUsage,
  costBudgets,
  csvExportLogs,
  dataFeedback,
  plans,
  priceMonitors,
  savedCalculations,
  teams
} from '@/lib/db/schema';
import { getUser, getUserWithTeam } from '@/lib/db/queries';
import {
  PLAN_ENTITLEMENTS,
  tierFromPlanName,
  type PlanEntitlements,
  type PlanTier
} from './entitlements';

export type PlanContext = {
  userId: number | null;
  teamId: number | null;
  teamRole: string | null;
  tier: PlanTier;
  planName: string | null;
  subscriptionStatus: string | null;
  entitlements: PlanEntitlements;
};

export type UsageSummary = {
  savedCalculations: number;
  priceMonitors: number;
  budgets: number;
  csvExportsThisMonth: number;
  apiRequestsThisMonth: number;
  feedbackCount: number;
};

export function currentPeriod(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

const FREE_CONTEXT: PlanContext = {
  userId: null,
  teamId: null,
  teamRole: null,
  tier: 'free',
  planName: null,
  subscriptionStatus: null,
  entitlements: PLAN_ENTITLEMENTS.free
};

export async function getPlanContextForTeam(teamId: number): Promise<PlanContext> {
  const [row] = await db
    .select({
      teamId: teams.id,
      planName: teams.planName,
      subscriptionStatus: teams.subscriptionStatus,
      planRowName: plans.name
    })
    .from(teams)
    .leftJoin(plans, eq(plans.id, teams.planId))
    .where(eq(teams.id, teamId))
    .limit(1);

  if (!row) return { ...FREE_CONTEXT };

  const active =
    row.subscriptionStatus === 'active' || row.subscriptionStatus === 'trialing';
  const tier: PlanTier = active
    ? tierFromPlanName(row.planRowName ?? row.planName)
    : 'free';
  const entitlements = PLAN_ENTITLEMENTS[tier];
  return {
    userId: null,
    teamId: row.teamId,
    teamRole: null,
    tier,
    planName: active ? (row.planRowName ?? row.planName ?? null) : null,
    subscriptionStatus: row.subscriptionStatus ?? null,
    entitlements
  };
}

export async function getCurrentPlanContext(): Promise<PlanContext> {
  const user = await getUser();
  if (!user) return { ...FREE_CONTEXT };
  const membership = await getUserWithTeam(user.id);
  if (!membership?.teamId) {
    return {
      ...FREE_CONTEXT,
      userId: user.id,
      tier: 'free',
      entitlements: PLAN_ENTITLEMENTS.free
    };
  }
  const ctx = await getPlanContextForTeam(membership.teamId);
  return {
    ...ctx,
    userId: user.id,
    teamRole: membership.teamRole ?? null
  };
}

export async function getUsageSummary(teamId: number): Promise<UsageSummary> {
  const period = currentPeriod();
  const [saved, monitors, budgets, exports, apiRequests] = await Promise.all([
    db
      .select({ value: count() })
      .from(savedCalculations)
      .where(eq(savedCalculations.teamId, teamId)),
    db
      .select({ value: count() })
      .from(priceMonitors)
      .where(eq(priceMonitors.teamId, teamId)),
    db
      .select({ value: count() })
      .from(costBudgets)
      .where(eq(costBudgets.teamId, teamId)),
    db
      .select({ value: count() })
      .from(csvExportLogs)
      .where(
        and(
          eq(csvExportLogs.teamId, teamId),
          gte(csvExportLogs.createdAt, monthStart())
        )
      ),
    db
      .select({ value: apiUsage.requestCount })
      .from(apiUsage)
      .where(and(eq(apiUsage.teamId, teamId), eq(apiUsage.period, period)))
  ]);

  const feedback = await db
    .select({ value: count() })
    .from(dataFeedback)
    .where(eq(dataFeedback.teamId, teamId));

  return {
    savedCalculations: saved[0]?.value ?? 0,
    priceMonitors: monitors[0]?.value ?? 0,
    budgets: budgets[0]?.value ?? 0,
    csvExportsThisMonth: exports[0]?.value ?? 0,
    apiRequestsThisMonth: apiRequests[0]?.value ?? 0,
    feedbackCount: feedback[0]?.value ?? 0
  };
}

export function historyCutoff(days: number | null, now = new Date()): Date | null {
  if (days === null) return null;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export async function getCurrentEntitlements(): Promise<PlanEntitlements> {
  return (await getCurrentPlanContext()).entitlements;
}

export async function getPublicHistorySince(): Promise<Date | null> {
  const ctx = await getCurrentPlanContext();
  return historyCutoff(ctx.entitlements.historyDays);
}
