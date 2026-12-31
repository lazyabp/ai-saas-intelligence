import Link from 'next/link';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle
} from '@/components/ui/card';
import {
  getAdminStats,
  listUsersForAdmin
} from '@/lib/db/queries';
import { listSubscriptionsForAdmin } from '@/lib/payments/stripe';
import { Users, Building2, CreditCard, Layers, TrendingUp, UserPlus } from 'lucide-react';
import { getServerT } from '@/lib/i18n-server';

const statusColors: Record<string, string> = {
  active: 'text-green-600 bg-green-50',
  trialing: 'text-blue-600 bg-blue-50',
  canceled: 'text-gray-500 bg-gray-100',
  unpaid: 'text-red-600 bg-red-50',
  past_due: 'text-orange-600 dark:text-orange-300 bg-orange-50'
};

function formatMoney(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

export default async function AdminOverviewPage() {
  const t = await getServerT();
  const [stats, recentUsers, stripeSubs] = await Promise.all([
    getAdminStats(),
    listUsersForAdmin('', 1),
    listSubscriptionsForAdmin(5)
  ]);

  const cards = [
    {
      label: t('adminOverview.users'),
      value: stats.users,
      sub: t('adminOverview.todayNew').replace('{n}', String(stats.todayNewUsers)),
      href: '/admin/users',
      icon: Users
    },
    {
      label: t('adminOverview.teams'),
      value: stats.teams,
      sub: t('adminOverview.paid').replace('{n}', String(stats.activeSubscriptions)),
      href: '/admin/teams',
      icon: Building2
    },
    {
      label: t('adminOverview.mrr'),
      value: formatMoney(stats.mrrCents),
      sub: t('adminOverview.monthlyRecurring'),
      href: '/admin/orders',
      icon: TrendingUp
    },
    {
      label: t('adminOverview.plans'),
      value: stats.plans,
      sub: t('adminOverview.available'),
      href: '/admin/plans',
      icon: Layers
    }
  ];

  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-medium mb-1">{t('adminOverview.title')}</h1>
        <p className="text-sm text-gray-600">
          {t('adminOverview.realtimeStats')}
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((card) => (
          <Link key={card.label} href={card.href} className="group">
            <Card className="h-full hover:border-gray-400 hover:shadow-sm transition-all">
              <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
                <CardTitle className="text-sm font-medium text-gray-600">
                  {card.label}
                </CardTitle>
                <card.icon className="h-4 w-4 text-gray-400 group-hover:text-gray-600" />
              </CardHeader>
              <CardContent>
                <p className="text-3xl font-medium">{card.value}</p>
                <p className="text-xs text-gray-500 mt-1">{card.sub}</p>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      <div className="grid lg:grid-cols-3 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('adminOverview.subscriptionBreakdown')}</CardTitle>
          </CardHeader>
          <CardContent>
            {Object.keys(stats.subscriptionByStatus).length === 0 ? (
              <p className="text-sm text-gray-500">{t('adminOverview.noTeams')}</p>
            ) : (
              <ul className="space-y-2">
                {Object.entries(stats.subscriptionByStatus).map(([key, value]) => (
                  <li
                    key={key}
                    className="flex items-center justify-between text-sm"
                  >
                    <span
                      className={`capitalize rounded px-2 py-0.5 ${
                        statusColors[key] ?? 'text-gray-700 bg-gray-100'
                      }`}
                    >
                      {key.replace('_', ' ')}
                    </span>
                    <span className="font-medium">{value}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <UserPlus className="h-4 w-4" /> {t('adminOverview.newestUsers')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {recentUsers.rows.length === 0 ? (
              <p className="text-sm text-gray-500">No users yet.</p>
            ) : (
              <ul className="divide-y divide-gray-100 text-sm">
                {recentUsers.rows.slice(0, 8).map((user) => (
                  <li key={user.id} className="py-2 flex justify-between gap-4">
                    <div className="truncate">
                      <Link
                        href="/admin/users"
                        className="hover:underline text-gray-900"
                      >
                        {user.email}
                      </Link>
                      {user.platformRole === 'admin' && (
                        <span className="ml-2 text-xs text-orange-600 dark:text-orange-300">admin</span>
                      )}
                      {user.deletedAt && (
                        <span className="ml-2 text-xs text-red-500">deleted</span>
                      )}
                    </div>
                    <span className="text-gray-500 shrink-0">
                      {user.teamName ?? t('adminOverview.noTeamLabel')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <CreditCard className="h-4 w-4" /> {t('adminOverview.liveStripeSubs')}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {stripeSubs.rows.length === 0 ? (
            <div className="p-4 text-sm text-gray-500">
              {t('adminOverview.stripeEmpty')}
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-600">
                <tr>
                  <th className="px-4 py-2 font-medium">{t('adminOrders.customer')}</th>
                  <th className="px-4 py-2 font-medium">{t('adminOrders.plan')}</th>
                  <th className="px-4 py-2 font-medium">{t('shared.status')}</th>
                  <th className="px-4 py-2 font-medium">{t('adminOrders.amount')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {stripeSubs.rows.map((sub) => (
                  <tr key={sub.id}>
                    <td className="px-4 py-2">{sub.customerEmail ?? sub.customerId}</td>
                    <td className="px-4 py-2 text-gray-600">
                      {sub.planName ?? '—'}
                    </td>
                    <td className="px-4 py-2">
                      <span
                        className={`rounded px-2 py-0.5 text-xs ${
                          statusColors[sub.status] ?? 'text-gray-700 bg-gray-100'
                        }`}
                      >
                        {sub.status}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-gray-600">
                      {sub.amountCents === null
                        ? '—'
                        : `${(sub.amountCents / 100).toFixed(2)} ${sub.currency?.toUpperCase() ?? 'USD'}${sub.interval ? ' / ' + sub.interval : ''}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
