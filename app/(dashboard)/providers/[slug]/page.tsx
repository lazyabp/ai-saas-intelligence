import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { getSupplierBySlug } from '@/lib/intelligence/queries';
import { getPublicPriceRows } from '@/lib/pricing/queries';
import { PageHeader } from '@/components/public/page-header';
import { PriceTable, priceTableLabels } from '@/components/public/price-table';
import { StatusBadge } from '@/components/intelligence/status-badge';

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
    alternates: { canonical: `/providers/${supplier.slug}` }
  };
}

export default async function ProviderDetailPage({ params }: Ctx) {
  const { slug } = await params;
  const supplier = await getSupplierBySlug(slug, true);
  if (!supplier) notFound();
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const priceRows = await getPublicPriceRows({ supplierId: supplier.id });

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <PageHeader
        eyebrow={t('publicTable.rate')}
        title={supplier.name}
        description={supplier.providerCategory ?? undefined}
        meta={`${t('pricingIntel.verifiedAt')}: ${supplier.lastVerifiedAt ? new Date(supplier.lastVerifiedAt).toISOString().slice(0, 10) : '—'}`}
        breadcrumb={{ href: lp('/providers'), label: t('intelligence.back') }}
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="border border-gray-200 bg-white p-4 space-y-2 text-sm">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-500">{t('intelligence.status')}</h2>
            <StatusBadge status={supplier.verificationStatus} label={t(`intelligence.${supplier.verificationStatus}`)} />
          </div>
          <p className="font-mono text-xs text-gray-500">{supplier.slug}</p>
          <div className="flex flex-wrap gap-3 pt-1 text-xs">
            <a href={supplier.website} target="_blank" rel="noopener noreferrer" className="text-orange-700 hover:underline">{t('intelligence.officialWebsite')}</a>
            <a href={supplier.pricingUrl} target="_blank" rel="noopener noreferrer" className="text-orange-700 hover:underline">{t('intelligence.pricingPage')}</a>
            {supplier.documentationUrl && (
              <a href={supplier.documentationUrl} target="_blank" rel="noopener noreferrer" className="text-orange-700 hover:underline">{t('intelligence.documentation')}</a>
            )}
          </div>
          {(supplier.supportedModalities as string[]).length > 0 && (
            <p className="text-xs text-gray-600">{t('intelligence.modalities')}: {(supplier.supportedModalities as string[]).join(', ')}</p>
          )}
        </div>
        <div className="lg:col-span-2 border border-gray-200 bg-white overflow-x-auto">
          <table className="w-full min-w-[480px] text-left text-[13px]">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50 text-[11px] uppercase tracking-wider text-gray-600">
                <th className="px-3 py-2.5 font-semibold">{t('intelligence.modelName')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('intelligence.modelId')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('intelligence.status')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('pricingIntel.verifiedAt')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {supplier.models.map((m) => (
                <tr key={m.id} className="hover:bg-gray-50/70">
                  <td className="px-3 py-2.5">
                    <Link href={lp(`/models/${m.slug}`)} className="font-medium text-gray-900 hover:text-orange-700">
                      {m.modelName}
                    </Link>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-xs text-gray-600">{m.modelId}</td>
                  <td className="px-3 py-2.5"><StatusBadge status={m.verificationStatus} label={t(`intelligence.${m.verificationStatus}`)} /></td>
                  <td className="px-3 py-2.5 font-mono text-xs text-gray-600">
                    {m.lastVerifiedAt ? new Date(m.lastVerifiedAt).toISOString().slice(0, 10) : '—'}
                  </td>
                </tr>
              ))}
              {supplier.models.length === 0 && (
                <tr><td colSpan={4} className="px-3 py-8 text-center text-sm text-gray-500">{t('intelligence.empty')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-gray-900">
          {t('publicHome.latestPrices')} ({priceRows.length})
        </h2>
        <PriceTable
          rows={priceRows}
          labels={priceTableLabels(t)}
          showModel
          modelBasePath={lp('/models')}
        />
      </section>
    </main>
  );
}
