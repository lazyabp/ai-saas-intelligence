import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { listModels, listSuppliers } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { modelQuerySchema, VERIFICATION_STATUSES } from '@/lib/intelligence/validation';
import { FilterBar } from '@/components/intelligence/filter-bar';
import { Pagination } from '@/components/intelligence/pagination';
import { StatusBadge } from '@/components/intelligence/status-badge';
import { DeleteActionForm } from '@/components/intelligence/admin-forms';
import { ModelDialog } from '@/components/intelligence/model-dialog';

const PAGE_SIZE = 50;

export default async function AdminModelsPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  await requireAdmin();
  const raw = searchParamsToRecord(await searchParams);
  const parsed = modelQuerySchema.safeParse(raw);
  const q = parsed.success ? parsed.data : modelQuerySchema.parse({});
  const [page, allSuppliers] = await Promise.all([
    listModels(q),
    listSuppliers({ q: '', sort: 'name', order: 'asc', page: 1, pageSize: PAGE_SIZE })
  ]);

  return (
    <section className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-medium mb-1">{t('intelligence.adminModelsTitle')}</h1>
          <p className="text-sm text-gray-600">{t('intelligence.adminModelsSubtitle')}</p>
        </div>
        <ModelDialog suppliers={allSuppliers.rows.map((s) => ({ id: s.id, name: s.name }))} />
      </div>

      <FilterBar
        qValue={q.q}
        searchPlaceholder={t('intelligence.searchPlaceholder')}
        statusLabel={t('intelligence.status')}
        statuses={VERIFICATION_STATUSES.map((s) => ({ value: s, label: t(`intelligence.${s}`) }))}
        statusValue={q.verificationStatus}
        sortLabel={t('intelligence.sort')}
        sorts={[
          { value: 'modelName', label: t('intelligence.modelName') },
          { value: 'modelId', label: t('intelligence.modelId') },
          { value: 'slug', label: t('intelligence.slug') },
          { value: 'createdAt', label: t('shared.created') },
          { value: 'lastVerifiedAt', label: t('intelligence.lastVerified') }
        ]}
        sortValue={q.sort}
        orderLabel={t('intelligence.order')}
        orders={[{ value: 'asc', label: t('intelligence.asc') }, { value: 'desc', label: t('intelligence.desc') }]}
        orderValue={q.order}
        perPageLabel={t('intelligence.apply')}
        pageSize={q.pageSize}
        applyLabel={t('intelligence.apply')}
        extra={
          <select name="supplierId" defaultValue={q.supplierId ? String(q.supplierId) : ''} className="h-9 rounded-md border border-gray-200 bg-white px-2 text-sm" aria-label={t('intelligence.supplier')}>
            <option value="">{t('intelligence.supplier')}</option>
            {allSuppliers.rows.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        }
      />

      <Card>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-gray-600">
              <tr>
                <th className="px-4 py-2 font-medium">ID</th>
                <th className="px-4 py-2 font-medium">{t('intelligence.modelName')}</th>
                <th className="px-4 py-2 font-medium">{t('intelligence.supplier')}</th>
                <th className="px-4 py-2 font-medium">{t('intelligence.modelId')}</th>
                <th className="px-4 py-2 font-medium">{t('intelligence.status')}</th>
                <th className="px-4 py-2 font-medium text-right">{t('shared.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {page.rows.map((row) => (
                <tr key={row.id}>
                  <td className="px-4 py-2 text-gray-500">{row.id}</td>
                  <td className="px-4 py-2">
                    <Link href={`/admin/models/${row.id}`} className="text-blue-600 hover:underline">
                      {row.modelName}
                    </Link>
                    <div className="text-xs text-gray-500 font-mono">{row.slug}</div>
                  </td>
                  <td className="px-4 py-2 text-gray-600">{row.supplierName}</td>
                  <td className="px-4 py-2 font-mono text-xs">{row.modelId}</td>
                  <td className="px-4 py-2">
                    <StatusBadge status={row.verificationStatus} label={t(`intelligence.${row.verificationStatus}`)} />
                  </td>
                  <td className="px-4 py-2">
                    <div className="flex justify-end gap-2">
                      <ModelDialog
                        model={{
                          ...row,
                          inputModalities: Array.isArray(row.inputModalities) ? row.inputModalities.map(String) : String(row.inputModalities ?? ''),
                          outputModalities: Array.isArray(row.outputModalities) ? row.outputModalities.map(String) : String(row.outputModalities ?? '')
                        }}
                        suppliers={allSuppliers.rows.map((s) => ({ id: s.id, name: s.name }))}
                      />
                      <Link href={`/admin/models/${row.id}`}>
                        <span className="rounded-md border border-gray-200 px-2.5 py-1 text-xs hover:bg-gray-100">
                          {t('intelligence.viewDetail')}
                        </span>
                      </Link>
                      <DeleteActionForm id={row.id} kind="model" />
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
        basePath="/admin/models"
        query={raw}
        page={page.page}
        totalPages={page.totalPages}
        prevLabel={t('pagination.prev')}
        nextLabel={t('pagination.next')}
      />
    </section>
  );
}
