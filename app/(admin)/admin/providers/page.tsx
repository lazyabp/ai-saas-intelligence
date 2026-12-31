import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { listSuppliers } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { supplierQuerySchema, VERIFICATION_STATUSES } from '@/lib/intelligence/validation';
import { FilterBar } from '@/components/intelligence/filter-bar';
import { Pagination } from '@/components/intelligence/pagination';
import { StatusBadge } from '@/components/intelligence/status-badge';
import { DeleteActionForm } from '@/components/intelligence/admin-forms';
import { SupplierDialog } from '@/components/intelligence/supplier-dialog';

export default async function AdminProvidersPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  await requireAdmin();
  const raw = searchParamsToRecord(await searchParams);
  const query = supplierQuerySchema.safeParse(raw);
  const q = query.success ? query.data : supplierQuerySchema.parse({});
  const page = await listSuppliers(q);

  return (
    <section className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-medium mb-1">{t('intelligence.adminProvidersTitle')}</h1>
          <p className="text-sm text-gray-600">{t('intelligence.adminProvidersSubtitle')}</p>
        </div>
        <SupplierDialog />
      </div>

      <FilterBar
        qValue={q.q}
        searchPlaceholder={t('intelligence.searchPlaceholder')}
        statusLabel={t('intelligence.status')}
        statuses={VERIFICATION_STATUSES.map((s) => ({ value: s, label: t(`intelligence.${s}`) }))}
        statusValue={q.verificationStatus}
        sortLabel={t('intelligence.sort')}
        sorts={[
          { value: 'name', label: t('intelligence.name') },
          { value: 'slug', label: t('intelligence.slug') },
          { value: 'createdAt', label: t('shared.created') },
          { value: 'updatedAt', label: t('shared.updated') },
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

      <Card>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-gray-600">
              <tr>
                <th className="px-4 py-2 font-medium">ID</th>
                <th className="px-4 py-2 font-medium">{t('intelligence.name')}</th>
                <th className="px-4 py-2 font-medium">{t('intelligence.category')}</th>
                <th className="px-4 py-2 font-medium">{t('intelligence.status')}</th>
                <th className="px-4 py-2 font-medium">{t('intelligence.lastVerified')}</th>
                <th className="px-4 py-2 font-medium text-right">{t('shared.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {page.rows.map((row) => (
                <tr key={row.id}>
                  <td className="px-4 py-2 text-gray-500">{row.id}</td>
                  <td className="px-4 py-2">
                    {row.logoUrl && (
                      <img src={row.logoUrl} alt="" className="mr-2 inline-block h-7 w-7 rounded border border-gray-200 bg-white object-contain align-middle" />
                    )}
                    <Link href={`/admin/providers/${row.id}`} className="text-blue-600 hover:underline">
                      {row.name}
                    </Link>
                    <div className="text-xs text-gray-500 font-mono">{row.slug}</div>
                  </td>
                  <td className="px-4 py-2 text-gray-600">{row.providerCategory ?? '—'}</td>
                  <td className="px-4 py-2">
                    <StatusBadge status={row.verificationStatus} label={t(`intelligence.${row.verificationStatus}`)} />
                  </td>
                  <td className="px-4 py-2 text-gray-600">
                    {row.lastVerifiedAt ? new Date(row.lastVerifiedAt).toISOString().slice(0, 10) : '—'}
                  </td>
                  <td className="px-4 py-2">
                    <div className="flex justify-end gap-2">
                      <SupplierDialog
                        supplier={{
                          ...row,
                          supportedModalities: Array.isArray(row.supportedModalities)
                            ? row.supportedModalities.map(String)
                            : String(row.supportedModalities ?? '')
                        }}
                      />
                      <Link href={`/admin/providers/${row.id}`}>
                        <span className="rounded-md border border-gray-200 px-2.5 py-1 text-xs hover:bg-gray-100">
                          {t('intelligence.viewDetail')}
                        </span>
                      </Link>
                      <DeleteActionForm id={row.id} kind="supplier" />
                    </div>
                  </td>
                </tr>
              ))}
              {page.rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-gray-500">
                    {t('intelligence.empty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Pagination
        basePath="/admin/providers"
        query={raw}
        page={page.page}
        totalPages={page.totalPages}
        prevLabel={t('pagination.prev')}
        nextLabel={t('pagination.next')}
      />
    </section>
  );
}
