import { asc } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { locales as localesTable } from '@/lib/db/schema';
import {
  BUILTIN_LOCALES,
  DEFAULT_LOCALE,
  setRuntimeLocaleConfigs,
  type LocaleConfig,
  type LocaleDirection
} from '@/lib/i18n';

const CACHE_TTL_MS = 60_000;
const FALLBACK_TTL_MS = 10_000;

let cache: { data: LocaleConfig[]; expiresAt: number } | null = null;
let inflight: Promise<LocaleConfig[]> | null = null;

function normalizeRows(
  rows: ReadonlyArray<{
    code: string;
    label: string;
    nativeLabel: string;
    direction: string;
    enabled: boolean;
    isDefault: boolean;
    fallbackCode: string | null;
    sortOrder: number;
  }>
): LocaleConfig[] {
  if (rows.length === 0) return BUILTIN_LOCALES.map((item) => ({ ...item }));
  const configs: LocaleConfig[] = rows.map((row) => ({
    code: row.code,
    label: row.label,
    nativeLabel: row.nativeLabel,
    direction: (row.direction === 'rtl' ? 'rtl' : 'ltr') as LocaleDirection,
    enabled: row.enabled,
    isDefault: row.isDefault,
    fallbackCode: row.fallbackCode,
    sortOrder: row.sortOrder
  }));
  const enabled = configs.filter((item) => item.enabled);
  const defaultCandidate =
    enabled.find((item) => item.isDefault) ??
    enabled.find((item) => item.code === DEFAULT_LOCALE) ??
    enabled[0] ??
    configs[0];
  return configs.map((item) => ({
    ...item,
    isDefault: item.code === defaultCandidate?.code
  }));
}

function applyRuntime(configs: LocaleConfig[]): LocaleConfig[] {
  setRuntimeLocaleConfigs(configs);
  return configs;
}

/**
 * Runtime locale registry backed by the `locales` table.
 * Cached in-process for 60s and falls back to built-in locales on any DB error,
 * so middleware and server components stay resilient during cold start.
 */
export async function getLocaleConfigs(): Promise<LocaleConfig[]> {
  if (cache && cache.expiresAt > Date.now()) return cache.data;
  if (inflight) return inflight;

  inflight = (async () => {
    try {
      const rows = await db
        .select({
          code: localesTable.code,
          label: localesTable.label,
          nativeLabel: localesTable.nativeLabel,
          direction: localesTable.direction,
          enabled: localesTable.enabled,
          isDefault: localesTable.isDefault,
          fallbackCode: localesTable.fallbackCode,
          sortOrder: localesTable.sortOrder
        })
        .from(localesTable)
        .orderBy(asc(localesTable.sortOrder), asc(localesTable.code));
      const data = applyRuntime(normalizeRows(rows));
      cache = { data, expiresAt: Date.now() + CACHE_TTL_MS };
      return data;
    } catch (error) {
      console.error(
        '[i18n] Failed to load locales from database, using built-in fallback:',
        error
      );
      const data = applyRuntime(BUILTIN_LOCALES.map((item) => ({ ...item })));
      cache = { data, expiresAt: Date.now() + FALLBACK_TTL_MS };
      return data;
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}

export async function getEnabledLocales(): Promise<LocaleConfig[]> {
  const configs = await getLocaleConfigs();
  const enabled = configs.filter((item) => item.enabled);
  return enabled.length > 0 ? enabled : configs;
}

export async function getDefaultLocale(): Promise<string> {
  const enabled = await getEnabledLocales();
  return enabled.find((item) => item.isDefault)?.code ?? DEFAULT_LOCALE;
}

export async function getLocaleConfig(code: string): Promise<LocaleConfig | null> {
  const configs = await getLocaleConfigs();
  return configs.find((item) => item.code === code) ?? null;
}

export async function isEnabledLocale(code: string | null | undefined): Promise<boolean> {
  if (!code) return false;
  const enabled = await getEnabledLocales();
  return enabled.some((item) => item.code === code);
}

/** Resolve an arbitrary locale candidate to an enabled locale, falling back to default. */
export async function resolveLocale(code: string | null | undefined): Promise<string> {
  const enabled = await getEnabledLocales();
  if (code && enabled.some((item) => item.code === code)) return code;
  return enabled.find((item) => item.isDefault)?.code ?? DEFAULT_LOCALE;
}

/** Ordered fallback chain used by dictionary and content localization. */
export async function getFallbackChain(locale: string): Promise<string[]> {
  const configs = await getLocaleConfigs();
  const enabled = configs.filter((item) => item.enabled);
  const enabledCodes = new Set(enabled.map((item) => item.code));
  const defaultLocale =
    enabled.find((item) => item.isDefault)?.code ?? DEFAULT_LOCALE;
  const chain: string[] = [];
  const push = (code?: string | null) => {
    if (code && enabledCodes.has(code) && !chain.includes(code)) chain.push(code);
  };
  push(locale);
  push(configs.find((item) => item.code === locale)?.fallbackCode);
  push(defaultLocale);
  push(DEFAULT_LOCALE);
  if (chain.length === 0) chain.push(defaultLocale);
  return chain;
}

export function invalidateLocaleCache(): void {
  cache = null;
}
