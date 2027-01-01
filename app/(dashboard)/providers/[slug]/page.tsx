import type { Metadata } from 'next';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { buildLocalizedAlternates } from '@/lib/i18n-seo';
import { getSupplierBySlug } from '@/lib/intelligence/queries';
import { getPublicPriceRows } from '@/lib/pricing/queries';
import { getPublicHistorySince } from '@/lib/billing/server';
import { ExternalLink, Layers3, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { priceTableLabels } from '@/components/public/price-table';
import { Eyebrow, ModelTable, SectionHead, WorkbenchPriceTable } from '@/components/ui-workbench/primitives';
import { ProviderLogo } from '@/components/ui-workbench/provider-logo';

type Ctx = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Ctx): Promise<Metadata> {
  const { slug } = await params;
  const supplier = await getSupplierBySlug(slug, true);
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  if (!supplier) return { title: t('intelligence.empty') };
  return {
    title: supplier.name,
    description: `${supplier.name} — ${t('intelligence.publicProvidersSubtitle')}`,
    metadataBase: new URL(baseUrl),
    alternates: await buildLocalizedAlternates(`/providers/${supplier.slug}`)
  };
}

export default async function ProviderDetailPage({ params }: Ctx) {
  const { slug } = await params;
  const supplier = await getSupplierBySlug(slug, true);
  if (!supplier) notFound();
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const since = await getPublicHistorySince();
  const priceRows = await getPublicPriceRows({ supplierId: supplier.id, since });
  const modalities = Array.isArray(supplier.supportedModalities) ? supplier.supportedModalities : [];

  return (
    <>
      <div className="breadcrumbs">
        <Link href={lp('/providers')}>{t('workbench.providers')}</Link><span>/</span><b>{supplier.name}</b>
      </div>
      <div className="provider-detail-head">
        <div className="initial provider-detail-initial">
          {supplier.name.slice(0, 2).toUpperCase()}
          {supplier.logoUrl && <ProviderLogo src={supplier.logoUrl} alt={supplier.name} />}
        </div>
        <div>
          <Eyebrow>{t('workbench.providerDetail')}</Eyebrow>
          <h1>{supplier.name}</h1>
          <p>{supplier.providerCategory ?? '—'} <span>·</span> {modalities.join('、') || '—'}</p>
        </div>
        <a className="btn-secondary" href={supplier.pricingUrl} target="_blank" rel="noopener noreferrer">
          {t('workbench.officialSource')} <ExternalLink size={14} />
        </a>
      </div>

      <div className="detail-summary">
        <div><span>{t('intelligence.models')}</span><b>{supplier.models.length}</b></div>
        <div><span>{t('workbench.modalities')}</span><b>{modalities.join(' · ') || '—'}</b></div>
        <div><span>{t('intelligence.status')}</span><b><span className="verify"><span className="verify-dot" />{t(`intelligence.${supplier.verificationStatus}`)}</span></b></div>
        <div><span>{t('pricingIntel.verifiedAt')}</span><b className="mono">{supplier.lastVerifiedAt ? new Date(supplier.lastVerifiedAt).toISOString().slice(0, 10) : '—'}</b></div>
      </div>

      <div className="provider-detail-info">
        <div>
          <h2>{supplier.name}</h2>
          <p>{t('intelligence.publicProvidersSubtitle')}</p>
          <div className="provider-modalities">
            <a href={supplier.website} target="_blank" rel="noopener noreferrer">{t('intelligence.officialWebsite')} <ExternalLink size={13} /></a>
            <a href={supplier.pricingUrl} target="_blank" rel="noopener noreferrer">{t('intelligence.pricingPage')} <ExternalLink size={13} /></a>
            {supplier.documentationUrl && (
              <a href={supplier.documentationUrl} target="_blank" rel="noopener noreferrer">{t('intelligence.documentation')} <ExternalLink size={13} /></a>
            )}
          </div>
        </div>
        <div className="provider-callout">
          <ShieldCheck size={17} />
          <div><b>{t('workbench.dataNote')}</b><span>{t('publicHome.priceTableNote')}</span></div>
        </div>
      </div>

      <SectionHead kicker={t('workbench.indexedModels')} title={`${supplier.name} · ${t('intelligence.models')}`} />
      <div className="panel model-panel">
        <ModelTable
          locale={locale}
          hideSource
          hideProvider
          compareAction
          compareLabel={t('workbench.addToCompare')}
          labels={{
            model: t('workbench.tableModel'),
            provider: t('workbench.tableProvider'),
            input: t('workbench.tableInput'),
            output: t('workbench.tableOutput'),
            context: t('workbench.tableContext'),
            verified: t('workbench.tableVerified'),
            source: t('workbench.tableSource'),
            compare: t('workbench.tableCompare'),
            noMatchingModels: t('workbench.noMatchingModels'),
            adjustSearch: t('workbench.adjustSearch'),
            officialSourceFor: t('workbench.officialSourceFor')
          }}
          items={supplier.models.map((m) => ({
            slug: m.slug,
            name: m.modelName,
            modelId: m.modelId,
            providerName: supplier.name,
            providerSlug: supplier.slug,
            contextWindow: m.contextWindow,
            verifiedAt: m.lastVerifiedAt ? new Date(m.lastVerifiedAt).toISOString().slice(0, 10) : null,
            sourceUrl: m.sourceUrl
          }))}
          emptyLabel={t('workbench.noModels')}
        />
      </div>

      <SectionHead kicker={t('workbench.rateStructure')} title={`${t('publicHome.latestPrices')} (${priceRows.length})`} />
      <div className="panel model-panel">
        <WorkbenchPriceTable rows={priceRows} locale={locale} hideSource labels={priceTableLabels(t)} />
      </div>
      {priceRows.length === 0 && <p className="footnote"><Layers3 size={13} /> {t('publicChanges.empty')}</p>}
    </>
  );
}
