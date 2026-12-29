import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { listModels } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { modelQuerySchema, PUBLIC_VERIFICATION_STATUSES } from '@/lib/intelligence/validation';
import { FilterBar } from '@/components/intelligence/filter-bar';
import { Pagination } from '@/components/intelligence/pagination';
import { StatusBadge } from '@/components/intelligence/status-badge';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('intelligence.publicModelsTitle'),
    description: t('intelligence.publicModelsSubtitle'),
    metadataBase: new URL(baseUrl),
    alternates: { canonical: '/models' }
  };
}

export default async function ModelsPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const raw = searchParamsToRecord(await searchParams);
  const parsed = modelQuerySchema.safeParse(raw);
  const q = parsed.success ? parsed.data : modelQuerySchema.parse({});
  const page = await listModels(q, { publicOnly: true });
  const basePath = localizedPath('/models', locale);

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-6">
      <div>
        <h1 className="text-3xl font-medium text-gray-900">{t('intelligence.publicModelsTitle')}</h1>
        <p className="text-sm text-gray-600 mt-1">{t('intelligence.publicModelsSubtitle')}</p>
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
          { value: 'modelName', label: t('intelligence.modelName') },
          { value: 'modelId', label: t('intelligence.modelId') },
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
                <Link href={localizedPath(`/models/${row.slug}`, locale)} className="text-lg font-medium text-blue-600 hover:underline">
                  {row.modelName}
                </Link>
                <StatusBadge status={row.verificationStatus} label={t(`intelligence.${row.verificationStatus}`)} />
              </div>
              <p className="text-xs font-mono text-gray-500">{row.modelId} · {row.slug}</p>
              <p className="text-sm text-gray-600">
                {t('intelligence.supplier')}:{' '}
                <Link href={localizedPath(`/providers/${row.supplierSlug}`, locale)} className="text-blue-600 hover:underline">
                  {row.supplierName}
                </Link>
              </p>
              {row.modality && <p className="text-xs text-gray-500">{t('intelligence.modality')}: {row.modality}</p>}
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
