import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { getModelBySlug } from '@/lib/intelligence/queries';
import { getPublicPriceRows } from '@/lib/pricing/queries';
import { PageHeader } from '@/components/public/page-header';
import { PriceTable, priceTableLabels } from '@/components/public/price-table';
import { StatusBadge } from '@/components/intelligence/status-badge';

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
    alternates: { canonical: `/models/${model.slug}` }
  };
}

export default async function ModelDetailPage({ params }: Ctx) {
  const { slug } = await params;
  const model = await getModelBySlug(slug, true);
  if (!model) notFound();
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const prices = await getPublicPriceRows({ modelId: model.id });

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <PageHeader
        eyebrow={model.supplier.name}
        title={model.modelName}
        description={`${t('intelligence.modelId')}: ${model.modelId}`}
        meta={`${t('pricingIntel.verifiedAt')}: ${model.lastVerifiedAt ? new Date(model.lastVerifiedAt).toISOString().slice(0, 10) : '—'}`}
        breadcrumb={{ href: lp('/models'), label: t('intelligence.back') }}
      />

      <div className="grid gap-4 lg:grid-cols-4 border border-gray-200 bg-white divide-y lg:divide-y-0 lg:divide-x divide-gray-200 text-sm">
        <div className="p-4 space-y-1">
          <p className="text-[11px] uppercase tracking-wider text-gray-500">{t('intelligence.supplier')}</p>
          <Link href={lp(`/providers/${model.supplier.slug}`)} className="font-medium text-orange-700 hover:underline">
            {model.supplier.name}
          </Link>
          <div className="pt-1"><StatusBadge status={model.verificationStatus} label={t(`intelligence.${model.verificationStatus}`)} /></div>
        </div>
        <div className="p-4 space-y-1">
          <p className="text-[11px] uppercase tracking-wider text-gray-500">{t('intelligence.modality')}</p>
          <p className="font-medium text-gray-900">{model.modality ?? '—'}</p>
          <p className="text-xs text-gray-600">{model.modelStatus}</p>
        </div>
        <div className="p-4 space-y-1">
          <p className="text-[11px] uppercase tracking-wider text-gray-500">{t('intelligence.contextWindow')}</p>
          <p className="font-mono text-gray-900">{model.contextWindow ?? '—'}</p>
          <p className="text-xs text-gray-600">{t('intelligence.inputModalities')}: {(model.inputModalities as string[]).join(', ') || '—'}</p>
        </div>
        <div className="p-4 space-y-1">
          <p className="text-[11px] uppercase tracking-wider text-gray-500">{t('pricingIntel.sourceUrl')}</p>
          {model.sourceUrl ? (
            <a href={model.sourceUrl} target="_blank" rel="noopener noreferrer" className="block max-w-[220px] truncate text-xs text-orange-700 hover:underline" title={model.sourceUrl}>
              {model.sourceUrl}
            </a>
          ) : <p className="text-xs text-gray-500">—</p>}
          <p className="text-xs text-gray-600">{t('intelligence.outputModalities')}: {(model.outputModalities as string[]).join(', ') || '—'}</p>
        </div>
      </div>

      <section className="space-y-3">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">{t('intelligence.pricing')} ({prices.length})</h2>
            <p className="text-xs text-gray-600">{t('publicHome.priceTableNote')}</p>
          </div>
          <Link href={lp('/calculator')} className="text-sm text-orange-700 hover:underline whitespace-nowrap">
            {t('pricingIntel.calculate')} →
          </Link>
        </div>
        <PriceTable rows={prices} labels={priceTableLabels(t)} />
      </section>
    </main>
  );
}
