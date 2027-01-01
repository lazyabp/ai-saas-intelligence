import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import {
  ActivityType,
  activityLogs,
  costBudgets,
  csvExportLogs,
  priceMonitors,
  savedCalculations
} from '@/lib/db/schema';
import { aiModels, aiPriceVersions, aiSuppliers } from '@/lib/db/intelligence-schema';
import { getCurrentPlanContext, getUsageSummary } from '@/lib/billing/server';
import { toCsv } from '@/lib/billing/csv';
import { PUBLIC_VERIFICATION_STATUSES } from '@/lib/intelligence/validation';

export const dynamic = 'force-dynamic';

const KINDS = ['scenarios', 'monitors', 'budgets', 'history'] as const;
type ExportKind = (typeof KINDS)[number];

function errorResponse(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status });
}

function readWorkload(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ kind: string }> }
) {
  const { kind } = await context.params;
  if (!KINDS.includes(kind as ExportKind)) {
    return errorResponse(404, 'NOT_FOUND', `Unknown export kind: ${kind}`);
  }
  const plan = await getCurrentPlanContext();
  if (!plan.userId || !plan.teamId) {
    return errorResponse(401, 'UNAUTHENTICATED', 'Sign in to export data.');
  }
  const exportKind = kind as ExportKind;

  if (exportKind === 'history' && !plan.entitlements.historyExport) {
    return errorResponse(
      403,
      'PLAN_LIMIT_REACHED',
      'Bulk historical data export is available on the Pro plan.'
    );
  }

  const exportLimit = plan.entitlements.csvExportsPerMonth;
  if (exportLimit === 0) {
    return errorResponse(
      403,
      'PLAN_LIMIT_REACHED',
      'CSV export is not included in the Free plan.'
    );
  }
  const usage = await getUsageSummary(plan.teamId);
  if (exportLimit !== null && usage.csvExportsThisMonth >= exportLimit) {
    return errorResponse(
      429,
      'EXPORT_LIMIT_REACHED',
      `Monthly CSV export limit reached (${exportLimit}).`
    );
  }

  let csv = '';
  if (exportKind === 'scenarios') {
    const rows = await db
      .select()
      .from(savedCalculations)
      .where(eq(savedCalculations.teamId, plan.teamId))
      .orderBy(desc(savedCalculations.id));
    csv = toCsv(
      [
        'name',
        'model_slug',
        'monthly_requests',
        'input_tokens',
        'output_tokens',
        'cached_input_tokens',
        'cache_write_tokens',
        'cache_hit_ratio',
        'request',
        'conditions'
      ],
      rows.map((row) => {
        const w = readWorkload(row.workload);
        return [
          row.name,
          row.modelSlug,
          w.monthlyRequests ?? '',
          w.inputTokens ?? '',
          w.outputTokens ?? '',
          w.cachedInputTokens ?? '',
          w.cacheWriteTokens ?? '',
          w.cacheHitRatio ?? '',
          w.request ?? '',
          JSON.stringify(w.conditions ?? {})
        ];
      })
    );
  } else if (exportKind === 'monitors') {
    const rows = await db
      .select()
      .from(priceMonitors)
      .where(eq(priceMonitors.teamId, plan.teamId))
      .orderBy(desc(priceMonitors.id));
    csv = toCsv(
      ['model_slug', 'rate_type', 'active', 'email_enabled', 'created_at'],
      rows.map((row) => [
        row.modelSlug,
        row.rateType ?? '',
        row.active ? 'true' : 'false',
        row.emailEnabled ? 'true' : 'false',
        row.createdAt.toISOString()
      ])
    );
  } else if (exportKind === 'budgets') {
    const rows = await db
      .select()
      .from(costBudgets)
      .where(eq(costBudgets.teamId, plan.teamId))
      .orderBy(desc(costBudgets.id));
    csv = toCsv(
      ['name', 'currency', 'monthly_limit', 'model_slug', 'notes', 'created_at'],
      rows.map((row) => [
        row.name,
        row.currency,
        row.monthlyLimit,
        row.modelSlug ?? '',
        row.notes ?? '',
        row.createdAt.toISOString()
      ])
    );
  } else {
    const rows = await db
      .select({
        modelSlug: aiModels.slug,
        modelName: aiModels.modelName,
        supplierName: aiSuppliers.name,
        rateType: aiPriceVersions.rateType,
        amount: aiPriceVersions.amount,
        currency: aiPriceVersions.currency,
        billingUnit: aiPriceVersions.billingUnit,
        unitQuantity: aiPriceVersions.unitQuantity,
        effectiveFrom: aiPriceVersions.effectiveFrom,
        effectiveTo: aiPriceVersions.effectiveTo,
        verifiedAt: aiPriceVersions.verifiedAt,
        sourceUrl: aiPriceVersions.sourceUrl,
        versionNumber: aiPriceVersions.versionNumber
      })
      .from(aiPriceVersions)
      .innerJoin(aiModels, eq(aiModels.id, aiPriceVersions.modelId))
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceVersions.supplierId))
      .where(
        and(
          eq(aiPriceVersions.publicationStatus, 'published'),
          eq(aiPriceVersions.verificationStatus, 'verified'),
          inArray(aiModels.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES]),
          inArray(aiSuppliers.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES])
        )
      )
      .orderBy(desc(aiPriceVersions.effectiveFrom), desc(aiPriceVersions.id))
      .limit(5000);
    csv = toCsv(
      [
        'model_slug',
        'model_name',
        'supplier_name',
        'rate_type',
        'amount',
        'currency',
        'billing_unit',
        'unit_quantity',
        'effective_from',
        'effective_to',
        'verified_at',
        'source_url',
        'version_number'
      ],
      rows.map((row) => [
        row.modelSlug,
        row.modelName,
        row.supplierName,
        row.rateType,
        row.amount,
        row.currency,
        row.billingUnit,
        row.unitQuantity,
        row.effectiveFrom.toISOString(),
        row.effectiveTo ? row.effectiveTo.toISOString() : '',
        row.verifiedAt.toISOString(),
        row.sourceUrl,
        row.versionNumber
      ])
    );
  }

  await db.insert(csvExportLogs).values({
    teamId: plan.teamId,
    userId: plan.userId,
    kind: exportKind
  });
  try {
    await db.insert(activityLogs).values({
      teamId: plan.teamId,
      userId: plan.userId,
      action: ActivityType.EXPORT_CSV,
      ipAddress: ''
    });
  } catch (err) {
    console.error('[export] activity log failed:', err);
  }

  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${exportKind}-${stamp}.csv"`
    }
  });
}
