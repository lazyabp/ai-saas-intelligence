import 'server-only';
import { db } from '@/lib/db/drizzle';
import { settings } from '@/lib/db/schema';
import type { Locale } from '@/lib/i18n';
import {
  TRANSLATABLE_SETTING_KEYS,
  type TranslatableSettingKey
} from '@/lib/i18n-entities';
import {
  loadTranslationRows,
  loadTranslations,
  translateEntityValue
} from '@/lib/i18n-translations';

export const DEFAULT_SETTINGS = {
  siteName: 'API Intelligence',
  announcement: '',
  signupEnabled: true,
  homeTitle: 'AI API Pricing & Cost Intelligence',
  homeKeywords: 'ai api pricing, model costs, llm comparison, cost calculator',
  homeDescription:
    'Compare verified AI API pricing, inspect rate conditions, and estimate costs across providers and models.'
};

export type AppSettings = typeof DEFAULT_SETTINGS;

export type LocalizedSettings = {
  siteName: string;
  announcement: string;
  homeTitle: string;
  homeKeywords: string;
  homeDescription: string;
  signupEnabled: boolean;
};

/** Source-language (English) settings stored in the `settings` key/value table. */
export async function getAppSettings(): Promise<AppSettings> {
  // Single query and no module-level cache: admin settings changes take effect
  // immediately on the next request, including in long-running production processes.
  const rows = await db.select().from(settings);
  const values = new Map(rows.map((row) => [row.key, row.value]));
  const text = (key: keyof AppSettings, fallback: string) => {
    const value = values.get(key);
    return typeof value === 'string' && value.trim() ? value : fallback;
  };
  const signupEnabled = values.get('signupEnabled');
  const announcement = values.get('announcement');

  return {
    siteName: text('siteName', DEFAULT_SETTINGS.siteName),
    announcement: typeof announcement === 'string' ? announcement : '',
    signupEnabled:
      typeof signupEnabled === 'boolean'
        ? signupEnabled
        : signupEnabled !== 'false',
    homeTitle: text('homeTitle', DEFAULT_SETTINGS.homeTitle),
    homeKeywords: text('homeKeywords', DEFAULT_SETTINGS.homeKeywords),
    homeDescription: text('homeDescription', DEFAULT_SETTINGS.homeDescription)
  };
}

/**
 * Localized settings for display: prefers translations rows (fallback chain:
 * locale → fallback_code → default → en) and falls back to the English source row.
 */
export async function getLocalizedSettings(
  locale: Locale
): Promise<LocalizedSettings> {
  const [base, translations] = await Promise.all([
    getAppSettings(),
    loadTranslations({
      entityType: 'setting',
      entityIds: [...TRANSLATABLE_SETTING_KEYS],
      fields: ['value'],
      locale
    }).catch((error) => {
      console.error('[i18n] Failed to load setting translations:', error);
      return new Map<string, unknown>();
    })
  ]);

  const pick = (key: TranslatableSettingKey): string => {
    const source = base[key];
    const value = translateEntityValue(translations, 'setting', key, 'value', source);
    return typeof value === 'string' ? value : source;
  };

  return {
    siteName: pick('siteName'),
    announcement: pick('announcement'),
    homeTitle: pick('homeTitle'),
    homeKeywords: pick('homeKeywords'),
    homeDescription: pick('homeDescription'),
    signupEnabled: base.signupEnabled
  };
}

/**
 * Raw (non-fallback) setting translations for a specific locale, used by the
 * admin settings form so empty values stay visible/editable for that locale.
 */
export async function getSettingsTranslations(
  locale: Locale
): Promise<Record<TranslatableSettingKey, string>> {
  const map = await loadTranslations({
    entityType: 'setting',
    entityIds: [...TRANSLATABLE_SETTING_KEYS],
    fields: ['value'],
    locales: [locale]
  });
  const result = {} as Record<TranslatableSettingKey, string>;
  for (const key of TRANSLATABLE_SETTING_KEYS) {
    const value = map.get(`${key}.value`);
    result[key] = typeof value === 'string' ? value : '';
  }
  return result;
}

/** Batch raw setting translations for every locale (admin settings form tabs). */
export async function getSettingsTranslationsByLocale(
  locales: string[]
): Promise<Record<string, Record<TranslatableSettingKey, string>>> {
  const result: Record<string, Record<TranslatableSettingKey, string>> = {};
  for (const locale of locales) {
    const empty = {} as Record<TranslatableSettingKey, string>;
    for (const key of TRANSLATABLE_SETTING_KEYS) empty[key] = '';
    result[locale] = empty;
  }
  if (locales.length === 0) return result;
  const rows = await loadTranslationRows({
    entityType: 'setting',
    entityIds: [...TRANSLATABLE_SETTING_KEYS],
    fields: ['value'],
    locales
  });
  for (const row of rows) {
    const bucket = result[row.locale];
    if (!bucket) continue;
    if (!(row.entityId in bucket)) continue;
    bucket[row.entityId as TranslatableSettingKey] =
      typeof row.value === 'string' ? row.value : '';
  }
  return result;
}
