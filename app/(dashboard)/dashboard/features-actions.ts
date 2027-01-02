'use server';

import crypto from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import {
  ActivityType,
  activityLogs,
  apiKeys,
  costBudgets,
  dataFeedback,
  priceMonitors,
  savedCalculations
} from '@/lib/db/schema';
import { aiModels } from '@/lib/db/intelligence-schema';
import { getCurrentPlanContext, getUsageSummary } from '@/lib/billing/server';
import {
  applyMonitorPreferenceChanges,
  deleteMonitorForTeam
} from '@/lib/billing/watchlists';
import { parseCsv } from '@/lib/billing/csv';
import { workloadSchema } from '@/lib/pricing/domain';
import { getServerT } from '@/lib/i18n-server';

type ActionState = {
  error?: string;
  success?: string;
  token?: string;
  keyName?: string;
};

async function logTeamActivity(
  teamId: number,
  userId: number,
  type: ActivityType
) {
  try {
    await db.insert(activityLogs).values({
      teamId,
      userId,
      action: type,
      ipAddress: ''
    });
  } catch (err) {
    console.error('[features] activity log failed:', err);
  }
}

export async function saveCalculationAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const t = await getServerT();
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return { error: t('features.loginRequired') };

  const name = String(formData.get('name') ?? '').trim();
  const modelSlug = String(formData.get('modelSlug') ?? '').trim();
  if (!name || name.length > 120) return { error: t('features.nameRequired') };
  if (!modelSlug) return { error: t('features.modelRequired') };

  let workloadRaw: unknown;
  try {
    workloadRaw = JSON.parse(String(formData.get('workload') ?? '{}'));
  } catch {
    return { error: t('features.invalidWorkload') };
  }
  const parsedWorkload = workloadSchema.safeParse(workloadRaw);
  if (!parsedWorkload.success) return { error: t('features.invalidWorkload') };

  const usage = await getUsageSummary(plan.teamId);
  const limit = plan.entitlements.savedCalculations;
  if (limit !== null && usage.savedCalculations >= limit) {
    return {
      error: t('features.savedLimitReached').replace('{limit}', String(limit))
    };
  }

  await db.insert(savedCalculations).values({
    teamId: plan.teamId,
    userId: plan.userId,
    name,
    modelSlug,
    workload: parsedWorkload.data
  });
  await logTeamActivity(plan.teamId, plan.userId, ActivityType.SAVE_CALCULATION);
  revalidatePath('/dashboard/scenarios');
  return { success: t('features.scenarioSaved') };
}

export async function deleteCalculationAction(formData: FormData): Promise<void> {
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return;
  const id = Number(formData.get('id'));
  if (!Number.isInteger(id)) return;
  await db
    .delete(savedCalculations)
    .where(
      and(eq(savedCalculations.id, id), eq(savedCalculations.teamId, plan.teamId))
    );
  revalidatePath('/dashboard/scenarios');
}

export async function createMonitorAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const t = await getServerT();
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return { error: t('features.loginRequired') };

  const modelSlug = String(formData.get('modelSlug') ?? '').trim();
  const rateTypeRaw = String(formData.get('rateType') ?? '').trim();
  const rateType = rateTypeRaw || null;
  if (!modelSlug) return { error: t('features.modelRequired') };

  const limit = plan.entitlements.priceMonitors;
  if (limit <= 0) return { error: t('features.upgradeForFeature') };
  const usage = await getUsageSummary(plan.teamId);
  if (usage.priceMonitors >= limit) {
    return {
      error: t('features.monitorLimitReached').replace('{limit}', String(limit))
    };
  }

  const duplicate = await db
    .select({ id: priceMonitors.id })
    .from(priceMonitors)
    .where(
      and(
        eq(priceMonitors.teamId, plan.teamId),
        eq(priceMonitors.modelSlug, modelSlug),
        rateType ? eq(priceMonitors.rateType, rateType) : isNull(priceMonitors.rateType)
      )
    )
    .limit(1);
  if (duplicate.length > 0) return { error: t('features.monitorExists') };

  await db.insert(priceMonitors).values({
    teamId: plan.teamId,
    userId: plan.userId,
    modelSlug,
    rateType
  });
  await logTeamActivity(plan.teamId, plan.userId, ActivityType.CREATE_MONITOR);
  revalidatePath('/dashboard/monitors');
  return { success: t('features.monitorCreated') };
}

export async function toggleMonitorActiveAction(formData: FormData): Promise<void> {
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return;
  const id = Number(formData.get('id'));
  if (!Number.isInteger(id)) return;
  const [row] = await db
    .select({ active: priceMonitors.active })
    .from(priceMonitors)
    .where(and(eq(priceMonitors.id, id), eq(priceMonitors.teamId, plan.teamId)))
    .limit(1);
  if (!row) return;
  await applyMonitorPreferenceChanges(plan.teamId, id, { active: !row.active });
  revalidatePath('/dashboard/monitors');
}

export async function toggleMonitorEmailAction(formData: FormData): Promise<void> {
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return;
  const id = Number(formData.get('id'));
  if (!Number.isInteger(id)) return;
  const [row] = await db
    .select({ emailEnabled: priceMonitors.emailEnabled })
    .from(priceMonitors)
    .where(and(eq(priceMonitors.id, id), eq(priceMonitors.teamId, plan.teamId)))
    .limit(1);
  if (!row) return;
  const nextEmailEnabled = !row.emailEnabled;
  // Enabling email alerts requires the priceAlerts entitlement (Free plans).
  if (nextEmailEnabled && !plan.entitlements.priceAlerts) return;
  await applyMonitorPreferenceChanges(plan.teamId, id, { emailEnabled: nextEmailEnabled });
  revalidatePath('/dashboard/monitors');
}

export async function deleteMonitorAction(formData: FormData): Promise<void> {
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return;
  const id = Number(formData.get('id'));
  if (!Number.isInteger(id)) return;
  await deleteMonitorForTeam(plan.teamId, id);
  revalidatePath('/dashboard/monitors');
}

export async function importScenariosAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const t = await getServerT();
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return { error: t('features.loginRequired') };
  if (!plan.entitlements.csvImport) return { error: t('features.upgradeForFeature') };

  const csv = String(formData.get('csv') ?? '');
  const rows = parseCsv(csv);
  if (rows.length === 0) return { error: t('features.csvEmpty') };
  const start = rows[0][0]?.trim().toLowerCase() === 'name' ? 1 : 0;
  const usage = await getUsageSummary(plan.teamId);
  const limit = plan.entitlements.savedCalculations;
  let imported = 0;
  let skipped = 0;

  for (const row of rows.slice(start)) {
    if (!row.length || !row[0]?.trim() || !row[1]?.trim()) {
      skipped += 1;
      continue;
    }
    if (limit !== null && usage.savedCalculations + imported >= limit) {
      skipped += 1;
      continue;
    }
    let conditions: Record<string, unknown> = {};
    if (row[9]) {
      try {
        const parsed: unknown = JSON.parse(row[9]);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          conditions = parsed as Record<string, unknown>;
        }
      } catch {
        conditions = {};
      }
    }
    const workload = workloadSchema.safeParse({
      monthlyRequests: row[2]?.trim() || '1000',
      inputTokens: row[3]?.trim() || '0',
      outputTokens: row[4]?.trim() || '0',
      cachedInputTokens: row[5]?.trim() || undefined,
      cacheWriteTokens: row[6]?.trim() || undefined,
      cacheHitRatio: row[7]?.trim() || undefined,
      request: row[8]?.trim() || '1',
      conditions
    });
    if (!workload.success) {
      skipped += 1;
      continue;
    }
    await db.insert(savedCalculations).values({
      teamId: plan.teamId,
      userId: plan.userId,
      name: row[0].trim().slice(0, 120),
      modelSlug: row[1].trim().slice(0, 180),
      workload: workload.data
    });
    imported += 1;
  }
  await logTeamActivity(plan.teamId, plan.userId, ActivityType.SAVE_CALCULATION);
  revalidatePath('/dashboard/scenarios');
  if (imported === 0) return { error: t('features.csvImportFailed') };
  return {
    success: `${t('features.csvImported').replace('{count}', String(imported))}${
      skipped > 0 ? ` (${t('features.csvRowsSkipped').replace('{count}', String(skipped))})` : ''
    }`
  };
}

export async function importMonitorsAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const t = await getServerT();
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return { error: t('features.loginRequired') };
  if (!plan.entitlements.csvImport) return { error: t('features.upgradeForFeature') };

  const csv = String(formData.get('csv') ?? '');
  const rows = parseCsv(csv);
  if (rows.length === 0) return { error: t('features.csvEmpty') };
  const start = rows[0][0]?.trim().toLowerCase() === 'model_slug' ? 1 : 0;
  const slugs = rows
    .slice(start)
    .map((r) => (r[0] ?? '').trim())
    .filter(Boolean);
  const known = new Set<string>();
  if (slugs.length > 0) {
    const models = await db
      .select({ slug: aiModels.slug })
      .from(aiModels);
    for (const m of models) known.add(m.slug);
  }
  const usage = await getUsageSummary(plan.teamId);
  const limit = plan.entitlements.priceMonitors;
  let imported = 0;
  let skipped = 0;

  for (const row of rows.slice(start)) {
    const slug = (row[0] ?? '').trim();
    if (!slug || !known.has(slug)) {
      skipped += 1;
      continue;
    }
    if (limit !== null && usage.priceMonitors + imported >= limit) {
      skipped += 1;
      continue;
    }
    const rateType = (row[1] ?? '').trim() || null;
    const duplicate = await db
      .select({ id: priceMonitors.id })
      .from(priceMonitors)
      .where(
        and(
          eq(priceMonitors.teamId, plan.teamId),
          eq(priceMonitors.modelSlug, slug),
          rateType ? eq(priceMonitors.rateType, rateType) : isNull(priceMonitors.rateType)
        )
      )
      .limit(1);
    if (duplicate.length > 0) {
      skipped += 1;
      continue;
    }
    await db.insert(priceMonitors).values({
      teamId: plan.teamId,
      userId: plan.userId,
      modelSlug: slug,
      rateType
    });
    imported += 1;
  }
  await logTeamActivity(plan.teamId, plan.userId, ActivityType.CREATE_MONITOR);
  revalidatePath('/dashboard/monitors');
  if (imported === 0) return { error: t('features.csvImportFailed') };
  return {
    success: `${t('features.csvImported').replace('{count}', String(imported))}${
      skipped > 0 ? ` (${t('features.csvRowsSkipped').replace('{count}', String(skipped))})` : ''
    }`
  };
}

export async function createBudgetAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const t = await getServerT();
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return { error: t('features.loginRequired') };

  const name = String(formData.get('name') ?? '').trim();
  const monthlyLimit = String(formData.get('monthlyLimit') ?? '').trim();
  const currencyRaw = String(formData.get('currency') ?? 'USD').trim().toUpperCase();
  const notes = String(formData.get('notes') ?? '').trim().slice(0, 1000);
  const modelSlug = String(formData.get('modelSlug') ?? '').trim().slice(0, 180) || null;

  if (!name || name.length > 120) return { error: t('features.nameRequired') };
  if (!/^\d+(?:\.\d{1,6})?$/.test(monthlyLimit)) return { error: t('features.invalidAmount') };
  if (!/^[A-Za-z]{3}$/.test(currencyRaw)) return { error: t('features.invalidCurrency') };

  const limit = plan.entitlements.budgets;
  if (limit === 0) return { error: t('features.upgradeForFeature') };
  const usage = await getUsageSummary(plan.teamId);
  if (limit !== null && usage.budgets >= limit) {
    return {
      error: t('features.budgetLimitReached').replace('{limit}', String(limit))
    };
  }

  await db.insert(costBudgets).values({
    teamId: plan.teamId,
    userId: plan.userId,
    name,
    currency: currencyRaw,
    monthlyLimit,
    notes: notes || null,
    modelSlug
  });
  await logTeamActivity(plan.teamId, plan.userId, ActivityType.CREATE_BUDGET);
  revalidatePath('/dashboard/budgets');
  return { success: t('features.budgetCreated') };
}

export async function deleteBudgetAction(formData: FormData): Promise<void> {
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return;
  const id = Number(formData.get('id'));
  if (!Number.isInteger(id)) return;
  await db
    .delete(costBudgets)
    .where(and(eq(costBudgets.id, id), eq(costBudgets.teamId, plan.teamId)));
  revalidatePath('/dashboard/budgets');
}

export async function createApiKeyAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const t = await getServerT();
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return { error: t('features.loginRequired') };
  if (plan.entitlements.apiRequestsPerMonth <= 0) {
    return { error: t('features.upgradeForFeature') };
  }
  const name = String(formData.get('name') ?? '').trim().slice(0, 100) || 'API key';
  const prefix = crypto.randomBytes(4).toString('hex');
  const secret = crypto.randomBytes(24).toString('hex');
  const token = `aipp_${prefix}_${secret}`;
  const keyHash = crypto.createHash('sha256').update(token).digest('hex');

  await db.insert(apiKeys).values({
    teamId: plan.teamId,
    userId: plan.userId,
    name,
    keyPrefix: prefix,
    keyHash
  });
  await logTeamActivity(plan.teamId, plan.userId, ActivityType.CREATE_API_KEY);
  revalidatePath('/dashboard/api');
  return { success: t('features.apiKeyCreated'), token, keyName: name };
}

export async function revokeApiKeyAction(formData: FormData): Promise<void> {
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return;
  const id = Number(formData.get('id'));
  if (!Number.isInteger(id)) return;
  await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(apiKeys.id, id),
        eq(apiKeys.teamId, plan.teamId),
        isNull(apiKeys.revokedAt)
      )
    );
  await logTeamActivity(plan.teamId, plan.userId, ActivityType.REVOKE_API_KEY);
  revalidatePath('/dashboard/api');
}

export async function submitFeedbackAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const t = await getServerT();
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) return { error: t('features.loginRequired') };
  const subject = String(formData.get('subject') ?? '').trim();
  const message = String(formData.get('message') ?? '').trim();
  if (!subject || subject.length > 200) return { error: t('features.nameRequired') };
  if (!message) return { error: t('features.messageRequired') };

  await db.insert(dataFeedback).values({
    teamId: plan.teamId,
    userId: plan.userId,
    subject,
    message,
    priority: plan.entitlements.prioritySupport ? 'high' : 'normal'
  });
  await logTeamActivity(plan.teamId, plan.userId, ActivityType.SUBMIT_FEEDBACK);
  revalidatePath('/dashboard/feedback');
  return { success: t('features.feedbackSubmitted') };
}
