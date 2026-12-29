'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState
} from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  getLocaleFromPathname,
  localizedPath,
  stripLocalePrefix,
  translate,
  type Locale
} from '@/lib/i18n';

type LocaleContextValue = {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  localizedHref: (path: string) => string;
  t: (key: string, fallback?: string) => string;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function LocaleProvider({
  initialLocale,
  initialPathname,
  children
}: {
  initialLocale: Locale;
  initialPathname: string;
  children: React.ReactNode;
}) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  // 只保存剥离语言前缀后的内部路径，切换语言时不会重复拼接前缀
  const [pathname, setPathname] = useState<string>(
    stripLocalePrefix(initialPathname)
  );
  const routerPathname = usePathname();
  const router = useRouter();

  // URL 是语言的唯一真相源：客户端导航或前进/后退时以浏览器地址栏为准同步
  useEffect(() => {
    const sync = () => {
      const current = window.location.pathname;
      setPathname(stripLocalePrefix(current));
      setLocaleState(getLocaleFromPathname(current));
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, [routerPathname]);

  const setLocale = useCallback(
    (next: Locale) => {
      if (next === locale) return;
      const target = `${localizedPath(pathname, next)}${window.location.search}`;
      setLocaleState(next);
      router.push(target);
    },
    [locale, pathname, router]
  );

  const localizedHref = useCallback(
    (path: string) => localizedPath(path, locale),
    [locale]
  );

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      setLocale,
      localizedHref,
      t: (key, fallback) => translate(locale, key, fallback)
    }),
    [locale, setLocale, localizedHref]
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
