import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { listModels, listSuppliers } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { listReviewQueuePage } from '@/lib/collection/review-state';
import { ReviewDecisionForm } from '@/components/collection/admin-forms';
import { Pagination } from '@/components/intelligence/pagination';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 10;

type ProposedPrice = {
  rawModelId?: string;
  rateType?: string;
  amount?: string;
  currency?: string;
  billingUnit?: string;
  unitQuantity?: string;
  conditions?: { key: string; value: unknown }[];
  sourceUrl?: string;
};

function parsePage(value: string | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

export default async function AdminReviewsPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  await requireAdmin();
  const q = searchParamsToRecord(await searchParams);
  const status = ['pending', 'approved', 'rejected'].includes(q.status ?? '')
    ? q.status
    : 'pending';
  const page = parsePage(q.page);
  const [queue, suppliers, models] = await Promise.all([
    listReviewQueuePage({ status, page, pageSize: PAGE_SIZE }),
    listSuppliers({ q: '', sort: 'name', order: 'asc', page: 1, pageSize: 50 }),
    listModels({ q: '', sort: 'modelName', order: 'asc', page: 1, pageSize: 100 })
  ]);
  const supplierName = new Map(suppliers.rows.map((s) => [s.id, s.name]));
  const modelsBySupplier = new Map<number, { id: number; label: string }[]>();
  for (const m of models.rows) {
    const list = modelsBySupplier.get(m.supplierId) ?? [];
    list.push({ id: m.id, label: `${m.modelId} (${m.modelName})` });
    modelsBySupplier.set(m.supplierId, list);
  }

  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-medium mb-1">{t('adminNav.reviews')}</h1>
        <p className="text-sm text-gray-600">
          Auto-collected prices stay pending until an administrator approves them. Rejection never modifies current prices.
        </p>
      </div>

      <div className="flex gap-2 text-xs">
        {['pending', 'approved', 'rejected'].map((s) => (
          <Link
            key={s}
            href={`/admin/reviews?status=${s}`}
            className={`px-3 py-1.5 rounded border ${
              status === s
                ? 'bg-gray-900 text-white border-gray-900'
                : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
            }`}
          >
            {s}
          </Link>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Change candidates ({status}) · {queue.total}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {queue.rows.length === 0 && (
            <p className="text-sm text-gray-500">No {status} candidates.</p>
          )}
          {queue.rows.map((c) => {
            const price = (c.proposedPrice ?? {}) as ProposedPrice;
            return (
              <div key={c.id} className="border border-gray-200 rounded-md p-4 space-y-2">
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  <span className="font-mono font-medium">#{c.id}</span>
                  <span>{supplierName.get(c.supplierId) ?? c.supplierId}</span>
                  <span className="font-mono">{price.rawModelId ?? 'unlinked'}</span>
                  <span className="font-mono">{price.rateType}</span>
                  <span className="font-mono">
                    {price.amount} {price.currency} / {price.billingUnit} ({price.unitQuantity})
                  </span>
                  <span className="rounded bg-amber-50 text-amber-800 px-1.5 py-0.5">
                    {c.changeType}
                  </span>
                  <span className="text-gray-500">{status}</span>
                </div>
                <div className="text-xs text-gray-600">
                  Conditions:{' '}
                  <span className="font-mono">
                    {(price.conditions ?? [])
                      .map((cond) => `${cond.key}=${JSON.stringify(cond.value)}`)
                      .join(', ') || 'none'}
                  </span>
                </div>
                <div className="text-xs text-gray-500 break-all">
                  Source: {price.sourceUrl ?? '-'} · Snapshot #{c.snapshotId} · Run #{c.collectionRunId}
                </div>
                {c.status === 'pending' && (
                  <ReviewDecisionForm
                    candidateId={c.id}
                    models={modelsBySupplier.get(c.supplierId) ?? []}
                  />
                )}
                {c.reviewNote && <div className="text-xs text-gray-600">Note: {c.reviewNote}</div>}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Pagination
        basePath="/admin/reviews"
        query={{ status }}
        page={queue.page}
        totalPages={queue.totalPages}
        prevLabel={t('pagination.prev')}
        nextLabel={t('pagination.next')}
      />
    </section>
  );
}
