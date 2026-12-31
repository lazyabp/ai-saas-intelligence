import type enJson from './locales/en.json';

export type Dict = typeof enJson;
export type MessageTree = Record<string, unknown>;
export type Locale = string;
export type LocaleDirection = 'ltr' | 'rtl';

export type LocaleConfig = {
  code: string;
  label: string;
  nativeLabel: string;
  direction: LocaleDirection;
  enabled: boolean;
  isDefault: boolean;
  fallbackCode: string | null;
  sortOrder: number;
};

// 默认语言不出现在 URL 中；其它语言使用 /<code>/... 前缀
export const DEFAULT_LOCALE: Locale = 'en';
export const LOCALE_HEADER = 'x-locale';
export const PATHNAME_HEADER = 'x-pathname';
export const ADMIN_LOCALE_COOKIE = 'admin_locale';

// 内置兜底语言清单：数据库 locales 表不可用时使用（也是开发环境配置基线）
export const BUILTIN_LOCALES: readonly LocaleConfig[] = [
  {
    code: 'en',
    label: 'English',
    nativeLabel: 'English',
    direction: 'ltr',
    enabled: true,
    isDefault: true,
    fallbackCode: null,
    sortOrder: 0
  },
  {
    code: 'zh',
    label: 'Chinese',
    nativeLabel: '中文',
    direction: 'ltr',
    enabled: true,
    isDefault: false,
    fallbackCode: null,
    sortOrder: 1
  }
];

// 兼容旧引用：内置语言 code 与显示名
export const LOCALES: readonly string[] = BUILTIN_LOCALES.map((item) => item.code);
export const LOCALE_LABELS: Record<string, string> = Object.fromEntries(
  BUILTIN_LOCALES.map((item) => [item.code, item.nativeLabel])
);

// 语言 code 不能占用这些路由首段，避免 /ja/... 与业务路由冲突
const RESERVED_PREFIXES = new Set([
  'admin',
  'api',
  '_next',
  'favicon.ico',
  'models',
  'providers',
  'calculator',
  'compare',
  'changes',
  'methodology',
  'about',
  'pricing',
  'dashboard',
  'sign-in',
  'sign-up',
  'auth'
]);
export const LOCALE_CODE_PATTERN = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

export function isLocaleCode(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return LOCALE_CODE_PATTERN.test(value) && !RESERVED_PREFIXES.has(value);
}

export function isLocale(value: unknown, codes: readonly string[] = LOCALES): value is string {
  return typeof value === 'string' && codes.includes(value);
}

// 运行时语言配置（由服务端 registry 在加载 locales 后写入；客户端由 LocaleProvider 传入）
let runtimeDefaultLocale: string = DEFAULT_LOCALE;
let runtimeLocaleCodes: string[] = [...LOCALES];

export function setRuntimeLocaleConfigs(
  configs: readonly Pick<LocaleConfig, 'code' | 'enabled' | 'isDefault'>[]
): void {
  if (configs.length === 0) return;
  const enabled = configs.filter((item) => item.enabled !== false);
  if (enabled.length === 0) return;
  runtimeLocaleCodes = enabled.map((item) => item.code);
  runtimeDefaultLocale = enabled.find((item) => item.isDefault)?.code ?? enabled[0].code;
}

export function getRuntimeLocaleCodes(): readonly string[] {
  return runtimeLocaleCodes;
}

export function getRuntimeDefaultLocale(): string {
  return runtimeDefaultLocale;
}

export function getLocaleFromPathname(
  pathname: string,
  codes: readonly string[] = runtimeLocaleCodes,
  defaultLocale: string = runtimeDefaultLocale
): Locale {
  const first = pathname.split('/')[1];
  return first && first !== defaultLocale && isLocale(first, codes)
    ? first
    : defaultLocale;
}

export function stripLocalePrefix(
  path: string,
  codes: readonly string[] = runtimeLocaleCodes,
  defaultLocale: string = runtimeDefaultLocale
): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const segments = normalized.split('/');
  const first = segments[1];
  if (first && first !== defaultLocale && isLocale(first, codes)) {
    return '/' + segments.slice(2).join('/');
  }
  return normalized;
}

export function localizedPath(
  path: string,
  locale: Locale,
  defaultLocale: string = runtimeDefaultLocale
): string {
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
  const base =
    stripLocalePrefix(normalized, runtimeLocaleCodes, defaultLocale) || '/';
  if (locale === defaultLocale) return base;
  return `/${locale}${base === '/' ? '' : base}`;
}

const HREFLANG_ALIASES: Record<string, string> = {
  en: 'en',
  zh: 'zh-CN'
};

export function hreflangFor(code: string): string {
  return HREFLANG_ALIASES[code] ?? code;
}

export function lookupMessage(
  messages: MessageTree | null | undefined,
  key: string,
  fallback?: string
): string {
  if (!messages) return fallback ?? key;
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (node == null || typeof node !== 'object') return fallback ?? key;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : (fallback ?? key);
}

export function deepMergeMessages(
  base: MessageTree,
  override: MessageTree
): MessageTree {
  const result: MessageTree = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const prev = result[key];
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      prev &&
      typeof prev === 'object' &&
      !Array.isArray(prev)
    ) {
      result[key] = deepMergeMessages(
        prev as MessageTree,
        value as MessageTree
      );
    } else {
      result[key] = value;
    }
  }
  return result;
}
