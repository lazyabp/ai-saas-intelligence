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

// Database plan copy is authored in English; translate known seed copy for zh,
// and fall back to the original DB text for custom/admin-authored plans.
const PLAN_TEXT_ZH: Record<string, string> = {
  base: '基础版',
  plus: '进阶版',
  pro: '专业版',
  'base subscription plan': '基础订阅套餐',
  'plus subscription plan': '进阶订阅套餐',
  'pro subscription plan': '专业订阅套餐',
  'unlimited usage': '无限用量',
  'unlimited workspace members': '无限工作区成员',
  'email support': '邮件支持',
  'everything in base, and:': '包含基础版全部功能，以及：',
  'verything in base, and:': '包含基础版全部功能，以及：',
  'early access to new features': '抢先体验新功能',
  '24/7 support + slack access': '7×24 小时支持 + Slack 通道'
};

export function localizePlanText(text: string, locale: Locale): string {
  if (locale !== 'zh') return text;
  return PLAN_TEXT_ZH[text.trim().replace(/\s+/g, ' ').toLowerCase()] ?? text;
}

export type BilingualSettings = {
  siteName: string;
  siteNameZh?: string | null;
  announcement: string;
  announcementZh?: string | null;
  homeTitle: string;
  homeTitleZh?: string | null;
  homeKeywords: string;
  homeKeywordsZh?: string | null;
  homeDescription: string;
  homeDescriptionZh?: string | null;
  signupEnabled?: boolean;
};

/** Pick the active locale's settings, falling back to the English/default value. */
export function localizeSettings<T extends BilingualSettings>(
  settings: T,
  locale: Locale
) {
  const zh = locale === 'zh';
  return {
    siteName: zh ? settings.siteNameZh || settings.siteName : settings.siteName,
    announcement: zh
      ? settings.announcementZh || settings.announcement
      : settings.announcement,
    homeTitle: zh ? settings.homeTitleZh || settings.homeTitle : settings.homeTitle,
    homeKeywords: zh
      ? settings.homeKeywordsZh || settings.homeKeywords
      : settings.homeKeywords,
    homeDescription: zh
      ? settings.homeDescriptionZh || settings.homeDescription
      : settings.homeDescription,
    signupEnabled: settings.signupEnabled ?? true
  };
}

export type LocalizablePlan = {
  id?: number;
  name: string;
  description: string | null;
  features: unknown;
  nameZh?: string | null;
  descriptionZh?: string | null;
  featuresZh?: unknown;
};

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/** Resolve admin-authored bilingual plan copy, falling back to known seed translations. */
export function localizePlan<T extends LocalizablePlan>(
  plan: T,
  locale: Locale
): { name: string; description: string | null; features: string[] } {
  const enFeatures = asStringArray(plan.features);
  if (locale !== 'zh') {
    return {
      name: plan.name,
      description: plan.description,
      features: enFeatures
    };
  }
  const zhFeatures = asStringArray(plan.featuresZh);
  return {
    name: plan.nameZh?.trim() || localizePlanText(plan.name, 'zh'),
    description: plan.descriptionZh?.trim()
      ? plan.descriptionZh
      : plan.description
        ? localizePlanText(plan.description, 'zh')
        : null,
    features: (zhFeatures.length > 0 ? zhFeatures : enFeatures).map((f) =>
      localizePlanText(f, 'zh')
    )
  };
}
