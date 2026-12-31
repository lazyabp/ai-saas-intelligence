import 'server-only';
import { headers, cookies } from 'next/headers';
import {
  ADMIN_LOCALE_COOKIE,
  DEFAULT_LOCALE,
  LOCALE_HEADER,
  PATHNAME_HEADER,
  type Locale,
  type LocaleConfig,
  type LocaleDirection,
  type MessageTree
} from './i18n';
import { getEnabledLocales, getLocaleConfigs } from './i18n-registry';
import { getMessagesForLocale, getTranslator } from './i18n-dictionary';

// 前端与会员中心：由 middleware 根据 URL 前缀注入的 x-locale 决定（URL 为唯一真相源）
// 管理后台无语言前缀，按 admin_locale cookie（无效时回退默认语言）
export async function getServerLocale(): Promise<Locale> {
  const headerStore = await headers();
  const pathname = headerStore.get(PATHNAME_HEADER) ?? '';
  const enabled = await getEnabledLocales();
  const codes = enabled.map((item) => item.code);
  const defaultLocale =
    enabled.find((item) => item.isDefault)?.code ?? DEFAULT_LOCALE;

  if (pathname.startsWith('/admin')) {
    const cookieStore = await cookies();
    const value = cookieStore.get(ADMIN_LOCALE_COOKIE)?.value;
    return value && codes.includes(value) ? value : defaultLocale;
  }

  const value = headerStore.get(LOCALE_HEADER);
  return value && codes.includes(value) ? value : defaultLocale;
}

export async function getServerPathname(): Promise<string> {
  const headerStore = await headers();
  return headerStore.get(PATHNAME_HEADER) ?? '/';
}

export async function getServerT(): Promise<
  (key: string, fallback?: string) => string
> {
  const locale = await getServerLocale();
  return getTranslator(locale);
}

export type ServerLocaleContext = {
  locale: Locale;
  locales: LocaleConfig[];
  defaultLocale: Locale;
  direction: LocaleDirection;
  messages: MessageTree;
};

/** One-shot locale context for the root layout: enabled locales, direction and merged messages. */
export async function getServerLocaleContext(): Promise<ServerLocaleContext> {
  const locale = await getServerLocale();
  const configs = await getLocaleConfigs();
  const enabled = configs.filter((item) => item.enabled);
  const locales = enabled.length > 0 ? enabled : configs;
  const defaultLocale =
    locales.find((item) => item.isDefault)?.code ?? DEFAULT_LOCALE;
  const config = configs.find((item) => item.code === locale);
  const direction: LocaleDirection =
    config?.direction === 'rtl' ? 'rtl' : 'ltr';
  const messages = await getMessagesForLocale(locale);
  return { locale, locales, defaultLocale, direction, messages };
}
