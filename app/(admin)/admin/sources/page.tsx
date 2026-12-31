import { Card, CardContent } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { listSources, listSuppliers } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { sourceQuerySchema } from '@/lib/intelligence/validation';
import { FilterBar } from '@/components/intelligence/filter-bar';
import { Pagination } from '@/components/intelligence/pagination';
import { DeleteActionForm } from '@/components/intelligence/admin-forms';
import { SourceDialog } from '@/components/intelligence/source-dialog';

export default async function AdminSourcesPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  await requireAdmin();
  const raw = searchParamsToRecord(await searchParams);
  const parsed = sourceQuerySchema.safeParse(raw);
  const q = parsed.success ? parsed.data : sourceQuerySchema.parse({});
  const [page, allSuppliers] = await Promise.all([
    listSources(q),
    listSuppliers({ q: '', sort: 'name', order: 'asc', page: 1, pageSize: 50 })
  ]);

  return (
    <section className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-medium mb-1">{t('intelligence.adminSourcesTitle')}</h1>
          <p className="text-sm text-gray-600">{t('intelligence.adminSourcesSubtitle')}</p>
        </div>
        <SourceDialog suppliers={allSuppliers.rows.map((s) => ({ id: s.id, name: s.name }))} />
      </div>

      <FilterBar
        qValue={q.q}
        searchPlaceholder={t('intelligence.searchPlaceholder')}
        statusLabel={t('intelligence.status')}
        statuses={[]}
        sortLabel={t('intelligence.sort')}
        sorts={[{ value: 'name', label: t('intelligence.name') }]}
        sortValue="name"
        orderLabel={t('intelligence.order')}
        orders={[{ value: 'asc', label: t('intelligence.asc') }, { value: 'desc', label: t('intelligence.desc') }]}
        orderValue="asc"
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
                <th className="px-4 py-2 font-medium">{t('intelligence.supplier')}</th>
                <th className="px-4 py-2 font-medium">{t('intelligence.sourceUrl')}</th>
                <th className="px-4 py-2 font-medium">{t('intelligence.sourceType')}</th>
                <th className="px-4 py-2 font-medium text-right">{t('shared.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {page.rows.map((row) => (
                <tr key={row.id}>
                  <td className="px-4 py-2 text-gray-500">{row.id}</td>
                  <td className="px-4 py-2">{row.supplierName}</td>
                  <td className="px-4 py-2"><a href={row.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline break-all">{row.url}</a></td>
                  <td className="px-4 py-2 text-gray-600">{row.sourceType}</td>
                  <td className="px-4 py-2">
                    <div className="flex justify-end gap-2">
                      <SourceDialog
                        source={row}
                        suppliers={allSuppliers.rows.map((s) => ({ id: s.id, name: s.name }))}
                      />
                      <DeleteActionForm id={row.id} kind="source" />
                    </div>
                  </td>
                </tr>
              ))}
              {page.rows.length === 0 && (
                <tr><td colSpan={5} className="px-4 py-6 text-center text-gray-500">{t('intelligence.empty')}</td></tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Pagination
        basePath="/admin/sources"
        query={raw}
        page={page.page}
        totalPages={page.totalPages}
        prevLabel={t('pagination.prev')}
        nextLabel={t('pagination.next')}
      />
    </section>
  );
}
