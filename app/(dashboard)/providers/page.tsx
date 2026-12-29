import type { Metadata } from 'next';
import Link from 'next/link';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { listSuppliers } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { supplierQuerySchema, PUBLIC_VERIFICATION_STATUSES } from '@/lib/intelligence/validation';
import { FilterBar } from '@/components/intelligence/filter-bar';
import { Pagination } from '@/components/intelligence/pagination';
import { StatusBadge } from '@/components/intelligence/status-badge';
import { PageHeader } from '@/components/public/page-header';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('intelligence.publicProvidersTitle'),
    description: t('intelligence.publicProvidersSubtitle'),
    metadataBase: new URL(baseUrl),
    alternates: { canonical: '/providers' }
  };
}

export default async function ProvidersPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const raw = searchParamsToRecord(await searchParams);
  const parsed = supplierQuerySchema.safeParse(raw);
  const q = parsed.success ? parsed.data : supplierQuerySchema.parse({});
  const page = await listSuppliers(q, { publicOnly: true });
  const basePath = localizedPath('/providers', locale);

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-6">
      <PageHeader
        eyebrow={t('publicHome.eyebrow')}
        title={t('intelligence.publicProvidersTitle')}
        description={t('intelligence.publicProvidersSubtitle')}
        meta={`${t('shared.total')}: ${page.total}`}
      />

      <FilterBar
        action={basePath}
        qValue={q.q}
        searchPlaceholder={t('intelligence.searchPlaceholder')}
        statusLabel={t('intelligence.status')}
        statuses={PUBLIC_VERIFICATION_STATUSES.map((s) => ({ value: s, label: t(`intelligence.${s}`) }))}
        statusValue={q.verificationStatus}
        sortLabel={t('intelligence.sort')}
        sorts={[
          { value: 'name', label: t('intelligence.name') },
          { value: 'slug', label: t('intelligence.slug') },
          { value: 'lastVerifiedAt', label: t('intelligence.lastVerified') }
        ]}
        sortValue={q.sort}
        orderLabel={t('intelligence.order')}
        orders={[{ value: 'asc', label: t('intelligence.asc') }, { value: 'desc', label: t('intelligence.desc') }]}
        orderValue={q.order}
        perPageLabel={t('intelligence.apply')}
        pageSize={q.pageSize}
        applyLabel={t('intelligence.apply')}
      />

      <div className="border border-gray-200 bg-white overflow-x-auto">
        <table className="w-full min-w-[820px] border-collapse text-left text-[13px]">
          <thead>
            <tr className="border-b border-gray-200 bg-gray-50 text-[11px] uppercase tracking-wider text-gray-600">
              <th className="px-3 py-2.5 font-semibold">{t('intelligence.name')}</th>
              <th className="px-3 py-2.5 font-semibold">{t('intelligence.category')}</th>
              <th className="px-3 py-2.5 font-semibold">{t('intelligence.status')}</th>
              <th className="px-3 py-2.5 font-semibold">{t('pricingIntel.verifiedAt')}</th>
              <th className="px-3 py-2.5 font-semibold">{t('pricingIntel.sourceUrl')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {page.rows.map((row) => (
              <tr key={row.id} className="align-top hover:bg-gray-50/70">
                <td className="px-3 py-2.5">
                  <Link href={localizedPath(`/providers/${row.slug}`, locale)} className="font-medium text-gray-900 hover:text-orange-700">
                    {row.name}
                  </Link>
                  <div className="font-mono text-[11px] text-gray-400">{row.slug}</div>
                </td>
                <td className="px-3 py-2.5 text-xs text-gray-600">{row.providerCategory ?? '—'}</td>
                <td className="px-3 py-2.5"><StatusBadge status={row.verificationStatus} label={t(`intelligence.${row.verificationStatus}`)} /></td>
                <td className="px-3 py-2.5 font-mono text-xs text-gray-600 whitespace-nowrap">
                  {row.lastVerifiedAt ? new Date(row.lastVerifiedAt).toISOString().slice(0, 10) : '—'}
                </td>
                <td className="px-3 py-2.5">
                  <a href={row.pricingUrl} target="_blank" rel="noopener noreferrer" className="block max-w-[260px] truncate text-xs text-orange-700 hover:underline" title={row.pricingUrl}>
                    {row.pricingUrl}
                  </a>
                </td>
              </tr>
            ))}
            {page.rows.length === 0 && (
              <tr><td colSpan={5} className="px-3 py-10 text-center text-sm text-gray-500">{t('intelligence.empty')}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        basePath={basePath}
        query={raw}
        page={page.page}
        totalPages={page.totalPages}
        prevLabel={t('pagination.prev')}
        nextLabel={t('pagination.next')}
      />
    </main>
  );
}
