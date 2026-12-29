import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { listSuppliers } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { supplierQuerySchema, PUBLIC_VERIFICATION_STATUSES } from '@/lib/intelligence/validation';
import { FilterBar } from '@/components/intelligence/filter-bar';
import { Pagination } from '@/components/intelligence/pagination';
import { StatusBadge } from '@/components/intelligence/status-badge';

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
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-6">
      <div>
        <h1 className="text-3xl font-medium text-gray-900">{t('intelligence.publicProvidersTitle')}</h1>
        <p className="text-sm text-gray-600 mt-1">{t('intelligence.publicProvidersSubtitle')}</p>
      </div>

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

      <div className="grid gap-4 md:grid-cols-2">
        {page.rows.map((row) => (
          <Card key={row.id}>
            <CardContent className="pt-6 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Link href={localizedPath(`/providers/${row.slug}`, locale)} className="text-lg font-medium text-blue-600 hover:underline">
                  {row.name}
                </Link>
                <StatusBadge status={row.verificationStatus} label={t(`intelligence.${row.verificationStatus}`)} />
              </div>
              <p className="text-xs font-mono text-gray-500">{row.slug}</p>
              {row.providerCategory && <p className="text-sm text-gray-600">{row.providerCategory}</p>}
              <div className="flex flex-wrap gap-3 text-xs text-gray-500 pt-1">
                <a href={row.pricingUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                  {t('intelligence.pricingPage')}
                </a>
                {row.documentationUrl && (
                  <a href={row.documentationUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                    {t('intelligence.documentation')}
                  </a>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {page.rows.length === 0 && (
        <p className="text-sm text-gray-500 py-8 text-center">{t('intelligence.empty')}</p>
      )}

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
