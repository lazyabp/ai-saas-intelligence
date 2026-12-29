import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { t } from '@/lib/i18n';
import { listModels, listSuppliers } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { listReviewQueue } from '@/lib/collection/review-state';
import { listReviewLogs } from '@/lib/collection/queries';
import { ReviewDecisionForm } from '@/components/collection/admin-forms';

export const dynamic = 'force-dynamic';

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

function fmtDate(value: Date | string | null): string {
  if (!value) return '-';
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? '-' : d.toISOString().replace('T', ' ').slice(0, 19);
}

export default async function AdminReviewsPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdmin();
  const q = searchParamsToRecord(await searchParams);
  const status = ['pending', 'approved', 'rejected'].includes(q.status ?? '')
    ? q.status
    : 'pending';
  const [candidates, logs, suppliers, models] = await Promise.all([
    listReviewQueue({ status, limit: 100 }),
    listReviewLogs({ limit: 50 }),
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
          <CardTitle className="text-base">Change candidates ({status})</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {candidates.length === 0 && (
            <p className="text-sm text-gray-500">No {status} candidates.</p>
          )}
          {candidates.map((c) => {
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

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Review logs</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600">
                <th className="py-2 pr-3">ID</th>
                <th className="py-2 pr-3">Candidate</th>
                <th className="py-2 pr-3">Decision</th>
                <th className="py-2 pr-3">Price version</th>
                <th className="py-2 pr-3">Reviewer</th>
                <th className="py-2 pr-3">Created</th>
                <th className="py-2">Reason</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 && (
                <tr><td colSpan={7} className="py-4 text-gray-500">No review logs yet.</td></tr>
              )}
              {logs.map((log) => (
                <tr key={log.id} className="border-b border-gray-100">
                  <td className="py-2 pr-3 font-mono">{log.id}</td>
                  <td className="py-2 pr-3 font-mono">#{log.candidateId}</td>
                  <td className="py-2 pr-3">{log.decision}</td>
                  <td className="py-2 pr-3 font-mono">{log.resultingPriceVersionId ?? '-'}</td>
                  <td className="py-2 pr-3 font-mono">#{log.reviewerUserId}</td>
                  <td className="py-2 pr-3 font-mono">{fmtDate(log.createdAt)}</td>
                  <td className="py-2 text-gray-600">{log.reason ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </section>
  );
}
