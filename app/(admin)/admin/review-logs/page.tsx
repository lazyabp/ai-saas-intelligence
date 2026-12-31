import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { listReviewLogsPage } from '@/lib/collection/queries';
import { Pagination } from '@/components/intelligence/pagination';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 10;

function fmtDate(value: Date | string | null): string {
  if (!value) return '-';
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? '-' : d.toISOString().replace('T', ' ').slice(0, 19);
}

function parsePage(value: string | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

export default async function AdminReviewLogsPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  await requireAdmin();
  const q = searchParamsToRecord(await searchParams);
  const logs = await listReviewLogsPage({ page: parsePage(q.page), pageSize: PAGE_SIZE });

  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-medium mb-1">{t('adminNav.reviewLogs')}</h1>
        <p className="text-sm text-gray-600">
          Approval and rejection decisions recorded with reviewer, resulting price version and reason.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {t('adminNav.reviewLogs')} · {logs.total}
          </CardTitle>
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
              {logs.rows.length === 0 && (
                <tr><td colSpan={7} className="py-4 text-gray-500">No review logs yet.</td></tr>
              )}
              {logs.rows.map((log) => (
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

      <Pagination
        basePath="/admin/review-logs"
        query={{}}
        page={logs.page}
        totalPages={logs.totalPages}
        prevLabel={t('pagination.prev')}
        nextLabel={t('pagination.next')}
      />
    </section>
  );
}
