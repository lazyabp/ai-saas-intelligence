import Link from 'next/link';
import { desc, eq } from 'drizzle-orm';
import { Trash2, Wallet } from 'lucide-react';
import { db } from '@/lib/db/drizzle';
import { costBudgets } from '@/lib/db/schema';
import { getCurrentPlanContext, getUsageSummary } from '@/lib/billing/server';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { listModels } from '@/lib/intelligence/queries';
import { modelQuerySchema } from '@/lib/intelligence/validation';
import { BudgetCreateForm } from '@/components/billing/feature-forms';
import { deleteBudgetAction } from '../features-actions';

export const dynamic = 'force-dynamic';

export default async function BudgetsPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const plan = await getCurrentPlanContext();
  const usage = plan.teamId
    ? await getUsageSummary(plan.teamId)
    : { budgets: 0, savedCalculations: 0, priceMonitors: 0, csvExportsThisMonth: 0, apiRequestsThisMonth: 0, feedbackCount: 0 };
  const rows = plan.teamId
    ? await db
        .select()
        .from(costBudgets)
        .where(eq(costBudgets.teamId, plan.teamId))
        .orderBy(desc(costBudgets.id))
        .limit(100)
    : [];
  const modelsPage = await listModels(modelQuerySchema.parse({ pageSize: 50 }), { publicOnly: true });
  const models = modelsPage.rows.map((m) => ({
    slug: m.slug,
    label: `${m.supplierName} / ${m.modelName}`
  }));
  const limit = plan.entitlements.budgets;
  const allowed = limit === null ? true : usage.budgets < limit;

  return (
    <section className="flex-1 p-4 lg:p-8">
      <h1 className="text-lg lg:text-2xl font-medium mb-2">{t('nav.budgets')}</h1>
      <p className="text-sm text-muted-foreground mb-6">{t('features.budgetsSubtitle')}</p>

      <div className="mb-6 flex flex-wrap items-center gap-3 text-sm">
        <span className="rounded-full border border-gray-200 dark:border-zinc-700 px-3 py-1">
          {t('features.planLabel')}: <b>{plan.entitlements.name}</b>
        </span>
        <span className="rounded-full border border-gray-200 dark:border-zinc-700 px-3 py-1">
          {t('features.budgetsUsed')}: {usage.budgets} / {limit === null ? '∞' : limit}
        </span>
        {limit !== null && (limit === 0 || limit === 1) && (
          <Link href={lp('/pricing')} className="text-link">
            {t('features.multiProjectUpgrade')} →
          </Link>
        )}
      </div>

      {limit === 0 ? (
        <p className="mb-6 text-sm text-muted-foreground">
          {t('features.upgradeForFeature')}{' '}
          <Link href={lp('/pricing')} className="text-link">{t('features.upgradePlan')} →</Link>
        </p>
      ) : allowed ? (
        <div className="mb-6 rounded-md border border-gray-200 dark:border-zinc-800 p-4">
          <h2 className="mb-3 text-sm font-medium">{t('features.createBudget')}</h2>
          <BudgetCreateForm models={models} allowed={allowed} />
        </div>
      ) : (
        <p className="mb-6 text-sm text-muted-foreground">
          {t('features.budgetLimitReached').replace('{limit}', String(limit))}{' '}
          <Link href={lp('/pricing')} className="text-link">{t('features.upgradePlan')} →</Link>
        </p>
      )}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('features.noBudgets')}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-gray-200 dark:border-zinc-800">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 dark:border-zinc-800 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2">{t('features.budgetName')}</th>
                <th className="px-3 py-2">{t('features.monthlyLimit')}</th>
                <th className="px-3 py-2">{t('features.modelOptional')}</th>
                <th className="px-3 py-2">{t('features.notes')}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-gray-100 dark:border-zinc-800 last:border-0">
                  <td className="px-3 py-2 font-medium">
                    <Wallet size={14} className="mr-1 inline" /> {row.name}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">{row.monthlyLimit} {row.currency}</td>
                  <td className="px-3 py-2 font-mono text-xs">{row.modelSlug ?? '—'}</td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">{row.notes ?? '—'}</td>
                  <td className="px-3 py-2 text-right">
                    <form action={deleteBudgetAction}>
                      <input type="hidden" name="id" value={row.id} />
                      <button type="submit" className="btn-secondary" title={t('features.delete')}>
                        <Trash2 size={14} />
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
