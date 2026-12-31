import Link from 'next/link';
import {
  Card,
  CardContent
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { requireAdmin } from '@/lib/auth/middleware';
import { listUsersForAdmin } from '@/lib/db/queries';
import { UserRowActions } from '../row-actions';
import { getServerT } from '@/lib/i18n-server';

function formatDate(value: Date | string | null) {
  const date = value instanceof Date ? value : value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime())
    ? date.toISOString().slice(0, 10)
    : '—';
}

export default async function AdminUsersPage({
  searchParams
}: {
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const t = await getServerT();
  const admin = await requireAdmin();
  const params = await searchParams;
  const q = params.q ?? '';
  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);

  const { rows, total, pageSize } = await listUsersForAdmin(q, page);
  const pages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <section className="space-y-4">
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-medium mb-1">{t('adminUsers.title')}</h1>
          <p className="text-sm text-gray-600">
            {t('adminUsers.accountsCount').replace('{n}', String(total))}
          </p>
        </div>
        <form action="/admin/users" method="get" className="flex gap-2">
          <Input
            name="q"
            defaultValue={q}
            placeholder={t('adminUsers.searchPlaceholder')}
            className="w-64"
          />
          <button
            type="submit"
            className="rounded-md border border-gray-2000 px-3 text-sm hover:bg-gray-100"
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
                <th className="px-4 py-2 font-medium">{t('adminUsers.email')}</th>
                <th className="px-4 py-2 font-medium">{t('adminUsers.platformRole')}</th>
                <th className="px-4 py-2 font-medium">{t('adminUsers.team')}</th>
                <th className="px-4 py-2 font-medium">{t('adminUsers.created')}</th>
                <th className="px-4 py-2 font-medium text-right">{t('shared.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((user) => (
                <tr
                  key={user.id}
                  className={user.deletedAt ? 'opacity-50' : 'hover:bg-gray-50/50'}
                >
                  <td className="px-4 py-2 text-gray-500">{user.id}</td>
                  <td className="px-4 py-2">
                    <div>
                      <div>{user.email}</div>
                      {user.name && user.name !== user.email && (
                        <div className="text-xs text-gray-500">{user.name}</div>
                      )}
                      {user.deletedAt && (
                        <span className="text-xs text-red-500">{t('adminUsers.deleted')}</span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2">
                    {user.platformRole === 'admin' ? (
                      <span className="text-xs text-orange-600 dark:text-orange-300 font-medium">
                        {t('adminUsers.admin')}
                      </span>
                    ) : (
                      <span className="text-xs text-gray-500">{t('adminUsers.member')}</span>
                    )}
                  </td>
                  <td className="px-4 py-2 text-gray-600">
                    {user.teamName ?? '—'}
                  </td>
                  <td className="px-4 py-2 text-gray-600">
                    {formatDate(user.createdAt)}
                  </td>
                  <td className="px-4 py-2">
                    <div className="flex justify-end">
                      <UserRowActions
                        userId={user.id}
                        platformRole={user.platformRole}
                        isSelf={user.id === admin.id}
                      />
                    </div>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-gray-500">
                    {t('adminUsers.empty')}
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
              href={`/admin/users?q=${encodeURIComponent(q)}&page=${page - 1}`}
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
              href={`/admin/users?q=${encodeURIComponent(q)}&page=${page + 1}`}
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
