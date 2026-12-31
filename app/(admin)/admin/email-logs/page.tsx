import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { listEmailLogs } from '@/lib/email/service';
import { Pagination } from '@/components/intelligence/pagination';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 20;
const STATUSES = ['sent', 'failed', 'skipped'] as const;

function fmtDate(value: Date | string | null): string {
  if (!value) return '-';
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? '-' : d.toISOString().replace('T', ' ').slice(0, 19);
}

function parsePage(value: string | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

export default async function AdminEmailLogsPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  await requireAdmin();
  const q = searchParamsToRecord(await searchParams);
  const status = STATUSES.includes(q.status as (typeof STATUSES)[number])
    ? q.status
    : undefined;
  const logs = await listEmailLogs(parsePage(q.page), PAGE_SIZE, status);

  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-medium mb-1">{t('adminNav.emailLogs')}</h1>
        <p className="text-sm text-gray-600">{t('adminEmails.logsSubtitle')}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Link
          href="/admin/email-logs"
          className={`rounded-md border px-3 py-1.5 ${
            !status ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-300 text-gray-700 hover:bg-gray-100'
          }`}
        >
          {t('shared.all')}
        </Link>
        {STATUSES.map((s) => (
          <Link
            key={s}
            href={`/admin/email-logs?status=${s}`}
            className={`rounded-md border px-3 py-1.5 ${
              status === s
                ? 'border-gray-900 bg-gray-900 text-white'
                : 'border-gray-300 text-gray-700 hover:bg-gray-100'
            }`}
          >
            {s}
          </Link>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {t('adminNav.emailLogs')} · {logs.total}
          </CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600">
                <th className="py-2 pr-3">ID</th>
                <th className="py-2 pr-3">{t('adminEmails.template')}</th>
                <th className="py-2 pr-3">{t('adminEmails.locale')}</th>
                <th className="py-2 pr-3">{t('adminEmails.recipient')}</th>
                <th className="py-2 pr-3">Subject</th>
                <th className="py-2 pr-3">{t('adminEmails.status')}</th>
                <th className="py-2 pr-3">{t('adminEmails.providerId')}</th>
                <th className="py-2 pr-3">{t('adminEmails.createdAt')}</th>
                <th className="py-2">{t('adminEmails.error')}</th>
              </tr>
            </thead>
            <tbody>
              {logs.rows.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-4 text-gray-500">
                    {t('adminEmails.noLogs')}
                  </td>
                </tr>
              )}
              {logs.rows.map((log) => (
                <tr key={log.id} className="border-b border-gray-100 align-top">
                  <td className="py-2 pr-3 font-mono">{log.id}</td>
                  <td className="py-2 pr-3 font-mono">{log.templateCode}</td>
                  <td className="py-2 pr-3">{log.locale}</td>
                  <td className="py-2 pr-3 break-all">{log.toEmail}</td>
                  <td className="py-2 pr-3 max-w-[220px] break-words">{log.subject || '-'}</td>
                  <td className="py-2 pr-3">
                    <span
                      className={
                        log.status === 'sent'
                          ? 'text-green-600 font-medium'
                          : log.status === 'failed'
                            ? 'text-red-600 font-medium'
                            : 'text-gray-500'
                      }
                    >
                      {log.status}
                    </span>
                  </td>
                  <td className="py-2 pr-3 font-mono text-[11px] text-gray-500">
                    {log.providerId ?? '-'}
                  </td>
                  <td className="py-2 pr-3 font-mono">{fmtDate(log.createdAt)}</td>
                  <td className="py-2 text-gray-600 max-w-[260px] break-words">
                    {log.error ?? '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Pagination
        basePath="/admin/email-logs"
        query={status ? { status } : {}}
        page={logs.page}
        totalPages={logs.totalPages}
        prevLabel={t('pagination.prev')}
        nextLabel={t('pagination.next')}
      />
    </section>
  );
}
