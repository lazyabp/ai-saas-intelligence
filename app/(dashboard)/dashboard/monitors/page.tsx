import Link from 'next/link';
import { desc, eq } from 'drizzle-orm';
import { Bell, BellOff, Download, Mail, MailX, Trash2 } from 'lucide-react';
import { db } from '@/lib/db/drizzle';
import { priceMonitors } from '@/lib/db/schema';
import { getCurrentPlanContext, getUsageSummary } from '@/lib/billing/server';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { listModels } from '@/lib/intelligence/queries';
import { modelQuerySchema } from '@/lib/intelligence/validation';
import { MonitorCreateForm, CsvImportForm } from '@/components/billing/feature-forms';
import {
  deleteMonitorAction,
  toggleMonitorActiveAction,
  toggleMonitorEmailAction
} from '../features-actions';

export const dynamic = 'force-dynamic';

export default async function MonitorsPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const plan = await getCurrentPlanContext();
  const usage = plan.teamId
    ? await getUsageSummary(plan.teamId)
    : { priceMonitors: 0, csvExportsThisMonth: 0, savedCalculations: 0, budgets: 0, apiRequestsThisMonth: 0, feedbackCount: 0 };
  const rows = plan.teamId
    ? await db
        .select()
        .from(priceMonitors)
        .where(eq(priceMonitors.teamId, plan.teamId))
        .orderBy(desc(priceMonitors.id))
        .limit(300)
    : [];
  const modelsPage = await listModels(modelQuerySchema.parse({ pageSize: 50 }), { publicOnly: true });
  const models = modelsPage.rows.map((m) => ({
    slug: m.slug,
    label: `${m.supplierName} / ${m.modelName}`
  }));
  const labels = new Map(models.map((m) => [m.slug, m.label]));

  const limit = plan.entitlements.priceMonitors;
  const canCreate = limit > 0 && usage.priceMonitors < limit;
  const exportLimit = plan.entitlements.csvExportsPerMonth;

  return (
    <section className="flex-1 p-4 lg:p-8">
      <h1 className="text-lg lg:text-2xl font-medium mb-2">{t('nav.monitors')}</h1>
      <p className="text-sm text-muted-foreground mb-6">{t('features.monitorsSubtitle')}</p>

      <div className="mb-6 flex flex-wrap items-center gap-3 text-sm">
        <span className="rounded-full border border-gray-200 dark:border-zinc-700 px-3 py-1">
          {t('features.planLabel')}: <b>{plan.entitlements.name}</b>
        </span>
        <span className="rounded-full border border-gray-200 dark:border-zinc-700 px-3 py-1">
          {t('features.monitorsUsed')}: {usage.priceMonitors} / {limit}
        </span>
        {exportLimit !== 0 && (
          <a href="/api/export/monitors" className="btn-secondary">
            <Download size={14} /> {t('features.exportCsv')}
          </a>
        )}
        {!plan.entitlements.priceAlerts && (
          <span className="text-muted-foreground">
            {t('features.emailAlertUpgrade')}{' '}
            <Link href={lp('/pricing')} className="text-link">{t('features.upgradePlan')} →</Link>
          </span>
        )}
      </div>

      {limit === 0 ? (
        <p className="mb-6 text-sm text-muted-foreground">
          {t('features.upgradeForFeature')}{' '}
          <Link href={lp('/pricing')} className="text-link">{t('features.upgradePlan')} →</Link>
        </p>
      ) : canCreate ? (
        <div className="mb-6 rounded-md border border-gray-200 dark:border-zinc-800 p-4">
          <h2 className="mb-3 text-sm font-medium">{t('features.createMonitor')}</h2>
          <MonitorCreateForm models={models} allowed={canCreate} />
        </div>
      ) : (
        <p className="mb-6 text-sm text-muted-foreground">
          {t('features.monitorLimitReached').replace('{limit}', String(limit))}{' '}
          <Link href={lp('/pricing')} className="text-link">{t('features.upgradePlan')} →</Link>
        </p>
      )}

      {plan.entitlements.csvImport && (
        <div className="mb-6 rounded-md border border-gray-200 dark:border-zinc-800 p-4">
          <h2 className="mb-2 text-sm font-medium">{t('features.csvImport')}</h2>
          <CsvImportForm kind="monitors" />
        </div>
      )}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('features.noMonitors')}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-gray-200 dark:border-zinc-800">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 dark:border-zinc-800 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2">{t('features.model')}</th>
                <th className="px-3 py-2">{t('features.rateType')}</th>
                <th className="px-3 py-2">{t('features.status')}</th>
                <th className="px-3 py-2">{t('features.emailAlerts')}</th>
                <th className="px-3 py-2">{t('features.lastAlert')}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-gray-100 dark:border-zinc-800 last:border-0">
                  <td className="px-3 py-2">
                    <span className="font-mono text-xs">{labels.get(row.modelSlug) ?? row.modelSlug}</span>
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">{row.rateType ?? t('shared.all')}</td>
                  <td className="px-3 py-2">
                    <form action={toggleMonitorActiveAction}>
                      <input type="hidden" name="id" value={row.id} />
                      <button type="submit" className="btn-secondary">
                        {row.active ? <Bell size={14} /> : <BellOff size={14} />}
                        {row.active ? t('features.active') : t('features.paused')}
                      </button>
                    </form>
                  </td>
                  <td className="px-3 py-2">
                    <form action={toggleMonitorEmailAction}>
                      <input type="hidden" name="id" value={row.id} />
                      <button type="submit" className="btn-secondary" disabled={!plan.entitlements.priceAlerts}>
                        {row.emailEnabled ? <Mail size={14} /> : <MailX size={14} />}
                        {row.emailEnabled ? t('features.on') : t('features.off')}
                      </button>
                    </form>
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">
                    {row.lastAlertedAt ? row.lastAlertedAt.toISOString().slice(0, 10) : '—'}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <form action={deleteMonitorAction}>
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
