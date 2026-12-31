'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import useSWR, { mutate } from 'swr';
import {
  Activity,
  ArrowRight,
  Bell,
  Calculator,
  CreditCard,
  Gauge,
  GitCompareArrows,
  Layers3,
  LogOut,
  Menu,
  Moon,
  Search,
  Settings2,
  ShieldCheck,
  Sun,
  Table2,
  X
} from 'lucide-react';
import { useI18n } from '@/components/locale-provider';
import { LocaleSwitcher } from '@/components/locale-switcher';
import { useTheme } from '@/components/theme-provider';
import { signOut } from '@/app/(login)/actions';
import type { PublicUser } from '@/lib/db/schema';
import type { LocalizedSettings } from '@/lib/settings';
import { stripLocalePrefix } from '@/lib/i18n';
import { CompareProvider, CompareTray } from './compare';

const fetcher = (url: string) => fetch(url).then((res) => res.json());

const NAV = [
  { href: '/', icon: Gauge, key: 'overview' },
  { href: '/providers', icon: Layers3, key: 'providers' },
  { href: '/models', icon: Table2, key: 'models' },
  { href: '/compare', icon: GitCompareArrows, key: 'compare' },
  { href: '/calculator', icon: Calculator, key: 'calculator' },
  { href: '/pricing', icon: CreditCard, key: 'pricing' },
  { href: '/changes', icon: Activity, key: 'changes' }
] as const;

const PERSONAL = [
  { href: '/dashboard', icon: Bell, key: 'dashboard' },
  { href: '/methodology', icon: ShieldCheck, key: 'methodology' },
  { href: '/about', icon: Settings2, key: 'about' }
] as const;

function normalizePath(pathname: string): string {
  const stripped = stripLocalePrefix(pathname);
  return stripped === '' ? '/' : stripped;
}

export function PublicShell({ children }: { children: React.ReactNode }) {
  const { t, localizedHref, locale } = useI18n();
  const pathname = usePathname() ?? '/';
  const active = normalizePath(pathname);
  const hideSidebar = active === '/compare';
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { data: user } = useSWR<PublicUser>('/api/user', fetcher);
  const { data: siteSettings } = useSWR<LocalizedSettings>(
    `/api/site-settings?locale=${locale}`,
    fetcher
  );
  const siteName = siteSettings?.siteName ?? 'API Intelligence';

  const dark = resolvedTheme === 'dark';

  async function handleSignOut() {
    await signOut();
    mutate('/api/user');
    router.push(localizedHref('/'));
  }

  function handleSearch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = query.trim();
    router.push(q ? `${localizedHref('/models')}?q=${encodeURIComponent(q)}` : localizedHref('/models'));
    setMobileOpen(false);
  }

  return (
    <CompareProvider>
    <div className={`ui-workbench${dark ? ' dark' : ''}`}>
      <div className="app-frame">
        <header className="topbar">
          <Link href={localizedHref('/')} className="brand">
            <span className="brand-mark"><Activity size={18} /></span>
            <span className="brand-name">{siteName}</span>
          </Link>
          <nav className="top-nav" aria-label="Primary navigation">
            {NAV.map((item) => (
              <Link key={item.href} href={localizedHref(item.href)}>
                {t(`workbench.${item.key}`)}
              </Link>
            ))}
          </nav>
          <div className="top-actions">
            <form className="top-search" onSubmit={handleSearch} role="search">
              <Search size={15} />
              <input
                aria-label={t('workbench.search')}
                placeholder={t('workbench.search')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <kbd>↵</kbd>
            </form>
            <LocaleSwitcher />
            <button
              type="button"
              className="icon-button"
              aria-label={t('workbench.theme')}
              onClick={() => setTheme(dark ? 'light' : 'dark')}
            >
              {dark ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            {user ? (
              <div className="top-actions">
                <Link href={localizedHref('/dashboard')} className="signin">
                  {t('workbench.dashboard')}
                </Link>
                {user.platformRole === 'admin' && (
                  <Link href={localizedHref('/admin')} className="signin">
                    {t('workbench.admin')}
                  </Link>
                )}
                <form action={handleSignOut}>
                  <button type="submit" className="icon-button" aria-label={t('workbench.signOut')} title={t('workbench.signOut')}>
                    <LogOut size={16} />
                  </button>
                </form>
              </div>
            ) : (
              <Link href={localizedHref('/sign-in')} className="signin">
                {t('workbench.signIn')} <ArrowRight size={14} />
              </Link>
            )}
            <button
              type="button"
              className="icon-button mobile-menu"
              onClick={() => setMobileOpen(!mobileOpen)}
              aria-label={t('workbench.menu')}
            >
              {mobileOpen ? <X size={19} /> : <Menu size={19} />}
            </button>
          </div>
          {mobileOpen && (
            <div className="mobile-nav">
              {[...NAV, ...PERSONAL].map((item) => (
                <Link key={item.href} href={localizedHref(item.href)} onClick={() => setMobileOpen(false)}>
                  <item.icon size={17} />
                  {t(`workbench.${item.key}`)}
                </Link>
              ))}
              {!user && (
                <Link href={localizedHref('/sign-in')} onClick={() => setMobileOpen(false)}>
                  <ArrowRight size={17} />
                  {t('workbench.signIn')}
                </Link>
              )}
            </div>
          )}
        </header>

        <div className={`workspace${hideSidebar ? ' no-sidebar' : ''}`}>
          {!hideSidebar && (
          <aside className="sidebar" aria-label="Sidebar navigation">
            <div className="side-label">{t('workbench.workspace')}</div>
            <div className="side-links">
              {NAV.map((item) => (
                <Link key={item.href} href={localizedHref(item.href)} className={active === item.href ? 'active' : ''}>
                  <item.icon size={16} />
                  {t(`workbench.${item.key}`)}
                  {active === item.href && <span className="side-dot" />}
                </Link>
              ))}
            </div>
            <div className="side-label side-second">{t('workbench.personal')}</div>
            <div className="side-links">
              {PERSONAL.map((item) => (
                <Link key={item.href} href={localizedHref(item.href)}>
                  <item.icon size={16} />
                  {t(`workbench.${item.key}`)}
                </Link>
              ))}
              {user?.platformRole === 'admin' && (
                <Link href={localizedHref('/admin')}>
                  <Settings2 size={16} />
                  {t('workbench.admin')}
                </Link>
              )}
            </div>
            <div className="side-bottom">
              <div className="side-status"><span className="status-dot" />{t('workbench.dataNote')}</div>
              <div className="side-user">
                <div className="avatar">AI</div>
                <div>
                  <strong>{user ? (user.name || user.email.split('@')[0]) : siteName}</strong>
                  <small>{user ? t('workbench.dashboard') : t('workbench.dataNote')}</small>
                </div>
              </div>
            </div>
          </aside>
          )}
          <main className="main-area">{children}</main>
        </div>

        <footer className="app-footer">
          <span>{siteName} <span className="footer-dot">·</span> {t('workbench.footer')}</span>
          <div>
            <Link href={localizedHref('/methodology')}>{t('workbench.methodology')}</Link>
            <Link href={localizedHref('/about')}>{t('workbench.about')}</Link>
            <span>{t('workbench.disclaimer')}</span>
          </div>
        </footer>
      </div>
      <CompareTray />
    </div>
    </CompareProvider>
  );
}
