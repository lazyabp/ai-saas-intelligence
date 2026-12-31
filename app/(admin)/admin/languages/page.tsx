import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { listLocaleRows } from '@/lib/i18n-locale-admin';
import {
  AddLanguageDialog,
  LanguageRowActions
} from '@/components/intelligence/language-admin-forms';

export const dynamic = 'force-dynamic';

export default async function AdminLanguagesPage() {
  const t = await getServerT();
  await requireAdmin();
  const rows = await listLocaleRows();
  const allCodes = rows.map((row) => row.code);

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mb-1 text-2xl font-medium">{t('adminLanguages.title')}</h1>
          <p className="text-sm text-gray-600">{t('adminLanguages.subtitle')}</p>
        </div>
        <AddLanguageDialog allCodes={allCodes} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {t('adminLanguages.title')} · {rows.length}
          </CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {rows.length === 0 ? (
            <p className="text-sm text-gray-500">{t('adminLanguages.noLanguages')}</p>
          ) : (
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-gray-200 text-left text-gray-600">
                  <th className="py-2 pr-3">{t('adminLanguages.code')}</th>
                  <th className="py-2 pr-3">{t('adminLanguages.nativeLabel')}</th>
                  <th className="py-2 pr-3">{t('adminLanguages.label')}</th>
                  <th className="py-2 pr-3">{t('adminLanguages.direction')}</th>
                  <th className="py-2 pr-3">{t('adminLanguages.status')}</th>
                  <th className="py-2 pr-3">{t('adminLanguages.fallback')}</th>
                  <th className="py-2 pr-3">{t('adminLanguages.sortOrder')}</th>
                  <th className="py-2">{t('adminLanguages.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.code} className="border-b border-gray-100 align-middle">
                    <td className="py-2 pr-3 font-mono text-gray-700">
                      {row.code}
                      {row.isDefault && (
                        <span className="ml-1.5 rounded bg-gray-900 px-1.5 py-0.5 text-[10px] font-sans text-white">
                          {t('adminLanguages.defaultBadge')}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3 font-medium">{row.nativeLabel}</td>
                    <td className="py-2 pr-3 text-gray-600">{row.label}</td>
                    <td className="py-2 pr-3 text-gray-600">
                      {row.direction === 'rtl'
                        ? t('adminLanguages.rtl')
                        : t('adminLanguages.ltr')}
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={
                          row.enabled
                            ? 'font-medium text-green-600'
                            : 'text-gray-400'
                        }
                      >
                        {row.enabled
                          ? t('adminLanguages.enabled')
                          : t('adminLanguages.disabled')}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-mono text-gray-600">
                      {row.fallbackCode ?? '—'}
                    </td>
                    <td className="py-2 pr-3 text-gray-600">{row.sortOrder}</td>
                    <td className="py-2">
                      <LanguageRowActions
                        locale={{
                          code: row.code,
                          label: row.label,
                          nativeLabel: row.nativeLabel,
                          direction: row.direction,
                          enabled: row.enabled,
                          isDefault: row.isDefault,
                          fallbackCode: row.fallbackCode,
                          sortOrder: row.sortOrder
                        }}
                        allCodes={allCodes}
                      />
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
