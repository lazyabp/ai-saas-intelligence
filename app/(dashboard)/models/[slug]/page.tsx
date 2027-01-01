import type { Metadata } from 'next';
import { ArrowRight, ExternalLink, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { buildLocalizedAlternates } from '@/lib/i18n-seo';
import { getModelBySlug } from '@/lib/intelligence/queries';
import { getPublicPriceRows } from '@/lib/pricing/queries';
import { getPublicHistorySince } from '@/lib/billing/server';
import { priceTableLabels } from '@/components/public/price-table';
import { Eyebrow, SectionHead, WorkbenchPriceTable } from '@/components/ui-workbench/primitives';
import { CompareToggleButton } from '@/components/ui-workbench/compare';

type Ctx = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Ctx): Promise<Metadata> {
  const { slug } = await params;
  const model = await getModelBySlug(slug, true);
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  if (!model) return { title: t('intelligence.empty') };
  return {
    title: `${model.modelName} — ${model.supplier.name}`,
    description: `${model.modelName} (${model.modelId}) — ${t('intelligence.publicModelsSubtitle')}`,
    metadataBase: new URL(baseUrl),
    alternates: await buildLocalizedAlternates(`/models/${model.slug}`)
  };
}

export default async function ModelDetailPage({ params }: Ctx) {
  const { slug } = await params;
  const model = await getModelBySlug(slug, true);
  if (!model) notFound();
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const since = await getPublicHistorySince();
  const prices = await getPublicPriceRows({ modelId: model.id, since });

  return (
    <>
      <div className="breadcrumbs">
        <Link href={lp('/models')}>{t('workbench.models')}</Link><span>/</span>
        <Link href={lp(`/providers/${model.supplier.slug}`)}>{model.supplier.name}</Link><span>/</span>
        <b>{model.modelName}</b>
      </div>

      <div className="detail-header">
        <div className="detail-title">
          <span className="initial detail-initial">{model.supplier.name.slice(0, 2).toUpperCase()}</span>
          <div>
            <Eyebrow>{t('workbench.modelDetail')}</Eyebrow>
            <h1>{model.modelName}</h1>
            <p>{model.supplier.name} <span>·</span> <code>{model.modelId}</code></p>
          </div>
        </div>
        <div className="detail-actions">
          {model.sourceUrl && (
            <a className="btn-secondary" href={model.sourceUrl} target="_blank" rel="noopener noreferrer">
              {t('workbench.officialSource')} <ExternalLink size={14} />
            </a>
          )}
          <CompareToggleButton
            variant="primary"
            item={{
              slug: model.slug,
              label: model.modelName,
              providerName: model.supplier.name,
              modelId: model.modelId
            }}
          />
        </div>
      </div>

      <div className="detail-summary">
        <div><span>{t('intelligence.status')}</span><b>{t(`intelligence.${model.verificationStatus}`)}</b></div>
        <div><span>{t('intelligence.contextWindow')}</span><b className="mono">{model.contextWindow?.toLocaleString('en-US') ?? '—'}</b></div>
        <div><span>{t('intelligence.modality')}</span><b>{model.modality ?? '—'}</b></div>
        <div><span>{t('pricingIntel.verifiedAt')}</span><b className="mono">{model.lastVerifiedAt ? new Date(model.lastVerifiedAt).toISOString().slice(0, 10) : '—'}</b></div>
      </div>

      <div className="detail-grid">
        <div className="detail-main">
          <div className="panel price-detail-panel">
            <div className="panel-heading">
              <div><span className="section-kicker">{t('workbench.rateStructure')}</span><h3>{t('publicHome.latestPrices')}</h3></div>
              <span className="verify"><span className="verify-dot" />{prices.length} {t('intelligence.status')}</span>
            </div>
            <WorkbenchPriceTable rows={prices.map((p) => ({ ...p, modelSlug: model.slug, modelName: model.modelName, supplierName: model.supplier.name }))} locale={locale} labels={priceTableLabels(t)} />
          </div>
        </div>
        <div className="detail-side">
          <div className="panel side-panel">
            <div className="side-panel-head">
              <span className="side-panel-icon"><ShieldCheck size={15} /></span>
              <div>
                <b>{t('workbench.dataNote')}</b>
                <p>{t('publicHome.priceTableNote')}</p>
              </div>
            </div>
            <dl className="side-specs">
              <div><dt>{t('intelligence.inputModalities')}</dt><dd>{(model.inputModalities as string[]).join(', ') || '—'}</dd></div>
              <div><dt>{t('intelligence.outputModalities')}</dt><dd>{(model.outputModalities as string[]).join(', ') || '—'}</dd></div>
            </dl>
            <Link className="btn-secondary side-calc-btn" href={`${lp('/calculator')}?model=${encodeURIComponent(model.slug)}`}>
              {t('pricingIntel.calculate')} <ArrowRight size={14} />
            </Link>
          </div>
        </div>
      </div>

      <SectionHead kicker={t('workbench.historyTitle')} title={t('workbench.recentChanges')} action={<Link className="text-link" href={lp('/changes')}>{t('workbench.viewAllChanges')} →</Link>} />
    </>
  );
}
