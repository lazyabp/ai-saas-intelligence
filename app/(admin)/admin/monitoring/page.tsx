import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import {
  getCollectionOverview,
  listCollectionRuns,
  listSnapshots
} from '@/lib/collection/queries';
import { getScheduleOverview } from '@/lib/jobs/scheduler';
import {
  getMonitoringOverview,
  getProviderMonitoring,
  getWorkerMonitoring,
  listFailedJobs
} from '@/lib/jobs/queries';
import { listCollectionJobs } from '@/lib/jobs/service';
import {
  COLLECTION_SUPPLIER_SLUGS,
  JOB_STATUSES,
  type JobStatus
} from '@/lib/jobs/contracts';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { Pagination } from '@/components/intelligence/pagination';
import {
  JobActions,
  MonitoringRefresh,
  TriggerCollectionForm
} from '@/components/collection/admin-forms';

export const dynamic = 'force-dynamic';

const JOB_PAGE_SIZE = 20;
const RETRYABLE_STATUSES = ['failed', 'dead_letter', 'cancelled'];

function shortHash(hash: string | null): string {
  return hash ? `${hash.slice(0, 12)}...` : '-';
}

function fmtDate(value: Date | string | null): string {
  if (!value) return '-';
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? '-' : d.toISOString().replace('T', ' ').slice(0, 19);
}

function fmtDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function fmtRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '-';
  return `${(rate * 100).toFixed(1)}%`;
}

function summarizeCapabilities(capabilities: Record<string, unknown>): string {
  const jobTypes = capabilities.jobTypes;
  if (Array.isArray(jobTypes) && jobTypes.length > 0 && jobTypes.every((v) => typeof v === 'string')) {
    return jobTypes.join(', ');
  }
  const keys = Object.keys(capabilities);
  return keys.length > 0 ? keys.join(', ') : '-';
}

function parsePage(value: string | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

export default async function AdminMonitoringPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  await requireAdmin();

  const q = searchParamsToRecord(await searchParams);
  const statusFilter = JOB_STATUSES.includes(q.status as JobStatus)
    ? (q.status as JobStatus)
    : undefined;
  const supplierFilter = (COLLECTION_SUPPLIER_SLUGS as readonly string[]).includes(q.supplierSlug ?? '')
    ? q.supplierSlug
    : undefined;
  const page = parsePage(q.page);

  const [overview, workerMonitoring, providerMonitoring, failedJobs, jobsPage, collectionOverview, runs, snapshots, scheduleOverview] =
    await Promise.all([
      getMonitoringOverview(),
      getWorkerMonitoring(),
      getProviderMonitoring(),
      listFailedJobs({ limit: 50 }),
      listCollectionJobs({
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(supplierFilter ? { supplierSlug: supplierFilter } : {}),
        limit: String(JOB_PAGE_SIZE),
        offset: String((page - 1) * JOB_PAGE_SIZE)
      }),
      getCollectionOverview(),
      listCollectionRuns({ limit: 50 }),
      listSnapshots({ limit: 50 }),
      getScheduleOverview()
    ]);

  const heartbeatWorkers = workerMonitoring.workers.filter((w) => w.heartbeatAgeMs !== null);
  const oldestHeartbeatAgeMs =
    heartbeatWorkers.length > 0
      ? Math.max(...heartbeatWorkers.map((w) => w.heartbeatAgeMs ?? 0))
      : null;
  const totalJobPages = Math.max(1, Math.ceil(jobsPage.total / JOB_PAGE_SIZE));
  const queueCounts = overview.queue.counts ?? {};
  const queueCountRows: [string, string][] = [
    ['waiting', t('adminMonitoring.waiting')],
    ['active', t('adminMonitoring.active')],
    ['delayed', t('adminMonitoring.delayed')],
    ['prioritized', t('adminMonitoring.prioritized')],
    ['completed', t('adminMonitoring.completed')],
    ['failed', t('adminMonitoring.failed')]
  ];
  const statusTabs: (JobStatus | 'all')[] = ['all', ...JOB_STATUSES];
  const jobFilterBase = supplierFilter ? `&supplierSlug=${encodeURIComponent(supplierFilter)}` : '';

  const metricCards: [string, string][] = [
    [t('adminMonitoring.activeWorkers'), String(overview.workers.active)],
    [t('adminMonitoring.offlineWorkers'), String(overview.workers.offline)],
    [t('adminMonitoring.drainingWorkers'), String(overview.workers.draining)],
    [t('adminMonitoring.heartbeatAge'), fmtDuration(oldestHeartbeatAgeMs)],
    [t('adminMonitoring.activeJobs'), String(overview.jobs.active)],
    [t('adminMonitoring.pendingJobs'), String(overview.jobs.queued)],
    [t('adminMonitoring.completedJobs'), String(overview.jobs.completed)],
    [t('adminMonitoring.failedJobsCount'), String(overview.jobs.failed)],
    [t('adminMonitoring.deadLetterJobs'), String(overview.jobs.deadLetter)],
    [t('adminMonitoring.stalledJobs'), String(overview.jobs.stalled)],
    [t('adminMonitoring.avgExecutionTime'), fmtDuration(overview.jobs.avgExecutionMs)],
    [t('adminMonitoring.retryCount'), String(overview.jobs.retries)]
  ];

  const rateCards: [string, string][] = [
    [t('adminMonitoring.providerSuccessRate'), fmtRate(overview.rates.providerSuccessRate)],
    [t('adminMonitoring.parserFailureRate'), fmtRate(overview.rates.parserFailureRate)],
    [t('adminMonitoring.validationFailureRate'), fmtRate(overview.rates.validationFailureRate)],
    [t('adminMonitoring.notificationDeliveryRate'), fmtRate(overview.rates.notificationDeliveryRate)]
  ];

  const notificationCards: [string, string][] = [
    [t('adminMonitoring.notificationsTotal'), String(overview.notifications.total)],
    [t('adminMonitoring.notificationsQueued'), String(overview.notifications.queued)],
    [t('adminMonitoring.notificationsSent'), String(overview.notifications.sent)],
    [t('adminMonitoring.notificationsFailed'), String(overview.notifications.failed)],
    [t('adminMonitoring.notificationsSkipped'), String(overview.notifications.skipped)]
  ];

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium mb-1">{t('adminNav.monitoring')}</h1>
          <p className="text-sm text-gray-600 max-w-3xl">{t('adminMonitoring.subtitle')}</p>
        </div>
        <MonitoringRefresh />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('adminMonitoring.metrics')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {metricCards.map(([label, value]) => (
              <div key={label} className="rounded-md border border-gray-100 p-3">
                <p className="text-xs text-gray-600">{label}</p>
                <p className="text-lg font-mono font-medium mt-1">{value}</p>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {rateCards.map(([label, value]) => (
              <div key={label} className="rounded-md border border-gray-100 p-3">
                <p className="text-xs text-gray-600">{label}</p>
                <p className="text-lg font-mono font-medium mt-1">{value}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('adminMonitoring.queue')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span>
                {t('adminMonitoring.queueName')}:{' '}
                <span className="font-mono">{overview.queue.queue}</span>
              </span>
              <span>
                {t('adminMonitoring.status')}:{' '}
                <span className={overview.queue.available ? 'font-mono text-green-700' : 'font-mono text-red-700'}>
                  {overview.queue.available
                    ? t('adminMonitoring.queueAvailable')
                    : `${t('adminMonitoring.queueUnavailable')}${overview.queue.error ? ` (${overview.queue.error})` : ''}`}
                </span>
              </span>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
              {queueCountRows.map(([key, label]) => (
                <div key={key} className="rounded border border-gray-100 p-2">
                  <p className="text-gray-600">{label}</p>
                  <p className="font-mono font-medium text-sm mt-0.5">{queueCounts[key] ?? 0}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('adminMonitoring.notifications')}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 text-xs">
              {notificationCards.map(([label, value]) => (
                <div key={label} className="rounded border border-gray-100 p-2">
                  <p className="text-gray-600">{label}</p>
                  <p className="font-mono font-medium text-sm mt-0.5">{value}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('adminMonitoring.workers')}</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600">
                <th className="py-2 pr-3">{t('adminMonitoring.workerId')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.status')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.concurrency')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.version')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.activeJobsPerWorker')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.heartbeatAgeCol')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.lastHeartbeat')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.registered')}</th>
                <th className="py-2">{t('adminMonitoring.capabilities')}</th>
              </tr>
            </thead>
            <tbody>
              {workerMonitoring.workers.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-4 text-gray-500">
                    {t('adminMonitoring.noWorkers')}
                  </td>
                </tr>
              )}
              {workerMonitoring.workers.map((worker) => (
                <tr key={worker.workerId} className="border-b border-gray-100">
                  <td className="py-2 pr-3 font-mono break-all">{worker.workerId}</td>
                  <td
                    className={`py-2 pr-3 ${
                      worker.effectiveStatus === 'active'
                        ? 'text-green-700'
                        : worker.effectiveStatus === 'draining'
                          ? 'text-amber-700'
                          : 'text-red-700'
                    }`}
                  >
                    {t(`adminMonitoring.workerStatus.${worker.effectiveStatus}`)}
                  </td>
                  <td className="py-2 pr-3 font-mono">{worker.concurrency}</td>
                  <td className="py-2 pr-3 font-mono">{worker.version ?? '-'}</td>
                  <td className="py-2 pr-3 font-mono">{worker.activeJobs}</td>
                  <td className="py-2 pr-3 font-mono">{fmtDuration(worker.heartbeatAgeMs)}</td>
                  <td className="py-2 pr-3 font-mono">{fmtDate(worker.lastHeartbeatAt)}</td>
                  <td className="py-2 pr-3 font-mono">{fmtDate(worker.registeredAt)}</td>
                  <td className="py-2 max-w-xs truncate" title={summarizeCapabilities(worker.capabilities)}>
                    {summarizeCapabilities(worker.capabilities)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {t('adminMonitoring.jobs')} ({jobsPage.total})
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2 text-xs">
            {statusTabs.map((s) => {
              const active = (statusFilter ?? 'all') === s;
              const href = `/admin/monitoring${s === 'all' ? '' : `?status=${s}${jobFilterBase}`}`;
              return (
                <Link
                  key={s}
                  href={href}
                  className={`px-3 py-1.5 rounded border ${
                    active
                      ? 'bg-gray-900 text-white border-gray-900'
                      : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  {t(`adminMonitoring.jobStatus.${s}`)}
                </Link>
              );
            })}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-gray-200 text-left text-gray-600">
                  <th className="py-2 pr-3">{t('adminMonitoring.jobId')}</th>
                  <th className="py-2 pr-3">{t('adminMonitoring.jobType')}</th>
                  <th className="py-2 pr-3">{t('adminMonitoring.status')}</th>
                  <th className="py-2 pr-3">{t('adminMonitoring.supplier')}</th>
                  <th className="py-2 pr-3">{t('adminMonitoring.attempts')}</th>
                  <th className="py-2 pr-3">{t('adminMonitoring.worker')}</th>
                  <th className="py-2 pr-3">{t('adminMonitoring.created')}</th>
                  <th className="py-2 pr-3">{t('adminMonitoring.error')}</th>
                  <th className="py-2">{t('adminMonitoring.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {jobsPage.jobs.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-4 text-gray-500">
                      {t('adminMonitoring.noJobs')}
                    </td>
                  </tr>
                )}
                {jobsPage.jobs.map((job) => (
                  <tr key={job.id} className="border-b border-gray-100 align-top">
                    <td className="py-2 pr-3 font-mono">
                      <Link href={`/admin/monitoring/jobs/${job.id}`} className="text-blue-700 underline">
                        #{job.id}
                      </Link>
                    </td>
                    <td className="py-2 pr-3 font-mono">{job.jobType}</td>
                    <td className="py-2 pr-3">{job.status}</td>
                    <td className="py-2 pr-3">{job.supplierSlug ?? '-'}</td>
                    <td className="py-2 pr-3 font-mono">
                      {job.attemptCount}/{job.maxAttempts}
                    </td>
                    <td className="py-2 pr-3 font-mono break-all">{job.workerId ?? '-'}</td>
                    <td className="py-2 pr-3 font-mono">{fmtDate(job.createdAt)}</td>
                    <td className="py-2 pr-3 max-w-[220px] break-words">
                      {job.errorCode ? (
                        <span className="text-red-700">
                          {job.errorCode}
                          {job.errorMessage ? `: ${job.errorMessage}` : ''}
                        </span>
                      ) : (
                        '-'
                      )}
                    </td>
                    <td className="py-2">
                      <JobActions
                        jobId={job.id}
                        canRetry={RETRYABLE_STATUSES.includes(job.status)}
                        canCancel={job.status === 'queued'}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            basePath="/admin/monitoring"
            query={{
              ...(statusFilter ? { status: statusFilter } : {}),
              ...(supplierFilter ? { supplierSlug: supplierFilter } : {})
            }}
            page={page}
            totalPages={totalJobPages}
            prevLabel={t('pagination.prev')}
            nextLabel={t('pagination.next')}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {t('adminMonitoring.failedJobs')} ({failedJobs.total})
          </CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600">
                <th className="py-2 pr-3">{t('adminMonitoring.jobId')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.jobType')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.supplier')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.status')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.attempts')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.errorCode')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.errorMessage')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.updated')}</th>
                <th className="py-2">{t('adminMonitoring.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {failedJobs.jobs.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-4 text-gray-500">
                    {t('adminMonitoring.noFailedJobs')}
                  </td>
                </tr>
              )}
              {failedJobs.jobs.map((job) => (
                <tr key={job.id} className="border-b border-gray-100 align-top">
                  <td className="py-2 pr-3 font-mono">
                    <Link href={`/admin/monitoring/jobs/${job.id}`} className="text-blue-700 underline">
                      #{job.id}
                    </Link>
                  </td>
                  <td className="py-2 pr-3 font-mono">{job.jobType}</td>
                  <td className="py-2 pr-3">{job.supplierSlug ?? '-'}</td>
                  <td className="py-2 pr-3">{job.status}</td>
                  <td className="py-2 pr-3 font-mono">
                    {job.attemptCount}/{job.maxAttempts}
                  </td>
                  <td className="py-2 pr-3 font-mono text-red-700">{job.errorCode ?? '-'}</td>
                  <td className="py-2 pr-3 max-w-[260px] break-words">{job.errorMessage ?? '-'}</td>
                  <td className="py-2 pr-3 font-mono">{fmtDate(job.updatedAt)}</td>
                  <td className="py-2">
                    <JobActions jobId={job.id} canRetry canCancel={false} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('adminMonitoring.providers')}</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600">
                <th className="py-2 pr-3">{t('adminMonitoring.provider')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.total')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.queued')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.active')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.completed')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.failed')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.deadLetter')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.cancelled')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.successRate')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.avgExecution')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.lastJobAt')}</th>
                <th className="py-2">{t('adminMonitoring.lastError')}</th>
              </tr>
            </thead>
            <tbody>
              {providerMonitoring.providers.length === 0 && (
                <tr>
                  <td colSpan={12} className="py-4 text-gray-500">
                    {t('adminMonitoring.noProviders')}
                  </td>
                </tr>
              )}
              {providerMonitoring.providers.map((provider) => (
                <tr key={provider.supplierId} className="border-b border-gray-100">
                  <td className="py-2 pr-3">
                    {provider.supplierName}{' '}
                    <span className="font-mono text-gray-500">{provider.supplierSlug}</span>
                  </td>
                  <td className="py-2 pr-3 font-mono">{provider.totalJobs}</td>
                  <td className="py-2 pr-3 font-mono">{provider.queued}</td>
                  <td className="py-2 pr-3 font-mono">{provider.active}</td>
                  <td className="py-2 pr-3 font-mono">{provider.completed}</td>
                  <td className="py-2 pr-3 font-mono">{provider.failed}</td>
                  <td className="py-2 pr-3 font-mono">{provider.deadLetter}</td>
                  <td className="py-2 pr-3 font-mono">{provider.cancelled}</td>
                  <td className="py-2 pr-3 font-mono">{fmtRate(provider.successRate)}</td>
                  <td className="py-2 pr-3 font-mono">{fmtDuration(provider.avgExecutionMs)}</td>
                  <td className="py-2 pr-3 font-mono">{fmtDate(provider.lastJobAt)}</td>
                  <td className="py-2 font-mono text-red-700">{provider.lastErrorCode ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('adminMonitoring.reviewQueue')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-4 text-sm">
          <span>
            {t('adminMonitoring.pendingCandidates')}:{' '}
            <span className="font-mono font-medium">{collectionOverview.pendingCandidates}</span>
          </span>
          <Link href="/admin/reviews?status=pending" className="text-blue-700 underline">
            {t('adminMonitoring.reviewQueueLink')}
          </Link>
          <Link href="/admin/review-logs" className="text-blue-700 underline">
            {t('adminMonitoring.reviewLogs')}
          </Link>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('adminMonitoring.scheduledCollection')}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <p className="text-gray-600">{t('adminMonitoring.schedulerEnabled')}</p>
              <p className="font-mono">
                {scheduleOverview.schedulerEnabled
                  ? t('adminMonitoring.schedulerEnabledOn')
                  : t('adminMonitoring.schedulerEnabledOff')}
              </p>
            </div>
            <div>
              <p className="text-gray-600">{t('adminMonitoring.eligibleSources')}</p>
              <p className="font-mono">{scheduleOverview.summary.eligibleSources}</p>
            </div>
            <div>
              <p className="text-gray-600">{t('adminMonitoring.scheduledQueuedActive')}</p>
              <p className="font-mono">
                {scheduleOverview.summary.scheduledQueued} / {scheduleOverview.summary.scheduledActive}
              </p>
            </div>
            <div>
              <p className="text-gray-600">{t('adminMonitoring.nextScheduledRun')}</p>
              <p className="font-mono">{fmtDate(scheduleOverview.summary.nextScheduledAt)}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('adminMonitoring.triggerCollection')}</CardTitle>
        </CardHeader>
        <CardContent>
          <TriggerCollectionForm fixtureEnabled={Boolean(process.env.COLLECTION_FIXTURE_DIR)} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('adminMonitoring.collectionRuns')}</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600">
                <th className="py-2 pr-3">{t('adminMonitoring.runId')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.supplier')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.status')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.hashChanged')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.contentHash')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.candidates')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.started')}</th>
                <th className="py-2">{t('adminMonitoring.error')}</th>
              </tr>
            </thead>
            <tbody>
              {runs.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-4 text-gray-500">
                    {t('adminMonitoring.noRuns')}
                  </td>
                </tr>
              )}
              {runs.map((run) => (
                <tr key={run.id} className="border-b border-gray-100">
                  <td className="py-2 pr-3 font-mono">{run.id}</td>
                  <td className="py-2 pr-3">{run.supplierSlug}</td>
                  <td className="py-2 pr-3">{run.status}</td>
                  <td className="py-2 pr-3">
                    {run.contentChanged ? t('adminMonitoring.yes') : t('adminMonitoring.no')}
                  </td>
                  <td className="py-2 pr-3 font-mono">{shortHash(run.contentHash)}</td>
                  <td className="py-2 pr-3 font-mono">{run.candidatesCreated}</td>
                  <td className="py-2 pr-3 font-mono">{fmtDate(run.startedAt)}</td>
                  <td className="py-2 text-red-700 max-w-xs break-words">{run.errorMessage ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('adminMonitoring.snapshots')}</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600">
                <th className="py-2 pr-3">{t('adminMonitoring.runId')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.source')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.contentHash')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.bytes')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.parser')}</th>
                <th className="py-2 pr-3">{t('adminMonitoring.parseStatus')}</th>
                <th className="py-2">{t('adminMonitoring.fetched')}</th>
              </tr>
            </thead>
            <tbody>
              {snapshots.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-4 text-gray-500">
                    {t('adminMonitoring.noSnapshots')}
                  </td>
                </tr>
              )}
              {snapshots.map((snap) => (
                <tr key={snap.id} className="border-b border-gray-100">
                  <td className="py-2 pr-3 font-mono">{snap.id}</td>
                  <td className="py-2 pr-3 max-w-xs truncate" title={snap.sourceUrl}>
                    {snap.sourceUrl}
                  </td>
                  <td className="py-2 pr-3 font-mono">{shortHash(snap.contentHash)}</td>
                  <td className="py-2 pr-3 font-mono">{snap.byteSize}</td>
                  <td className="py-2 pr-3 font-mono">{snap.parserName ?? '-'}</td>
                  <td className="py-2 pr-3">{snap.parseStatus}</td>
                  <td className="py-2 font-mono">{fmtDate(snap.fetchedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </section>
  );
}
