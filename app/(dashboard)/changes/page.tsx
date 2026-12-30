import type { Metadata } from 'next';
import Link from 'next/link';
import { Activity, ArrowRight, CircleHelp, ExternalLink, Filter, Search, ShieldCheck, SlidersHorizontal, TrendingUp } from 'lucide-react';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { inArray } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { aiModels } from '@/lib/db/intelligence-schema';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { Decimal } from '@/lib/pricing/decimal';
import { RATE_TYPES } from '@/lib/pricing/domain';
import { listPrices } from '@/lib/pricing/queries';
import { priceQuerySchema } from '@/lib/pricing/validation';
import { priceTableLabels } from '@/components/public/price-table';
import { PageTitle } from '@/components/ui-workbench/primitives';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('publicNav.changes'),
    description: t('publicChanges.subtitle'),
    metadataBase: new URL(baseUrl),
    alternates: { canonical: '/changes' }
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
  const query = parsed.success ? parsed.data : priceQuerySchema.parse({ includeHistory: 'true' });
  const page = await listPrices(query, { publicOnly: true });
  const labels = priceTableLabels(t);

  const byId = new Map(page.rows.map((p) => [p.priceVersionId, p]));
  const modelMap = new Map<number, { slug: string; name: string }>();
  const modelIds = [...new Set(page.rows.map((p) => p.modelId))];
  if (modelIds.length > 0) {
    const modelRows = await db
      .select({ id: aiModels.id, slug: aiModels.slug, name: aiModels.modelName })
      .from(aiModels)
      .where(inArray(aiModels.id, modelIds));
    for (const m of modelRows) modelMap.set(m.id, { slug: m.slug, name: m.name });
  }

  const currentCount = page.rows.filter((p) => p.effectiveTo === null).length;
  const closedCount = page.rows.filter((p) => p.effectiveTo !== null).length;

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

      <div className="pricing-change-intro"><span>{t('publicNav.changes')}</span><span>{page.rows.length} {t('workbench.priceVersions')}</span></div>
      <div className="panel pricing-change-list">
        {page.rows.length === 0 ? (
          <div className="empty-state"><Activity size={22} /><strong>{t('publicChanges.empty')}</strong></div>
        ) : page.rows.map((row, i) => {
          const parent = row.parentVersionId !== null ? byId.get(row.parentVersionId) : undefined;
          const delta = parent && parent.currency === row.currency
            ? Decimal.from(row.amount).sub(Decimal.from(parent.amount)).toString()
            : null;
          const model = modelMap.get(row.modelId);
          const changeType = delta === null ? 'new' : delta.startsWith('-') ? 'down' : 'up';
          return (
            <article className="pricing-change-row" key={row.priceVersionId}>
              <div className={`change-icon change-${i % 4}`}>
                <i>{changeType === 'down' ? <ArrowRight size={15} /> : changeType === 'up' ? <TrendingUp size={15} /> : <Activity size={15} />}</i>
              </div>
              <div className="pricing-change-main">
                <div className="pricing-change-name">
                  {model ? (
                    <Link href={lp(`/models/${model.slug}`)}><b>{model.name}</b></Link>
                  ) : <b>Model #{row.modelId}</b>}
                  <span className="change-provider">{row.rateType} · v#{row.versionNumber}</span>
                  <span className={`type-badge ${changeType === 'down' ? 'type-down' : ''}`}>
                    {delta ?? t('publicChanges.current')}
                  </span>
                </div>
                <p>{row.effectiveFrom.slice(0, 10)} <span>· {t('pricingIntel.verifiedAt')}: {row.verifiedAt.slice(0, 10)}{row.effectiveTo ? ` · ${t('publicChanges.closed')}` : ''}</span></p>
                <small>
                  {row.conditions.length === 0 ? labels.noConditions : (
                    <div className="tag-row">
                      {row.conditions.map((c, idx) => (
                        <span className="tag" key={`${c.key}-${idx}`} title={`${c.comparison} · ${c.group}`}>
                          {c.key}={Array.isArray(c.value) ? c.value.join(', ') : String(c.value)}
                        </span>
                      ))}
                    </div>
                  )}
                </small>
              </div>
              <div className="pricing-change-values">
                <span>{parent ? `${parent.amount} ${parent.currency}` : '—'} <ArrowRight size={12} /> {row.amount} {row.currency}</span>
                <small>{t('publicChanges.delta')}: {delta ?? '—'} / {row.unitQuantity} {row.billingUnit}</small>
              </div>
              <a className="source-link" href={row.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={`${labels.source}: ${row.sourceUrl}`} title={row.sourceUrl}>
                <ExternalLink size={14} />
              </a>
            </article>
          );
        })}
      </div>

      <div className="source-callout wide-callout">
        <ShieldCheck size={16} />
        <span><b>{t('workbench.trustTitle')}</b> {t('publicMethodology.s5Body')}</span>
        <Link href={lp('/methodology')}>{t('workbench.viewMethodology')} <ArrowRight size={13} /></Link>
      </div>
    </>
  );
}
