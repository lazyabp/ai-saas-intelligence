import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { IntelligenceError } from '@/lib/intelligence/service';
import { getCollectionJobDetail } from '@/lib/jobs/service';
import { JobActions } from '@/components/collection/admin-forms';

export const dynamic = 'force-dynamic';

const RETRYABLE_STATUSES = ['failed', 'dead_letter', 'cancelled'];

function fmtDate(value: string | null): string {
  if (!value) return '-';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '-' : d.toISOString().replace('T', ' ').slice(0, 19);
}

export default async function AdminJobDetailPage({
  params
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getServerT();
  await requireAdmin();

  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) notFound();

  let detail;
  try {
    detail = await getCollectionJobDetail(id);
  } catch (err) {
    if (err instanceof IntelligenceError && err.status === 404) notFound();
    throw err;
  }

  const { job, logs, queue } = detail;
  const queueState = queue.available
    ? (queue.state ?? t('adminMonitoring.notEnqueued'))
    : (queue.error ?? t('adminMonitoring.queueUnavailable'));

  const fields: [string, string][] = [
    [t('adminMonitoring.jobId'), `#${job.id}`],
    [t('adminMonitoring.jobType'), job.jobType],
    [t('adminMonitoring.status'), job.status],
    [t('adminMonitoring.priority'), String(job.priority)],
    [t('adminMonitoring.supplier'), job.supplierSlug ?? '-'],
    [t('adminMonitoring.sourceId'), job.sourceId !== null ? String(job.sourceId) : '-'],
    [t('adminMonitoring.modelId'), job.modelId !== null ? String(job.modelId) : '-'],
    [t('adminMonitoring.runIdLabel'), job.collectionRunId !== null ? String(job.collectionRunId) : '-'],
    [t('adminMonitoring.attempts'), `${job.attemptCount}/${job.maxAttempts}`],
    [t('adminMonitoring.timeout'), String(job.timeoutMs)],
    [t('adminMonitoring.worker'), job.workerId ?? '-'],
    [t('adminMonitoring.queueState'), queueState],
    [t('adminMonitoring.scheduled'), fmtDate(job.scheduledAt)],
    [t('adminMonitoring.started'), fmtDate(job.startedAt)],
    [t('adminMonitoring.finished'), fmtDate(job.finishedAt)],
    [t('adminMonitoring.created'), fmtDate(job.createdAt)],
    [t('adminMonitoring.updated'), fmtDate(job.updatedAt)]
  ];

  return (
    <section className="space-y-6">
      <div className="space-y-2">
        <Link href="/admin/monitoring" className="text-xs text-blue-700 underline">
          {t('adminMonitoring.backToMonitoring')}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-medium mb-1">
              {t('adminMonitoring.jobDetail')} <span className="font-mono">#{job.id}</span>
            </h1>
            <p className="text-sm text-gray-600">{t('adminMonitoring.subtitle')}</p>
          </div>
          <JobActions
            jobId={job.id}
            canRetry={RETRYABLE_STATUSES.includes(job.status)}
            canCancel={job.status === 'queued'}
          />
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('adminMonitoring.jobDetail')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            {fields.map(([label, value]) => (
              <div key={label} className="rounded border border-gray-100 p-2">
                <p className="text-gray-600">{label}</p>
                <p className="font-mono break-all mt-0.5">{value}</p>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-2 text-xs">
            <div>
              <p className="text-gray-600">{t('adminMonitoring.errorCode')}</p>
              <p className="font-mono text-red-700 break-all">{job.errorCode ?? '-'}</p>
            </div>
            <div>
              <p className="text-gray-600">{t('adminMonitoring.errorMessage')}</p>
              <p className="font-mono text-red-700 break-all">{job.errorMessage ?? '-'}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('adminMonitoring.payload')}</CardTitle>
        </CardHeader>
        <CardContent>
          <pre className="text-xs font-mono bg-gray-50 rounded p-3 overflow-x-auto">
            {JSON.stringify(job.payload, null, 2)}
          </pre>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {t('adminMonitoring.logs')} ({logs.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600">
                <th className="py-2 pr-3">{t('adminMonitoring.jobId')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.attempt')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.stage')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.level')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.message')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.metadata')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.worker')}</th>
                <th className="py-2">{t('adminMonitoring.created')}</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-4 text-gray-500">
                    {t('adminMonitoring.noLogs')}
                  </td>
                </tr>
              )}
              {logs.map((log) => (
                <tr key={log.id} className="border-b border-gray-100 align-top">
                  <td className="py-2 pr-3 font-mono">{log.id}</td>
                  <td className="py-2 pr-3 font-mono">{log.attempt}</td>
                  <td className="py-2 pr-3 font-mono">{log.stage}</td>
                  <td
                    className={`py-2 pr-3 font-mono ${
                      log.level === 'error'
                        ? 'text-red-700'
                        : log.level === 'warn'
                          ? 'text-amber-700'
                          : ''
                    }`}
                  >
                    {log.level}
                  </td>
                  <td className="py-2 pr-3 max-w-[280px] break-words">{log.message ?? '-'}</td>
                  <td className="py-2 pr-3 max-w-[240px] break-all font-mono text-gray-600">
                    {Object.keys(log.metadata ?? {}).length > 0 ? JSON.stringify(log.metadata) : '-'}
                  </td>
                  <td className="py-2 pr-3 font-mono break-all">{log.workerId ?? '-'}</td>
                  <td className="py-2 pr-3 font-mono">{fmtDate(log.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </section>
  );
}
