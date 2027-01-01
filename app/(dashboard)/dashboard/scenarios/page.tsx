import Link from 'next/link';
import { desc, eq } from 'drizzle-orm';
import { Check, Download, Trash2 } from 'lucide-react';
import { db } from '@/lib/db/drizzle';
import { savedCalculations } from '@/lib/db/schema';
import { getCurrentPlanContext, getUsageSummary } from '@/lib/billing/server';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { deleteCalculationAction } from '../features-actions';
import { CsvImportForm } from '@/components/billing/feature-forms';
import { getModelRateSetsForCalculation } from '@/lib/pricing/queries';
import { calculateCost } from '@/lib/pricing/calculator';
import { workloadSchema } from '@/lib/pricing/domain';

export const dynamic = 'force-dynamic';

export default async function ScenariosPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const plan = await getCurrentPlanContext();
  const rows = plan.teamId
    ? await db
        .select()
        .from(savedCalculations)
        .where(eq(savedCalculations.teamId, plan.teamId))
        .orderBy(desc(savedCalculations.id))
        .limit(100)
    : [];
  const usage = plan.teamId
    ? await getUsageSummary(plan.teamId)
    : { savedCalculations: 0, csvExportsThisMonth: 0, budgets: 0, priceMonitors: 0, apiRequestsThisMonth: 0, feedbackCount: 0 };

  const canSimulate = plan.entitlements.multiScenario;
  const simulation = new Map<
    number,
    { monthlyCost: string | null; dailyCost: string | null; costPer1000: string | null; currency: string | null }
  >();
  if (canSimulate && rows.length > 0) {
    const slugs = [...new Set(rows.map((r) => r.modelSlug))];
    const sets = await Promise.all(slugs.map((slug) => getModelRateSetsForCalculation([slug])));
    const rateMap = new Map<string, Awaited<ReturnType<typeof getModelRateSetsForCalculation>>[number]['rates']>();
    sets.forEach((set) => {
      for (const item of set) rateMap.set(item.modelSlug, item.rates);
    });
    for (const row of rows) {
      const parsed = workloadSchema.safeParse(row.workload);
      const rates = rateMap.get(row.modelSlug);
      if (!parsed.success || !rates) continue;
      try {
        const result = calculateCost(row.modelSlug, parsed.data, rates);
        simulation.set(row.id, {
          monthlyCost: result.monthlyCost,
          dailyCost: result.dailyCost,
          costPer1000: result.costPer1000Requests,
          currency: result.currency
        });
      } catch {
        // Skip scenarios whose stored workload cannot be evaluated.
      }
    }
  }

  const limit = plan.entitlements.savedCalculations;
  const exportLimit = plan.entitlements.csvExportsPerMonth;

  return (
    <section className="flex-1 p-4 lg:p-8">
      <h1 className="text-lg lg:text-2xl font-medium mb-2">{t('nav.scenarios')}</h1>
      <p className="text-sm text-muted-foreground mb-6">{t('features.scenariosSubtitle')}</p>

      <div className="mb-6 flex flex-wrap items-center gap-3 text-sm">
        <span className="rounded-full border border-gray-200 dark:border-zinc-700 px-3 py-1">
          {t('features.planLabel')}: <b>{plan.entitlements.name}</b>
        </span>
        <span className="rounded-full border border-gray-200 dark:border-zinc-700 px-3 py-1">
          {t('features.savedScenario')}: {usage.savedCalculations} / {limit === null ? '∞' : limit}
        </span>
        {exportLimit !== 0 && (
          <a href="/api/export/scenarios" className="btn-secondary">
            <Download size={14} /> {t('features.exportCsv')}
          </a>
        )}
        {exportLimit === 0 && (
          <Link href={lp('/pricing')} className="text-link">
            {t('features.upgradeForFeature')} →
          </Link>
        )}
      </div>

      {plan.entitlements.csvImport ? (
        <div className="mb-6 rounded-md border border-gray-200 dark:border-zinc-800 p-4">
          <h2 className="mb-2 text-sm font-medium">{t('features.csvImport')}</h2>
          <CsvImportForm kind="scenarios" />
        </div>
      ) : (
        <p className="mb-6 text-sm text-muted-foreground">
          {t('features.csvImportUpgrade')}{' '}
          <Link href={lp('/pricing')} className="text-link">{t('features.upgradePlan')} →</Link>
        </p>
      )}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t('features.noScenarios')}{' '}
          <Link href={lp('/calculator')} className="text-link">{t('nav.calculator')} →</Link>
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-gray-200 dark:border-zinc-800">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 dark:border-zinc-800 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2">{t('features.scenarioName')}</th>
                <th className="px-3 py-2">{t('features.model')}</th>
                <th className="px-3 py-2">{t('pricingIntel.monthlyRequests')}</th>
                {canSimulate && <th className="px-3 py-2">{t('pricingIntel.monthlyCost')}</th>}
                {plan.entitlements.advancedAnalysis && canSimulate && (
                  <>
                    <th className="px-3 py-2">{t('pricingIntel.dailyCost')}</th>
                    <th className="px-3 py-2">{t('pricingIntel.costPer1000Requests')}</th>
                  </>
                )}
                <th className="px-3 py-2">{t('features.createdAt')}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const workload = (row.workload ?? {}) as Record<string, unknown>;
                const sim = simulation.get(row.id);
                return (
                  <tr key={row.id} className="border-b border-gray-100 dark:border-zinc-800 last:border-0">
                    <td className="px-3 py-2 font-medium">{row.name}</td>
                    <td className="px-3 py-2 font-mono text-xs">{row.modelSlug}</td>
                    <td className="px-3 py-2 font-mono text-xs">{String(workload.monthlyRequests ?? '—')}</td>
                    {canSimulate && (
                      <td className="px-3 py-2 font-mono text-xs">
                        {sim?.monthlyCost !== null && sim?.monthlyCost !== undefined
                          ? `${sim.monthlyCost} ${sim.currency ?? ''}`
                          : '—'}
                      </td>
                    )}
                    {plan.entitlements.advancedAnalysis && canSimulate && (
                      <>
                        <td className="px-3 py-2 font-mono text-xs">
                          {sim?.dailyCost != null ? `${sim.dailyCost} ${sim.currency ?? ''}` : '—'}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs">
                          {sim?.costPer1000 != null ? `${sim.costPer1000} ${sim.currency ?? ''}` : '—'}
                        </td>
                      </>
                    )}
                    <td className="px-3 py-2 text-xs text-muted-foreground">
                      {row.createdAt.toISOString().slice(0, 10)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <form action={deleteCalculationAction}>
                        <input type="hidden" name="id" value={row.id} />
                        <button type="submit" className="btn-secondary" title={t('features.delete')}>
                          <Trash2 size={14} />
                        </button>
                      </form>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {!canSimulate && rows.length > 0 && (
        <p className="mt-4 text-sm text-muted-foreground">
          <Check size={14} className="inline" /> {t('features.multiScenarioUpgrade')}{' '}
          <Link href={lp('/pricing')} className="text-link">{t('features.upgradePlan')} →</Link>
        </p>
      )}
    </section>
  );
}
