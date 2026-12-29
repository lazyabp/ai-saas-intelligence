import en from './locales/en.json';
import zh from './locales/zh.json';

export type Locale = 'en' | 'zh';
export type Dict = typeof en;

// 扩充语言：在此登记 code、显示名、字典，并在 lib/locales/ 增加对应 JSON 文件即可
export const LOCALES: readonly Locale[] = ['en', 'zh'];
export const LOCALE_LABELS: Record<Locale, string> = {
  en: 'English',
  zh: '中文'
};

// 默认语言不出现在 URL 中；其它语言使用 /<code>/... 前缀
export const DEFAULT_LOCALE: Locale = 'en';
export const LOCALE_HEADER = 'x-locale';
export const PATHNAME_HEADER = 'x-pathname';

// 管理后台仍通过 NEXT_PUBLIC_APP_LOCALE 切换
export const CURRENT_LOCALE: Locale =
  process.env.NEXT_PUBLIC_APP_LOCALE?.toLowerCase() === 'zh' ? 'zh' : 'en';

if (typeof console !== 'undefined') {
  console.log(`[i18n] CURRENT_LOCALE=${CURRENT_LOCALE} (NEXT_PUBLIC_APP_LOCALE=${process.env.NEXT_PUBLIC_APP_LOCALE})`);
}

const DICTS: Record<Locale, Dict> = { en, zh: (zh as unknown) as Dict };

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

export function getLocaleFromPathname(pathname: string): Locale {
  const first = pathname.split('/')[1];
  return isLocale(first) && first !== DEFAULT_LOCALE ? first : DEFAULT_LOCALE;
}

export function stripLocalePrefix(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const segments = normalized.split('/');
  if (isLocale(segments[1]) && segments[1] !== DEFAULT_LOCALE) {
    return '/' + segments.slice(2).join('/');
  }
  return normalized;
}

export function localizedPath(path: string, locale: Locale): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  // API、管理后台、外链不做本地化
  if (
    normalized === '/api' ||
    normalized.startsWith('/api/') ||
    normalized.startsWith('/admin') ||
    /^https?:\/\//.test(normalized) ||
    normalized.startsWith('#')
  ) {
    return normalized;
  }
  // 先剥离已有语言前缀，保证对带前缀路径也幂等（避免 /zh/zh/...）
  const base = stripLocalePrefix(normalized) || '/';
  if (locale === DEFAULT_LOCALE) return base;
  return `/${locale}${base === '/' ? '' : base}`;
}

export function translate(locale: Locale, key: string, fallback?: string): string {
  const parts = key.split('.');
  let node: any = DICTS[locale];
  for (const p of parts) {
    if (node == null) return fallback ?? key;
    node = node[p];
  }
  if (typeof node !== 'string') return fallback ?? key;
  return node;
}

// 管理后台专用：始终按环境变量配置的语言返回文案
export function t(key: string, fallback?: string): string {
  return translate(CURRENT_LOCALE, key, fallback);
}
