import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { requireAdmin } from '@/lib/auth/middleware';
import { getTeamDetailForAdmin } from '@/lib/db/queries';
import { ArrowLeft, Crown, UserCircle2, Mail } from 'lucide-react';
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
    : date.toISOString().slice(0, 10) +
        ' ' +
        date.toISOString().slice(11, 16);
}

export default async function AdminTeamDetailPage({
  params
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getServerT();
  await requireAdmin();
  const { id } = await params;
  const teamId = Number.parseInt(id, 10);
  const detail = await getTeamDetailForAdmin(teamId);

  if (!detail) {
    return (
      <section className="space-y-4">
        <Link
          href="/admin/teams"
          className="inline-flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900"
        >
          <ArrowLeft className="h-4 w-4" /> {t('adminTeamDetail.goBack')}
        </Link>
        <Card>
          <CardContent className="p-8 text-center">
            <p className="text-gray-600">{t('adminTeamDetail.notFoundLabel').replace('{id}', String(teamId))}</p>
          </CardContent>
        </Card>
      </section>
    );
  }

  const { team, members, invitationsList } = detail;

  return (
    <section className="space-y-6">
      <Link
        href="/admin/teams"
        className="inline-flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900"
      >
        <ArrowLeft className="h-4 w-4" /> {t('adminTeamDetail.goBack')}
      </Link>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <CardTitle className="text-lg">{team.name}</CardTitle>
              <p className="text-sm text-gray-500 mt-1">
                {t('adminTeamDetail.createdMeta')
                  .replace('{date}', formatDate(team.createdAt))
                  .replace('{count}', String(team.memberCount))}
              </p>
            </div>
            {team.subscriptionStatus && (
              <span
                className={`inline-block rounded px-3 py-1 text-sm font-medium ${
                  statusColors[team.subscriptionStatus] ??
                  'text-gray-700 bg-gray-100'
                }`}
              >
                {team.subscriptionStatus}
              </span>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-2 text-sm">
            <div className="flex gap-2">
              <dt className="text-gray-500 w-32 shrink-0">{t('adminTeams.plan')}</dt>
              <dd className="text-gray-900">{team.planName ?? '—'}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-gray-500 w-32 shrink-0">{t('adminTeams.stripeCustomer')}</dt>
              <dd className="font-mono text-xs text-gray-700 break-all">
                {team.stripeCustomerId ?? '—'}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-gray-500 w-32 shrink-0">{t('adminTeams.stripeSubscription')}</dt>
              <dd className="font-mono text-xs text-gray-700 break-all">
                {team.stripeSubscriptionId ?? '—'}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <UserCircle2 className="h-4 w-4" /> {t('adminTeamDetail.members')} ({members.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-gray-600">
              <tr>
                <th className="px-4 py-2 font-medium">{t('adminTeamDetail.userCol')}</th>
                <th className="px-4 py-2 font-medium">{t('adminUsers.email')}</th>
                <th className="px-4 py-2 font-medium">{t('adminTeamDetail.roleCol')}</th>
                <th className="px-4 py-2 font-medium">{t('adminTeamDetail.joined')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {members.map((m) => (
                <tr key={m.memberId}>
                  <td className="px-4 py-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">
                        {m.userName ?? t('adminTeamDetail.unnamed')}
                      </span>
                      {m.userDeletedAt && (
                        <span className="text-xs text-red-500">{t('adminUsers.deleted')}</span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2 text-gray-600">{m.userEmail}</td>
                  <td className="px-4 py-2">
                    {m.role === 'owner' ? (
                      <span className="inline-flex items-center gap-1 text-xs text-orange-600 dark:text-orange-300">
                        <Crown className="h-3 w-3" /> {t('adminTeamDetail.owner')}
                      </span>
                    ) : (
                      <span className="text-xs text-gray-600">{m.role}</span>
                    )}
                  </td>
                  <td className="px-4 py-2 text-gray-600">
                    {formatDate(m.joinedAt)}
                  </td>
                </tr>
              ))}
              {members.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-6 text-center text-gray-500">
                    {t('adminTeamDetail.noMembers')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {invitationsList.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Mail className="h-4 w-4" /> {t('adminTeamDetail.invitations')} ({invitationsList.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-600">
                <tr>
                  <th className="px-4 py-2 font-medium">{t('adminUsers.email')}</th>
                  <th className="px-4 py-2 font-medium">{t('adminTeamDetail.roleCol')}</th>
                  <th className="px-4 py-2 font-medium">{t('shared.status')}</th>
                  <th className="px-4 py-2 font-medium">{t('adminTeamDetail.invitedBy')}</th>
                  <th className="px-4 py-2 font-medium">{t('adminTeamDetail.sent')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {invitationsList.map((inv) => (
                  <tr key={inv.id}>
                    <td className="px-4 py-2">{inv.email}</td>
                    <td className="px-4 py-2 text-gray-600">{inv.role}</td>
                    <td className="px-4 py-2">
                      <span
                        className={`text-xs rounded px-2 py-0.5 ${
                          inv.status === 'pending'
                            ? 'text-yellow-700 bg-yellow-50'
                            : inv.status === 'accepted'
                              ? 'text-green-700 bg-green-50'
                              : 'text-gray-600 bg-gray-100'
                        }`}
                      >
                        {inv.status}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-gray-600">
                      {inv.invitedByName ?? '—'}
                    </td>
                    <td className="px-4 py-2 text-gray-600">
                      {formatDate(inv.invitedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </section>
  );
}
