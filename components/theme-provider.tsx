'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState
} from 'react';
import { usePathname } from 'next/navigation';

export type Theme = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

type ThemeContextValue = {
  theme: Theme;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: Theme) => void;
};

const THEME_STORAGE_KEY = 'theme';
const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

function isAdminPath(pathname: string) {
  return pathname === '/admin' || pathname.startsWith('/admin/');
}

function getSystemTheme(): ResolvedTheme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function applyTheme(resolved: ResolvedTheme, forceLight = false) {
  const root = document.documentElement;
  const dark = !forceLight && resolved === 'dark';
  root.classList.toggle('dark', dark);
  root.style.colorScheme = dark ? 'dark' : 'light';
}

function parseTheme(value: string | null): Theme {
  return value === 'light' || value === 'dark' || value === 'system'
    ? value
    : 'system';
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const forceLight = isAdminPath(pathname ?? '');
  const [theme, setThemeState] = useState<Theme>('system');
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>('light');

  // 管理后台固定浅色，不随用户主题或系统偏好切换
  useEffect(() => {
    applyTheme(forceLight ? 'light' : resolvedTheme, forceLight);
  }, [forceLight, resolvedTheme]);

  useEffect(() => {
    let stored: Theme = 'system';
    try {
      stored = parseTheme(localStorage.getItem(THEME_STORAGE_KEY));
    } catch {
      // Storage may be unavailable (private mode / blocked cookies)
    }
    setThemeState(stored);
    setResolvedTheme(stored === 'system' ? getSystemTheme() : stored);
  }, []);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Storage may be unavailable
    }
    setResolvedTheme(next === 'system' ? getSystemTheme() : next);
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onMediaChange = () => {
      if (theme === 'system') setResolvedTheme(getSystemTheme());
    };
    const onStorageChange = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const next = parseTheme(event.newValue);
      setThemeState(next);
      setResolvedTheme(next === 'system' ? getSystemTheme() : next);
    };
    media.addEventListener('change', onMediaChange);
    window.addEventListener('storage', onStorageChange);
    return () => {
      media.removeEventListener('change', onMediaChange);
      window.removeEventListener('storage', onStorageChange);
    };
  }, [theme]);

  return (
    <ThemeContext.Provider
      value={{
        theme,
        resolvedTheme: forceLight ? 'light' : resolvedTheme,
        setTheme
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
