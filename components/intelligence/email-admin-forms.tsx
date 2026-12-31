'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Button } from '@/components/ui/button';
import { AdminDialog } from '@/components/intelligence/admin-dialog';
import { t, useI18n } from '@/components/locale-provider';
import {
  sendTestEmailAction,
  updateEmailTemplateAction
} from '@/app/(admin)/admin/email-actions';
import {
  CopySourceButton,
  LocaleTabPanel,
  LocaleTabs
} from '@/components/i18n/locale-tabs';
import {
  computeTranslationStatus,
  type TranslationStatus
} from '@/lib/i18n-coverage';
import {
  renderTemplateText,
  wrapEmailHtml
} from '@/lib/email/templates';

export type EmailTemplateFormData = {
  id: number;
  code: string;
  name: string;
  description: string | null;
  subjectEn: string;
  bodyEn: string;
  enabled: boolean;
  translations: Record<string, { subject: string; body: string }>;
};

const COPY_FIELDS = [
  { source: 'subjectEn', field: 'subject' },
  { source: 'bodyEn', field: 'body' }
];

const SAMPLE_VARIABLES: Record<string, string> = {
  appName: 'API Intelligence',
  userName: 'Test User',
  userEmail: 'test@example.com',
  inviterName: 'Admin',
  teamName: 'Demo Team',
  planName: 'Plus',
  role: 'member',
  inviteUrl: 'https://example.com/sign-up',
  signInUrl: 'https://example.com/sign-in',
  dashboardUrl: 'https://example.com/dashboard',
  pricingUrl: 'https://example.com/pricing',
  loginUrl: 'https://example.com/sign-in'
};

function SubmitButton({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" disabled={pending}>
      {pending ? pendingLabel : label}
    </Button>
  );
}

function BodyPreview({
  bodyHtml,
  locale
}: {
  bodyHtml: string;
  locale: string;
}) {
  const doc = wrapEmailHtml(
    renderTemplateText(bodyHtml, SAMPLE_VARIABLES),
    SAMPLE_VARIABLES.appName,
    locale
  );
  return (
    <iframe
      title={`preview-${locale}`}
      sandbox=""
      srcDoc={doc}
      className="h-56 w-full rounded-md border border-gray-200 bg-white"
    />
  );
}

export function EmailTemplateEditForm({
  template,
  onSuccess
}: {
  template: EmailTemplateFormData;
  onSuccess: () => void;
}) {
  const [state, formAction] = useActionState(updateEmailTemplateAction, {});
  const { locales, defaultLocale } = useI18n();
  const [active, setActive] = useState(defaultLocale);
  const transLocales = locales.filter((item) => item.code !== defaultLocale);
  const [bodies, setBodies] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = { [defaultLocale]: template.bodyEn };
    for (const loc of transLocales) {
      init[loc.code] = template.translations?.[loc.code]?.body ?? '';
    }
    return init;
  });

  useEffect(() => {
    if (state.success) onSuccess();
  }, [state.success, onSuccess]);

  const sourceValues: Record<string, unknown> = {
    subject: template.subjectEn,
    body: template.bodyEn
  };
  const statuses: Record<string, TranslationStatus> = {};
  for (const loc of transLocales) {
    const tr = template.translations?.[loc.code];
    statuses[loc.code] = computeTranslationStatus(sourceValues, {
      subject: tr?.subject ?? '',
      body: tr?.body ?? ''
    });
  }

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="id" value={template.id} />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-xs">
          <span className="mb-1 block font-medium text-gray-700">{t('adminEmails.name')}</span>
          <input
            name="name"
            required
            maxLength={160}
            defaultValue={template.name}
            className="w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm"
          />
        </label>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input
            type="checkbox"
            name="enabled"
            defaultChecked={template.enabled}
            className="h-4 w-4 rounded border-gray-300"
          />
          {t('adminEmails.enabled')}
        </label>
      </div>

      <label className="block text-xs">
        <span className="mb-1 block font-medium text-gray-700">{t('adminEmails.description')}</span>
        <input
          name="description"
          maxLength={500}
          defaultValue={template.description ?? ''}
          className="w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm"
        />
      </label>

      <LocaleTabs
        locales={locales}
        value={active}
        onChange={setActive}
        statuses={statuses}
        sourceLocale={defaultLocale}
      >
        <LocaleTabPanel code={defaultLocale}>
          <div className="space-y-3">
            <label className="block text-xs">
              <span className="mb-1 block font-medium text-gray-700">
                {t('adminMail.subject')}
              </span>
              <input
                name="subjectEn"
                maxLength={255}
                defaultValue={template.subjectEn}
                className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="block text-xs">
              <span className="mb-1 block font-medium text-gray-700">
                {t('adminMail.body')}
              </span>
              <textarea
                name="bodyEn"
                rows={5}
                defaultValue={template.bodyEn}
                onInput={(e) =>
                  setBodies((prev) => ({
                    ...prev,
                    [defaultLocale]: e.currentTarget.value
                  }))
                }
                className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 font-mono text-xs"
              />
            </label>
            <BodyPreview
              bodyHtml={bodies[defaultLocale] ?? template.bodyEn}
              locale={defaultLocale}
            />
          </div>
        </LocaleTabPanel>
        {transLocales.map((loc) => {
          const tr = template.translations?.[loc.code];
          const dir = loc.direction === 'rtl' ? 'rtl' : 'ltr';
          return (
            <LocaleTabPanel key={loc.code} code={loc.code}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-gray-500">
                  {t('adminI18n.fallbackHint')}
                </p>
                <CopySourceButton targetLocale={loc.code} fields={COPY_FIELDS} />
              </div>
              <div className="space-y-3">
                <label className="block text-xs">
                  <span className="mb-1 block font-medium text-gray-700">
                    {t('adminMail.subject')} · {loc.nativeLabel}
                  </span>
                  <input
                    name={`tr.${loc.code}.subject`}
                    maxLength={255}
                    defaultValue={tr?.subject ?? ''}
                    placeholder={t('adminI18n.fallbackHint')}
                    lang={loc.code}
                    dir={dir}
                    className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-sm"
                  />
                </label>
                <label className="block text-xs">
                  <span className="mb-1 block font-medium text-gray-700">
                    {t('adminMail.body')} · {loc.nativeLabel}
                  </span>
                  <textarea
                    name={`tr.${loc.code}.body`}
                    rows={5}
                    defaultValue={tr?.body ?? ''}
                    placeholder={t('adminI18n.fallbackHint')}
                    lang={loc.code}
                    dir={dir}
                    onInput={(e) =>
                      setBodies((prev) => ({
                        ...prev,
                        [loc.code]: e.currentTarget.value
                      }))
                    }
                    className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </label>
                <BodyPreview
                  bodyHtml={bodies[loc.code] ?? tr?.body ?? ''}
                  locale={loc.code}
                />
              </div>
            </LocaleTabPanel>
          );
        })}
      </LocaleTabs>

      {state.error && <p className="text-xs text-red-600">{state.error}</p>}

      <div className="flex justify-end">
        <SubmitButton
          label={t('adminEmails.save')}
          pendingLabel={t('shared.savingNow')}
        />
      </div>
    </form>
  );
}

export function EmailTestForm({
  code,
  defaultTo,
  onSuccess
}: {
  code: string;
  defaultTo: string;
  onSuccess: () => void;
}) {
  const [state, formAction] = useActionState(sendTestEmailAction, {});
  const { locale: currentLocale, locales } = useI18n();

  useEffect(() => {
    if (state.success) onSuccess();
  }, [state.success, onSuccess]);

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="code" value={code} />
      <label className="block text-xs">
        <span className="mb-1 block font-medium text-gray-700">{t('adminEmails.to')}</span>
        <input
          name="to"
          type="email"
          required
          defaultValue={defaultTo}
          className="w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm"
        />
      </label>
      <label className="block text-xs">
        <span className="mb-1 block font-medium text-gray-700">{t('adminEmails.locale')}</span>
        <select
          name="locale"
          defaultValue={currentLocale}
          className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-sm"
        >
          {locales.map((item) => (
            <option key={item.code} value={item.code}>
              {item.nativeLabel || item.label}
            </option>
          ))}
        </select>
      </label>
      <p className="text-xs text-gray-500">{t('adminEmails.testingHint')}</p>
      {state.error && <p className="text-xs text-red-600">{state.error}</p>}
      {state.success && <p className="text-xs text-green-600">{state.success}</p>}
      <div className="flex justify-end">
        <SubmitButton
          label={t('adminEmails.send')}
          pendingLabel={t('adminEmails.sending')}
        />
      </div>
    </form>
  );
}

export function EmailTemplateActions({
  template,
  defaultTo
}: {
  template: EmailTemplateFormData;
  defaultTo: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <AdminDialog
        triggerLabel={t('adminEmails.edit')}
        title={t('adminEmails.edit')}
        subtitle={template.code}
        icon="pencil"
        variant="outline"
      >
        {(onSuccess) => (
          <EmailTemplateEditForm template={template} onSuccess={onSuccess} />
        )}
      </AdminDialog>
      <AdminDialog
        triggerLabel={t('adminEmails.test')}
        title={`${t('adminEmails.test')} · ${template.code}`}
        icon="publish"
        variant="outline"
      >
        {(onSuccess) => (
          <EmailTestForm
            code={template.code}
            defaultTo={defaultTo}
            onSuccess={onSuccess}
          />
        )}
      </AdminDialog>
    </div>
  );
}
