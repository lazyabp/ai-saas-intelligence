import 'server-only';
import type { Metadata } from 'next';
import { hreflangFor, localizedPath } from './i18n';
import { getEnabledLocales } from './i18n-registry';
import { getServerLocale } from './i18n-server';

/**
 * Build localized SEO alternates for a page path:
 * - canonical points to the current request locale
 * - languages lists every enabled locale (hreflang alias) plus x-default -> default locale
 */
export async function buildLocalizedAlternates(
  path: string
): Promise<NonNullable<Metadata['alternates']>> {
  const [locale, locales] = await Promise.all([
    getServerLocale(),
    getEnabledLocales()
  ]);
  const defaultLocale =
    locales.find((item) => item.isDefault)?.code ?? locales[0]?.code ?? 'en';
  const languages: Record<string, string> = {};
  for (const item of locales) {
    languages[hreflangFor(item.code)] = localizedPath(path, item.code, defaultLocale);
  }
  const canonical = localizedPath(path, locale, defaultLocale);
  languages['x-default'] = localizedPath(path, defaultLocale, defaultLocale);
  return { canonical, languages };
}
