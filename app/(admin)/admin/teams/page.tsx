import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { requireAdmin } from '@/lib/auth/middleware';
import { listTeamsForAdmin } from '@/lib/db/queries';
import { TeamRowActions } from '../row-actions';
import { getServerT } from '@/lib/i18n-server';

const statusColors: Record<string, string> = {
  active: 'text-green-600 bg-green-50',
  trialing: 'text-blue-600 bg-blue-50',
  canceled: 'text-gray-500 bg-gray-100',
  unpaid: 'text-red-600 bg-red-50',
  past_due: 'text-orange-600 dark:text-orange-300 bg-orange-50'
};

function formatDate(value: Date | string | null | undefined) {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toISOString().slice(0, 10);
}

export default async function AdminTeamsPage({
  searchParams
}: {
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const t = await getServerT();
  await requireAdmin();
  const params = await searchParams;
  const q = params.q ?? '';
  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);
  const { rows, total, pageSize } = await listTeamsForAdmin(q, page);
  const pages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <section className="space-y-4">
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-medium mb-1">{t('adminTeams.title')}</h1>
          <p className="text-sm text-gray-600">
            {t('adminTeams.teamsCount').replace('{n}', String(total))}
          </p>
        </div>
        <form action="/admin/teams" method="get" className="flex gap-2">
          <Input
            name="q"
            defaultValue={q}
            placeholder={t('adminTeams.searchPlaceholder')}
            className="w-64"
          />
          <button
            type="submit"
            className="rounded-md border border-gray-200 px-3 text-sm hover:bg-gray-100"
          >
            {t('shared.search')}
          </button>
        </form>
      </div>

      <Card>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-gray-600">
              <tr>
                <th className="px-4 py-2 font-medium">ID</th>
                <th className="px-4 py-2 font-medium">{t('adminTeams.name')}</th>
                <th className="px-4 py-2 font-medium">{t('adminTeams.members')}</th>
                <th className="px-4 py-2 font-medium">{t('adminTeams.plan')}</th>
                <th className="px-4 py-2 font-medium">{t('shared.status')}</th>
                <th className="px-4 py-2 font-medium">{t('adminTeams.created')}</th>
                <th className="px-4 py-2 font-medium text-right">{t('shared.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((team) => (
                <tr key={team.id} className="hover:bg-gray-50/50">
                  <td className="px-4 py-2 text-gray-500">{team.id}</td>
                  <td className="px-4 py-2">
                    <Link
                      href={`/admin/teams/${team.id}`}
                      className="text-blue-600 hover:underline"
                    >
                      {team.name}
                    </Link>
                  </td>
                  <td className="px-4 py-2 text-gray-600">{team.memberCount}</td>
                  <td className="px-4 py-2 text-gray-600">
                    {team.planName ?? '—'}
                  </td>
                  <td className="px-4 py-2">
                    {team.subscriptionStatus ? (
                      <span
                        className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${
                          statusColors[team.subscriptionStatus] ??
                          'text-gray-700 bg-gray-100'
                        }`}
                      >
                        {team.subscriptionStatus}
                      </span>
                    ) : (
                      <span className="text-gray-400">{t('shared.none')}</span>
                    )}
                  </td>
                  <td className="px-4 py-2 text-gray-600">
                    {formatDate(team.createdAt)}
                  </td>
                  <td className="px-4 py-2">
                    <div className="flex justify-end">
                      <TeamRowActions teamId={team.id} />
                    </div>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-gray-500">
                    {t('adminTeams.empty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {pages > 1 && (
        <div className="flex items-center gap-3 text-sm">
          {page > 1 && (
            <Link
              href={`/admin/teams?q=${encodeURIComponent(q)}&page=${page - 1}`}
              className="rounded-md border px-3 py-1 hover:bg-gray-100"
            >
              {t('pagination.prev')}
            </Link>
          )}
          <span className="text-gray-500">
            {t('pagination.pageOf').replace('{current}', String(page)).replace('{total}', String(pages))}
          </span>
          {page < pages && (
            <Link
              href={`/admin/teams?q=${encodeURIComponent(q)}&page=${page + 1}`}
              className="rounded-md border px-3 py-1 hover:bg-gray-100"
            >
              {t('pagination.next')}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
