'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState
} from 'react';
import { usePathname } from 'next/navigation';
import {
  ADMIN_LOCALE_COOKIE,
  getLocaleFromPathname,
  localizedPath,
  lookupMessage,
  setRuntimeLocaleConfigs,
  stripLocalePrefix,
  type Locale,
  type LocaleConfig,
  type MessageTree
} from '@/lib/i18n';

type LocaleContextValue = {
  locale: Locale;
  locales: LocaleConfig[];
  defaultLocale: Locale;
  setLocale: (locale: Locale) => void;
  localizedHref: (path: string) => string;
  t: (key: string, fallback?: string) => string;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);

// 供无法使用 Hook 的客户端模块（如组件顶层常量）读取当前语言的翻译
let activeMessages: MessageTree = {};

export function t(key: string, fallback?: string): string {
  return lookupMessage(activeMessages, key, fallback);
}

export function LocaleProvider({
  initialLocale,
  initialPathname,
  locales,
  defaultLocale,
  messages,
  children
}: {
  initialLocale: Locale;
  initialPathname: string;
  locales: LocaleConfig[];
  defaultLocale: Locale;
  messages: MessageTree;
  children: React.ReactNode;
}) {
  // 让共享的 localizedPath/stripLocalePrefix 默认值在客户端与服务端保持一致
  setRuntimeLocaleConfigs(locales);
  activeMessages = messages;

  const localeCodes = useMemo(
    () => locales.map((item) => item.code),
    [locales]
  );

  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  // 只保存剥离语言前缀后的内部路径，切换语言时不会重复拼接前缀
  const [pathname, setPathname] = useState<string>(
    stripLocalePrefix(initialPathname, localeCodes, defaultLocale)
  );
  const routerPathname = usePathname();

  // URL 是语言的唯一真相源：客户端导航或前进/后退时以浏览器地址栏为准同步
  useEffect(() => {
    const sync = () => {
      const current = window.location.pathname;
      setPathname(stripLocalePrefix(current, localeCodes, defaultLocale));
      setLocaleState(getLocaleFromPathname(current, localeCodes, defaultLocale));
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, [routerPathname, localeCodes, defaultLocale]);

  const setLocale = useCallback(
    (next: Locale) => {
      if (next === locale) return;

      // 持久化已登录用户的语言偏好（未登录时后端会忽略）
      void fetch('/api/preferences/locale', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ locale: next }),
        keepalive: true
      }).catch(() => {});

      const currentPath = window.location.pathname;
      const isAdminPath =
        currentPath === '/admin' || currentPath.startsWith('/admin/');
      if (isAdminPath) {
        // 管理后台无语言前缀：通过 cookie 切换后刷新，依赖服务端重新取词
        document.cookie = `${ADMIN_LOCALE_COOKIE}=${encodeURIComponent(next)}; path=/; max-age=31536000; samesite=lax`;
        window.location.reload();
        return;
      }

      const target = `${localizedPath(pathname, next, defaultLocale)}${window.location.search}`;
      // Middleware rewrites /zh/<path> to the same internal route as /<path>, so a
      // soft router.push can reuse the previous locale's cached RSC payload. A full
      // document navigation guarantees server components and metadata re-render.
      window.location.assign(target);
    },
    [locale, pathname, defaultLocale]
  );

  const localizedHref = useCallback(
    (path: string) => localizedPath(path, locale, defaultLocale),
    [locale, defaultLocale]
  );

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      locales,
      defaultLocale,
      setLocale,
      localizedHref,
      t: (key, fallback) => lookupMessage(messages, key, fallback)
    }),
    [locale, locales, defaultLocale, setLocale, localizedHref, messages]
  );

  return (
    <LocaleContext.Provider value={value}>
      {children}
    </LocaleContext.Provider>
  );
}

export function useI18n(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (!ctx) {
    throw new Error('useI18n must be used within LocaleProvider');
  }
  return ctx;
}
