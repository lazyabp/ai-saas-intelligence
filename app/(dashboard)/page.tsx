import type { Metadata } from 'next';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { buildLocalizedAlternates } from '@/lib/i18n-seo';
import { getLocalizedSettings } from '@/lib/settings';
import { listModels, listSuppliers } from '@/lib/intelligence/queries';
import { modelQuerySchema, supplierQuerySchema } from '@/lib/intelligence/validation';
import { getPublicPriceRows } from '@/lib/pricing/queries';
import { getPublicHistorySince } from '@/lib/billing/server';
import { Decimal } from '@/lib/pricing/decimal';
import { priceTableLabels } from '@/components/public/price-table';
import {
  CalculatorTeaser,
  ChangeList,
  type ChangeRowItem,
  Eyebrow,
  Metric,
  PriceChart,
  ProviderCards,
  SectionHead,
  TextLink,
  TrustStrip,
  WorkbenchPriceTable
} from '@/components/ui-workbench/primitives';
import { Activity, ArrowRight, Calculator, Check, Layers3, ShieldCheck, Table2 } from 'lucide-react';
import Link from 'next/link';

export async function generateMetadata(): Promise<Metadata> {
  const s = await getLocalizedSettings(await getServerLocale());
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: { absolute: s.homeTitle },
    description: s.homeDescription,
    keywords: s.homeKeywords,
    applicationName: s.siteName,
    metadataBase: new URL(baseUrl),
    alternates: await buildLocalizedAlternates('/')
  };
}

export default async function HomePage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);

  const since = await getPublicHistorySince();
  const [providersPage, modelsPage, priceRows, historyPage] = await Promise.all([
    listSuppliers(supplierQuerySchema.parse({ pageSize: 50, sort: 'lastVerifiedAt', order: 'desc' }), { publicOnly: true }),
    listModels(modelQuerySchema.parse({ pageSize: 50, sort: 'lastVerifiedAt', order: 'desc' }), { publicOnly: true }),
    getPublicPriceRows({ limit: 15, since }),
    getPublicPriceRows({ limit: 50, since })
  ]);

  const modelLabels = new Map<number, { slug?: string; name?: string; supplierName?: string }>();
  for (const p of [...priceRows, ...historyPage]) {
    modelLabels.set(p.modelId, { slug: p.modelSlug, name: p.modelName, supplierName: p.supplierName });
  }

  const byId = new Map(historyPage.map((p) => [p.priceVersionId, p]));
  const changeItems: ChangeRowItem[] = historyPage
    .filter((p) => p.parentVersionId !== null && byId.has(p.parentVersionId))
    .slice(0, 6)
    .map((p) => {
      const parent = byId.get(p.parentVersionId!)!;
      const delta = parent.currency === p.currency
        ? Decimal.from(p.amount).sub(Decimal.from(parent.amount)).toString()
        : null;
      return {
        key: String(p.priceVersionId),
        modelName: modelLabels.get(p.modelId)?.name ?? `${t('publicTable.model')} #${p.modelId}`,
        modelSlug: modelLabels.get(p.modelId)?.slug,
        providerName: modelLabels.get(p.modelId)?.supplierName ?? '',
        date: p.effectiveFrom.slice(0, 10),
        previous: `${parent.amount} ${parent.currency}`,
        current: `${p.amount} ${p.currency}`,
        delta,
        changeType: delta !== null && delta.startsWith('-') ? 'down' : 'up',
        sourceUrl: p.sourceUrl,
        note: p.changeReason ?? t('workbench.verifiedVersion')
      };
    });

  const chartPointsByDate = new Map<string, { date: string; input: number; output: number }>();
  for (const p of [...historyPage]
    .filter((p) => p.rateType === 'input_tokens' || p.rateType === 'output_tokens')
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
    .slice(-8)) {
    const date = p.effectiveFrom.slice(5, 10);
    const point = chartPointsByDate.get(date) ?? { date, input: 0, output: 0 };
    if (p.rateType === 'input_tokens') point.input = Math.max(point.input, Number(p.amount));
    if (p.rateType === 'output_tokens') point.output = Math.max(point.output, Number(p.amount));
    chartPointsByDate.set(date, point);
  }
  const chartPoints = [...chartPointsByDate.values()];

  const visualBars = priceRows
    .filter((p) => p.rateType === 'input_tokens' || p.rateType === 'output_tokens')
    .slice(0, 3)
    .map((p) => ({
      label: p.modelName ?? p.modelSlug ?? `${t('publicTable.model')} #${p.modelId}`,
      amount: `${p.currency} ${p.amount} / ${p.unitQuantity} ${p.billingUnit}`,
      width: `${Math.min(100, Math.max(12, Number(p.amount) * 30 + 12))}%`
    }));

  const allDates = [
    ...providersPage.rows.map((r) => r.lastVerifiedAt),
    ...modelsPage.rows.map((r) => r.lastVerifiedAt),
    ...priceRows.map((r) => r.verifiedAt)
  ].filter((v): v is Date => v instanceof Date && !Number.isNaN(v.getTime()));
  const lastVerified = allDates.length > 0
    ? new Date(Math.max(...allDates.map((d) => d.getTime()))).toISOString().slice(0, 10)
    : '—';

  return (
    <>
      <div className="hero-panel">
        <div className="hero-copy">
          <Eyebrow>{t('publicHome.eyebrow')}</Eyebrow>
          <h1>{t('publicHome.title')}</h1>
          <p>{t('publicHome.subtitle')}</p>
          <div className="hero-actions">
            <Link className="btn-primary" href={lp('/calculator')}><Calculator size={15} />{t('pricingIntel.calculate')}</Link>
          </div>
          <div className="hero-proof">
            <span><Check size={13} />{t('publicAbout.data1')}</span>
            <span><Check size={13} />{t('publicAbout.data2')}</span>
            <span><Check size={13} />{t('publicAbout.data3')}</span>
          </div>
        </div>
        <div className="hero-visual">
          <div className="visual-header">
            <div><span className="window-dot" /><span className="window-dot" /><span className="window-dot" /></div>
            <span>{t('publicHome.latestPrices')}</span>
            <Activity size={16} />
          </div>
          <div className="visual-main">
            <small>{t('publicHome.statPrices')}</small>
            <strong>{priceRows.length}</strong>
            <span className="visual-note"><ShieldCheck size={13} />{t('publicHome.lastVerified')}: {lastVerified}</span>
          </div>
          <div className="visual-bars">
            {visualBars.map((bar, i) => (
              <div key={`${bar.label}-${i}`}>
                <span>{bar.label}</span>
                <i style={{ '--bar': bar.width } as React.CSSProperties} />
                <b>{bar.amount}</b>
              </div>
            ))}
            {visualBars.length === 0 && <div><span>—</span><i style={{ '--bar': '0%' } as React.CSSProperties} /><b>—</b></div>}
          </div>
          <div className="visual-footer">
            <span>{t('publicHome.statModels')}: {modelsPage.total}</span>
            <span>{t('publicHome.statProviders')}: {providersPage.total}</span>
          </div>
        </div>
      </div>

      <div className="section-head compact-head">
        <div><span className="section-kicker">{t('workbench.catalog')}</span><h2>{t('workbench.catalog')}</h2></div>
        <span className="demo-tag"><span />{t('publicHome.verifiedOnly')}</span>
      </div>
      <div className="metrics-grid">
        <Metric label={t('workbench.verifiedProviders')} value={String(providersPage.total)} detail={t('publicHome.verifiedOnly')} icon={Layers3} />
        <Metric label={t('workbench.indexedModels')} value={String(modelsPage.total)} detail={t('publicHome.verifiedOnly')} icon={Table2} />
        <Metric label={t('workbench.priceVersions')} value={String(priceRows.length)} detail={t('publicHome.currentPrices')} icon={Activity} />
        <Metric label={t('workbench.lastVerified')} value={lastVerified} detail={t('pricingIntel.verified')} icon={ShieldCheck} />
      </div>

      <SectionHead
        kicker={t('publicHome.eyebrow')}
        title={t('workbench.popularModels')}
        description={t('publicHome.priceTableNote')}
        action={<TextLink href="/models" locale={locale}>{t('workbench.browseAllModels')}</TextLink>}
      />
      <div className="panel model-panel">
        <WorkbenchPriceTable
          rows={priceRows.slice(0, 8)}
          locale={locale}
          sourceToModelDetail
          modelDetailLabel={t('workbench.modelDetail')}
          labels={priceTableLabels(t)}
        />
      </div>

      <div className="split-section">
        <div className="panel history-panel">
          <div className="panel-heading">
            <div><span className="section-kicker">{t('workbench.historyTitle')}</span><h3>{t('workbench.costTrend')}</h3></div>
            <span className="period-select">{t('workbench.lastVerified')}: {lastVerified}</span>
          </div>
          <PriceChart points={chartPoints} inputLabel="input_tokens" outputLabel="output_tokens" note={t('publicHome.priceTableNote')} emptyLabels={{ title: t('workbench.noPriceHistoryTitle'), body: t('workbench.noPriceHistoryBody') }} />
        </div>
        <CalculatorTeaser
          title={t('pricingIntel.calculatorTitle')}
          body={t('pricingIntel.calculatorSubtitle')}
          href="/calculator"
          label={t('pricingIntel.calculate')}
          kicker={t('workbench.costPlanning')}
          foot={t('workbench.decimalEstimates')}
          locale={locale}
        />
      </div>

      <SectionHead
        kicker={t('publicNav.changes')}
        title={t('workbench.recentChanges')}
        action={<TextLink href="/changes" locale={locale}>{t('workbench.viewAllChanges')}</TextLink>}
      />
      <div className="panel">
        <ChangeList
          items={changeItems}
          compact
          locale={locale}
          labels={{
            noChangesTitle: t('workbench.noChangesTitle'),
            noChangesBody: t('workbench.noChangesBody'),
            verifiedVersion: t('workbench.verifiedVersion'),
            newRate: t('workbench.newRate'),
            modelDetail: t('workbench.modelDetail'),
            officialSource: t('workbench.officialSource')
          }}
        />
      </div>

      <SectionHead
        kicker={t('workbench.providerCoverage')}
        title={t('workbench.providers')}
        description={t('publicHome.priceTableNote')}
        action={<TextLink href="/providers" locale={locale}>{t('workbench.viewProviders')}</TextLink>}
      />
      <ProviderCards
        locale={locale}
        verifiedLabel={t('intelligence.verified')}
        labels={{
          noProvidersTitle: t('workbench.noProvidersFound'),
          noProvidersBody: t('workbench.adjustFilters'),
          modelCountOne: t('workbench.modelCountOne'),
          modelCountMany: t('workbench.modelCountMany')
        }}
        items={providersPage.rows.slice(0, 8).map((p) => ({
          slug: p.slug,
          name: p.name,
          initials: p.name.slice(0, 2).toUpperCase(),
          category: p.providerCategory ?? '—',
          modalities: Array.isArray(p.supportedModalities) ? p.supportedModalities : [],
          modelCount: modelsPage.rows.filter((m) => m.supplierId === p.id).length,
          source: p.pricingUrl,
          logoUrl: p.logoUrl,
          verified: true
        }))}
      />

      <TrustStrip
        title={t('workbench.trustTitle')}
        body={t('workbench.trustBody')}
        href="/methodology"
        linkLabel={t('workbench.viewMethodology')}
        locale={locale}
      />
    </>
  );
}
