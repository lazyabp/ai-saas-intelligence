'use client';

import { useActionState, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { saveSettings } from '../actions';
import { t, useI18n } from '@/components/locale-provider';
import {
  CopySourceButton,
  LocaleTabPanel,
  LocaleTabs
} from '@/components/i18n/locale-tabs';
import {
  computeTranslationStatus,
  type TranslationStatus
} from '@/lib/i18n-coverage';

type ActionState = { error?: string; success?: string };

type SettingsSource = {
  siteName: string;
  announcement: string;
  signupEnabled: boolean;
  homeTitle: string;
  homeKeywords: string;
  homeDescription: string;
};

const COPY_FIELDS = [
  { source: 'siteName', field: 'siteName' },
  { source: 'announcement', field: 'announcement' },
  { source: 'homeTitle', field: 'homeTitle' },
  { source: 'homeKeywords', field: 'homeKeywords' },
  { source: 'homeDescription', field: 'homeDescription' }
];

const FIELD_DEFS = [
  {
    key: 'siteName',
    labelKey: 'adminSettings.siteName',
    maxLength: 60,
    multiline: false,
    placeholderKey: ''
  },
  {
    key: 'announcement',
    labelKey: 'adminSettings.announcement',
    maxLength: 280,
    multiline: false,
    placeholderKey: 'adminSettings.announcementPlaceholder'
  },
  {
    key: 'homeTitle',
    labelKey: 'adminSettings.homeTitle',
    maxLength: 120,
    multiline: false,
    placeholderKey: 'adminSettings.homeTitlePlaceholder'
  },
  {
    key: 'homeKeywords',
    labelKey: 'adminSettings.homeKeywords',
    maxLength: 280,
    multiline: false,
    placeholderKey: 'adminSettings.homeKeywordsPlaceholder'
  },
  {
    key: 'homeDescription',
    labelKey: 'adminSettings.homeDescription',
    maxLength: 280,
    multiline: true,
    placeholderKey: 'adminSettings.homeDescriptionPlaceholder'
  }
] as const;

export function SettingsForm({
  source,
  translations
}: {
  source: SettingsSource;
  translations: Record<string, Record<string, string>>;
}) {
  const [state, action, isPending] = useActionState<ActionState, FormData>(
    saveSettings,
    {}
  );
  const { locales, defaultLocale } = useI18n();
  const [active, setActive] = useState(defaultLocale);
  const transLocales = locales.filter((item) => item.code !== defaultLocale);

  const sourceValues: Record<string, unknown> = {
    siteName: source.siteName,
    announcement: source.announcement,
    homeTitle: source.homeTitle,
    homeKeywords: source.homeKeywords,
    homeDescription: source.homeDescription
  };
  const statuses: Record<string, TranslationStatus> = {};
  for (const loc of transLocales) {
    statuses[loc.code] = computeTranslationStatus(
      sourceValues,
      translations[loc.code] ?? {}
    );
  }

  function renderFields(
    values: Record<string, string>,
    namePrefix: string | null,
    locale?: { code: string; direction: string }
  ) {
    return FIELD_DEFS.map((field) => {
      const id = `${field.key}-${locale?.code ?? 'source'}`;
      const name = namePrefix ? `${namePrefix}.${field.key}` : field.key;
      const value = values[field.key] ?? '';
      const placeholder = field.placeholderKey
        ? t(field.placeholderKey)
        : locale
          ? t('adminI18n.fallbackHint')
          : '';
      return (
        <div key={field.key}>
          <Label htmlFor={id}>{t(field.labelKey)}</Label>
          {field.multiline ? (
            <textarea
              id={id}
              name={name}
              rows={3}
              maxLength={field.maxLength}
              defaultValue={value}
              placeholder={placeholder}
              lang={locale?.code}
              dir={locale ? (locale.direction === 'rtl' ? 'rtl' : 'ltr') : undefined}
              className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
            />
          ) : (
            <Input
              id={id}
              name={name}
              maxLength={field.maxLength}
              defaultValue={value}
              placeholder={placeholder}
              lang={locale?.code}
              dir={locale ? (locale.direction === 'rtl' ? 'rtl' : 'ltr') : undefined}
            />
          )}
        </div>
      );
    });
  }

  return (
    <form action={action} className="space-y-5">
      <div>
        <Label htmlFor="signupEnabled">{t('adminSettings.signupEnabled')}</Label>
        <select
          id="signupEnabled"
          name="signupEnabled"
          defaultValue={source.signupEnabled ? 'true' : 'false'}
          className="flex h-10 w-full max-w-xs rounded-md border border-input bg-transparent px-3 text-sm"
        >
          <option value="true">{t('adminSettings.enabled')}</option>
          <option value="false">{t('adminSettings.disabled')}</option>
        </select>
      </div>

      <div>
        <h3 className="mb-1 text-sm font-medium text-gray-800">
          {t('adminSettings.homepageSeo')}
        </h3>
        <p className="mb-4 text-xs text-gray-500">
          {t('adminSettings.homepageSeoHint')} {t('adminI18n.fallbackHint')}
        </p>

        <LocaleTabs
          locales={locales}
          value={active}
          onChange={setActive}
          statuses={statuses}
          sourceLocale={defaultLocale}
        >
          <LocaleTabPanel code={defaultLocale}>
            <div className="space-y-4">
              {renderFields(source as unknown as Record<string, string>, null)}
            </div>
          </LocaleTabPanel>
          {transLocales.map((loc) => (
            <LocaleTabPanel key={loc.code} code={loc.code}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-gray-500">
                  {t('adminI18n.fallbackHint')}
                </p>
                <CopySourceButton
                  targetLocale={loc.code}
                  fields={COPY_FIELDS}
                />
              </div>
              <div className="space-y-4">
                {renderFields(translations[loc.code] ?? {}, `tr.${loc.code}`, loc)}
              </div>
            </LocaleTabPanel>
          ))}
        </LocaleTabs>
      </div>

      {state?.error && <p className="text-sm text-red-500">{state.error}</p>}
      {state?.success && (
        <p className="text-sm text-green-600">{state.success}</p>
      )}

      <Button type="submit" disabled={isPending}>
        {isPending ? t('shared.savingNow') : t('adminSettings.save')}
      </Button>
    </form>
  );
}
