import 'server-only';
import { headers } from 'next/headers';
import {
  CURRENT_LOCALE,
  DEFAULT_LOCALE,
  LOCALE_HEADER,
  PATHNAME_HEADER,
  isLocale,
  translate,
  type Locale
} from './i18n';

// 前端与会员中心：由 middleware 根据 URL 前缀注入的 x-locale 决定（URL 为唯一真相源）
// 管理后台无语言前缀，仍按配置语言 CURRENT_LOCALE
export async function getServerLocale(): Promise<Locale> {
  const headerStore = await headers();
  const pathname = headerStore.get(PATHNAME_HEADER) ?? '';
  if (pathname.startsWith('/admin')) return CURRENT_LOCALE;

  const value = headerStore.get(LOCALE_HEADER);
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

export async function getServerPathname(): Promise<string> {
  const headerStore = await headers();
  return headerStore.get(PATHNAME_HEADER) ?? '/';
}

export async function getServerT(): Promise<
  (key: string, fallback?: string) => string
> {
  const locale = await getServerLocale();
  return (key, fallback) => translate(locale, key, fallback);
}
