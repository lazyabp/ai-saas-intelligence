import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import {
  getCollectionOverview,
  listCollectionRuns,
  listSnapshots
} from '@/lib/collection/queries';
import { getScheduleOverview } from '@/lib/jobs/scheduler';
import { TriggerCollectionForm } from '@/components/collection/admin-forms';

export const dynamic = 'force-dynamic';

function shortHash(hash: string | null): string {
  return hash ? `${hash.slice(0, 12)}...` : '-';
}

function fmtDate(value: Date | string | null): string {
  if (!value) return '-';
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? '-' : d.toISOString().replace('T', ' ').slice(0, 19);
}

export default async function AdminMonitoringPage() {
  const t = await getServerT();
  await requireAdmin();
  const [overview, runs, snapshots, scheduleOverview] = await Promise.all([
    getCollectionOverview(),
    listCollectionRuns({ limit: 50 }),
    listSnapshots({ limit: 50 }),
    getScheduleOverview()
  ]);

  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-medium mb-1">{t('adminNav.monitoring')}</h1>
        <p className="text-sm text-gray-600">
          Official pricing collection runs, raw snapshot history and content hashes. Collection never publishes prices directly.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[
          ['Collection runs', overview.totalRuns],
          ['Raw snapshots', overview.totalSnapshots],
          ['Pending candidates', overview.pendingCandidates]
        ].map(([label, value]) => (
          <Card key={String(label)}>
            <CardContent className="p-4">
              <p className="text-xs text-gray-600">{label}</p>
              <p className="text-2xl font-mono font-medium mt-1">{value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Scheduled collection</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <p className="text-gray-600">Scheduler auto-sync</p>
              <p className="font-mono">{scheduleOverview.schedulerEnabled ? 'enabled' : 'disabled'}</p>
            </div>
            <div>
              <p className="text-gray-600">Eligible sources</p>
              <p className="font-mono">{scheduleOverview.summary.eligibleSources}</p>
            </div>
            <div>
              <p className="text-gray-600">Queued / active</p>
              <p className="font-mono">
                {scheduleOverview.summary.scheduledQueued} / {scheduleOverview.summary.scheduledActive}
              </p>
            </div>
            <div>
              <p className="text-gray-600">Next scheduled run</p>
              <p className="font-mono">{fmtDate(scheduleOverview.summary.nextScheduledAt)}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Trigger collection</CardTitle>
        </CardHeader>
        <CardContent>
          <TriggerCollectionForm fixtureEnabled={Boolean(process.env.COLLECTION_FIXTURE_DIR)} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Collection runs</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600">
                <th className="py-2 pr-3">ID</th>
                <th className="py-2 pr-3">Supplier</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Hash changed</th>
                <th className="py-2 pr-3">Content hash</th>
                <th className="py-2 pr-3">Candidates</th>
                <th className="py-2 pr-3">Started</th>
                <th className="py-2">Error</th>
              </tr>
            </thead>
            <tbody>
              {runs.length === 0 && (
                <tr><td colSpan={8} className="py-4 text-gray-500">No collection runs yet.</td></tr>
              )}
              {runs.map((run) => (
                <tr key={run.id} className="border-b border-gray-100">
                  <td className="py-2 pr-3 font-mono">{run.id}</td>
                  <td className="py-2 pr-3">{run.supplierSlug}</td>
                  <td className="py-2 pr-3">{run.status}</td>
                  <td className="py-2 pr-3">{run.contentChanged ? 'yes' : 'no'}</td>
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
          <CardTitle className="text-base">Snapshot history</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600">
                <th className="py-2 pr-3">ID</th>
                <th className="py-2 pr-3">Source</th>
                <th className="py-2 pr-3">Content hash</th>
                <th className="py-2 pr-3">Bytes</th>
                <th className="py-2 pr-3">Parser</th>
                <th className="py-2 pr-3">Parse status</th>
                <th className="py-2">Fetched</th>
              </tr>
            </thead>
            <tbody>
              {snapshots.length === 0 && (
                <tr><td colSpan={7} className="py-4 text-gray-500">No snapshots yet.</td></tr>
              )}
              {snapshots.map((snap) => (
                <tr key={snap.id} className="border-b border-gray-100">
                  <td className="py-2 pr-3 font-mono">{snap.id}</td>
                  <td className="py-2 pr-3 max-w-xs truncate" title={snap.sourceUrl}>{snap.sourceUrl}</td>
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
