import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getUser } from '@/lib/db/queries';
import { getServerT } from '@/lib/i18n-server';
import { getEnabledLocales } from '@/lib/i18n-registry';
import { getResendFrom, isResendConfigured } from '@/lib/email/resend';
import { listEmailTemplatesForAdmin } from '@/lib/email/service';
import { EMAIL_TEMPLATE_BY_CODE } from '@/lib/email/templates';
import { EmailTemplateActions } from '@/components/intelligence/email-admin-forms';

export const dynamic = 'force-dynamic';

export default async function AdminEmailTemplatesPage() {
  const t = await getServerT();
  await requireAdmin();
  const locales = await getEnabledLocales();
  const defaultLocale = locales.find((item) => item.isDefault)?.code ?? 'en';
  const transLocales = locales.filter((item) => item.code !== defaultLocale);
  const [templates, admin] = await Promise.all([
    listEmailTemplatesForAdmin(transLocales.map((item) => item.code)),
    getUser()
  ]);
  const configured = isResendConfigured();

  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-medium mb-1">{t('adminNav.emailTemplates')}</h1>
        <p className="text-sm text-gray-600">{t('adminEmails.subtitle')}</p>
      </div>

      <Card className={configured ? '' : 'border-orange-300 bg-orange-50'}>
        <CardContent className="p-4 text-sm">
          <div className="flex items-center justify-between gap-4">
            <span className="font-medium">
              {t('adminEmails.resendStatus')}:{' '}
              <span className={configured ? 'text-green-600' : 'text-red-600'}>
                {configured ? t('adminSettings.ok') : t('adminSettings.missing')}
              </span>
            </span>
            <span className="font-mono text-xs text-gray-600">
              {t('adminEmails.from')}: {getResendFrom() || '-'}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {t('adminNav.emailTemplates')} · {templates.length}
          </CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600">
                <th className="py-2 pr-3">{t('adminEmails.code')}</th>
                <th className="py-2 pr-3">{t('adminEmails.name')}</th>
                <th className="py-2 pr-3">{t('adminMail.subject')}</th>
                <th className="py-2 pr-3">{t('adminEmails.status')}</th>
                <th className="py-2 pr-3">{t('adminEmails.variables')}</th>
                <th className="py-2">{t('adminEmails.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {templates.map((template) => {
                const variables = EMAIL_TEMPLATE_BY_CODE.get(template.code)?.variables ?? [];
                return (
                  <tr key={template.id} className="border-b border-gray-100 align-top">
                    <td className="py-2 pr-3 font-mono text-gray-700">{template.code}</td>
                    <td className="py-2 pr-3">
                      <div className="font-medium">{template.name}</div>
                      {template.description && (
                        <div className="mt-0.5 text-gray-500">{template.description}</div>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      <div>{template.subjectEn}</div>
                      {transLocales.map((loc) => {
                        const subject = template.translations?.[loc.code]?.subject;
                        return (
                          <div key={loc.code} className="mt-0.5 text-gray-500">
                            <span className="mr-1 text-[10px] uppercase text-gray-400">
                              {loc.code}
                            </span>
                            {subject || (
                              <span className="text-gray-400">
                                {t('adminI18n.statusMissing')}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={
                          template.enabled
                            ? 'text-green-600 font-medium'
                            : 'text-gray-400'
                        }
                      >
                        {template.enabled
                          ? t('adminEmails.enabled')
                          : t('adminEmails.disabled')}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-gray-500 max-w-[220px] break-words">
                      {variables.map((v) => `{{${v}}}`).join(' ')}
                    </td>
                    <td className="py-2">
                      <EmailTemplateActions
                        template={template}
                        defaultTo={admin?.email ?? ''}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </section>
  );
}
