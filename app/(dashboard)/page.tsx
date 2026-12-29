import type { Metadata } from 'next';
import Link from 'next/link';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { listModels, listSuppliers } from '@/lib/intelligence/queries';
import { modelQuerySchema, supplierQuerySchema } from '@/lib/intelligence/validation';
import { listPrices } from '@/lib/pricing/queries';
import { priceQuerySchema } from '@/lib/pricing/validation';
import { PageHeader } from '@/components/public/page-header';
import { StatStrip } from '@/components/public/stat-strip';
import { PriceTable, priceTableLabels, type PriceTableRow } from '@/components/public/price-table';
import { StatusBadge } from '@/components/intelligence/status-badge';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: {
      default: t('publicHome.title'),
      template: `%s | ${t('app.name')}`
    },
    description: t('publicHome.subtitle'),
    metadataBase: new URL(baseUrl),
    alternates: { canonical: '/' }
  };
}

export default async function HomePage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);

  const [providersPage, modelsPage, pricesPage] = await Promise.all([
    listSuppliers(supplierQuerySchema.parse({ pageSize: 50, sort: 'lastVerifiedAt', order: 'desc' }), { publicOnly: true }),
    listModels(modelQuerySchema.parse({ pageSize: 50, sort: 'lastVerifiedAt', order: 'desc' }), { publicOnly: true }),
    listPrices(priceQuerySchema.parse({ pageSize: 15, includeHistory: false }), { publicOnly: true })
  ]);

  const modelLabels = new Map(modelsPage.rows.map((m) => [m.id, {
    slug: m.slug,
    name: m.modelName,
    supplierName: m.supplierName
  }]));

  const priceRows: PriceTableRow[] = pricesPage.rows.map((p) => ({
    ...p,
    ...(modelLabels.get(p.modelId) ?? {})
  }));

  const allVerifiedDates = [
    ...providersPage.rows.map((r) => r.lastVerifiedAt),
    ...modelsPage.rows.map((r) => r.lastVerifiedAt),
    ...pricesPage.rows.map((r) => r.verifiedAt)
  ].filter((v): v is Date => v instanceof Date && !Number.isNaN(v.getTime()));
  const lastVerified = allVerifiedDates.length > 0
    ? new Date(Math.max(...allVerifiedDates.map((d) => d.getTime()))).toISOString().slice(0, 10)
    : '—';

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-10">
      <PageHeader
        eyebrow={t('publicHome.eyebrow')}
        title={t('publicHome.title')}
        description={t('publicHome.subtitle')}
        meta={`${t('publicHome.lastVerified')}: ${lastVerified}`}
      />

      <div className="flex flex-wrap gap-2">
        <Link href={lp('/calculator')} className="inline-flex items-center rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700">
          {t('pricingIntel.calculate')}
        </Link>
        <Link href={lp('/compare')} className="inline-flex items-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50">
          {t('pricingIntel.compare')}
        </Link>
        <Link href={lp('/changes')} className="inline-flex items-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50">
          {t('publicNav.changes')}
        </Link>
        <Link href={lp('/methodology')} className="inline-flex items-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50">
          {t('publicNav.methodology')}
        </Link>
      </div>

      <StatStrip items={[
        { label: t('publicHome.statProviders'), value: String(providersPage.total), hint: t('publicHome.verifiedOnly') },
        { label: t('publicHome.statModels'), value: String(modelsPage.total), hint: t('publicHome.verifiedOnly') },
        { label: t('publicHome.statPrices'), value: String(pricesPage.total), hint: t('publicHome.currentPrices') },
        { label: t('publicHome.statLastVerified'), value: lastVerified, hint: t('pricingIntel.verified') }
      ]} />

      <section className="space-y-3">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">{t('publicHome.latestPrices')}</h2>
            <p className="text-xs text-gray-600">{t('publicHome.priceTableNote')}</p>
          </div>
          <Link href={lp('/providers')} className="text-sm text-orange-700 hover:underline whitespace-nowrap">
            {t('intelligence.providers')} →
          </Link>
        </div>
        <PriceTable
          rows={priceRows}
          labels={priceTableLabels(t)}
          showModel
          modelBasePath={lp('/models')}
        />
      </section>

      <section className="space-y-3">
        <div className="flex items-end justify-between gap-4">
          <h2 className="text-lg font-semibold text-gray-900">{t('intelligence.providers')}</h2>
          <Link href={lp('/providers')} className="text-sm text-orange-700 hover:underline whitespace-nowrap">
            {t('shared.viewMore')} →
          </Link>
        </div>
        <div className="border border-gray-200 bg-white overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50 text-[11px] uppercase tracking-wider text-gray-600">
                <th className="px-3 py-2.5 font-semibold">{t('intelligence.name')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('intelligence.category')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('pricingIntel.verifiedAt')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('intelligence.status')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('pricingIntel.sourceUrl')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {providersPage.rows.map((p) => (
                <tr key={p.id} className="hover:bg-gray-50/70">
                  <td className="px-3 py-2.5">
                    <Link href={lp(`/providers/${p.slug}`)} className="font-medium text-gray-900 hover:text-orange-700">
                      {p.name}
                    </Link>
                    <div className="font-mono text-[11px] text-gray-400">{p.slug}</div>
                  </td>
                  <td className="px-3 py-2.5 text-xs text-gray-600">{p.providerCategory ?? '—'}</td>
                  <td className="px-3 py-2.5 font-mono text-xs text-gray-600">
                    {p.lastVerifiedAt ? new Date(p.lastVerifiedAt).toISOString().slice(0, 10) : '—'}
                  </td>
                  <td className="px-3 py-2.5">
                    <StatusBadge status={p.verificationStatus} label={t(`intelligence.${p.verificationStatus}`)} />
                  </td>
                  <td className="px-3 py-2.5">
                    <a href={p.pricingUrl} target="_blank" rel="noopener noreferrer" className="block max-w-[220px] truncate text-xs text-orange-700 hover:underline" title={p.pricingUrl}>
                      {p.pricingUrl}
                    </a>
                  </td>
                </tr>
              ))}
              {providersPage.rows.length === 0 && (
                <tr><td colSpan={5} className="px-3 py-8 text-center text-sm text-gray-500">{t('intelligence.empty')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-3">
        {[
          { title: t('publicHome.pillar1Title'), body: t('publicHome.pillar1Body') },
          { title: t('publicHome.pillar2Title'), body: t('publicHome.pillar2Body') },
          { title: t('publicHome.pillar3Title'), body: t('publicHome.pillar3Body') }
        ].map((pillar) => (
          <div key={pillar.title} className="border-t-2 border-orange-500 bg-white border-x border-b border-gray-200 p-4">
            <h3 className="text-sm font-semibold text-gray-900">{pillar.title}</h3>
            <p className="mt-2 text-xs text-gray-600 leading-relaxed">{pillar.body}</p>
          </div>
        ))}
      </section>
    </main>
  );
}
