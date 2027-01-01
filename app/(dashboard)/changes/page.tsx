import type { Metadata } from 'next';
import Link from 'next/link';
import { Activity, ArrowRight, CircleHelp, Filter, Search, ShieldCheck } from 'lucide-react';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { buildLocalizedAlternates } from '@/lib/i18n-seo';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { RATE_TYPES } from '@/lib/pricing/domain';
import { listChangeRows } from '@/lib/pricing/queries';
import { priceQuerySchema } from '@/lib/pricing/validation';
import { getCurrentPlanContext, historyCutoff } from '@/lib/billing/server';
import { priceTableLabels } from '@/components/public/price-table';
import { ChangeInfiniteList } from '@/components/ui-workbench/change-infinite-list';
import { PageTitle } from '@/components/ui-workbench/primitives';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('publicNav.changes'),
    description: t('publicChanges.subtitle'),
    metadataBase: new URL(baseUrl),
    alternates: await buildLocalizedAlternates('/changes')
  };
}

export default async function ChangesPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const raw = searchParamsToRecord(await searchParams);
  const parsed = priceQuerySchema.safeParse({ ...raw, includeHistory: 'true' });
  const query = { ...(parsed.success ? parsed.data : priceQuerySchema.parse({ includeHistory: 'true' })), pageSize: 20 };
  const plan = await getCurrentPlanContext();
  const since = historyCutoff(plan.entitlements.historyDays);
  const page = await listChangeRows(query, { publicOnly: true, since });
  const labels = priceTableLabels(t);

  const currentCount = page.currentTotal;
  const closedCount = page.closedTotal;

  return (
    <>
      <PageTitle
        locale={locale}
        eyebrow={t('publicNav.changes')}
        title={t('publicNav.changes')}
        description={t('publicChanges.subtitle')}
        action={<span className="demo-tag"><span />{t('shared.total')}: {page.total}</span>}
      />

      <div className="change-summary pricing-change-summary">
        <div><span className="summary-icon"><Activity size={16} /></span><span>{t('workbench.priceVersions')}<strong>{String(page.total).padStart(2, '0')}</strong></span></div>
        <div><span className="summary-icon green"><ShieldCheck size={16} /></span><span>{t('publicChanges.current')}<strong>{String(currentCount).padStart(2, '0')}</strong></span></div>
        <div><span className="summary-icon amber"><CircleHelp size={16} /></span><span>{t('publicChanges.closed')}<strong>{String(closedCount).padStart(2, '0')}</strong></span></div>
      </div>

      {plan.entitlements.historyDays !== null && (
        <div className="demo-note">
          <span className="note-icon"><ShieldCheck size={15} /></span>
          <span>
            {t('features.historyWindowNotice').replace('{days}', String(plan.entitlements.historyDays))}{' '}
            <Link href={lp('/pricing')}>{t('features.upgradePlan')} →</Link>
          </span>
        </div>
      )}

      <form method="GET" action={lp('/changes')} className="filter-toolbar pricing-change-filters">
        <label className="filter-search">
          <Search size={15} />
          <input
            aria-label={t('pricingIntel.modelSlug')}
            name="modelSlug"
            placeholder={t('pricingIntel.modelSlug')}
            defaultValue={query.modelSlug ?? ''}
          />
        </label>
        <label className="filter-select">
          <Filter size={14} />
          <select aria-label={labels.rateType} name="rateType" defaultValue={query.rateType ?? ''}>
            <option value="">{t('shared.all')}</option>
            {RATE_TYPES.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <button type="submit" className="btn-secondary">{t('intelligence.apply')}</button>
      </form>

      <div className="pricing-change-intro"><span>{t('publicNav.changes')}</span><span>{page.total} {t('workbench.priceVersions')}</span></div>
      <ChangeInfiniteList
        key={`${locale}:${JSON.stringify(raw)}`}
        initialRows={page.rows}
        total={page.total}
        totalPages={page.totalPages}
        pageSize={page.pageSize}
        query={Object.fromEntries(
          Object.entries(raw).filter(([k, v]) => k !== 'page' && k !== 'pageSize' && typeof v === 'string' && v !== '')
        )}
      />

      <div className="source-callout wide-callout">
        <ShieldCheck size={16} />
        <span><b>{t('workbench.trustTitle')}</b> {t('publicMethodology.s5Body')}</span>
        <Link href={lp('/methodology')}>{t('workbench.viewMethodology')} <ArrowRight size={13} /></Link>
      </div>
    </>
  );
}
