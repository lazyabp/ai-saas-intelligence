'use client';

import Link from 'next/link';
import { use, useState, Suspense } from 'react';
import { usePathname } from 'next/navigation';
import '../ui-workbench.css';
import { PublicShell } from '@/components/ui-workbench/shell';
import { Button } from '@/components/ui/button';
import { CircleIcon, Home, LogOut, LayoutDashboard } from 'lucide-react';
import type { LocalizedSettings } from '@/lib/settings';
import { stripLocalePrefix } from '@/lib/i18n';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { signOut } from '@/app/(login)/actions';
import { useRouter } from 'next/navigation';
import type { PublicUser } from '@/lib/db/schema';
import useSWR, { mutate } from 'swr';
import { useI18n } from '@/components/locale-provider';
import { LocaleSwitcher } from '@/components/locale-switcher';
import { ThemeToggle } from '@/components/theme-toggle';

const fetcher = (url: string) => fetch(url).then((res) => res.json());

function UserMenu() {
  const { t, localizedHref } = useI18n();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const { data: user } = useSWR<PublicUser>('/api/user', fetcher);
  const router = useRouter();

  async function handleSignOut() {
    await signOut();
    mutate('/api/user');
    router.push(localizedHref('/'));
  }

  if (!user) {
    return (
      <>
        <Link
          href={localizedHref('/pricing')}
          className="text-sm font-medium text-gray-700 hover:text-gray-900"
        >
          {t('nav.pricing')}
        </Link>
        <Button asChild className="rounded-full">
          <Link href={localizedHref('/sign-up')}>{t('auth.signUp')}</Link>
        </Button>
      </>
    );
  }

  const isAdmin = user.platformRole === 'admin';

  return (
    <DropdownMenu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
      <DropdownMenuTrigger id="user-menu-trigger">
        <Avatar className="cursor-pointer size-9">
          <AvatarImage
            src={`https://api.dicebear.com/11.x/jonna-kids/svg?seed=${encodeURIComponent(user.name || user.email)}`}
            alt={user.name || user.email}
          />
          <AvatarFallback>
            {user.email.slice(0, 2).toUpperCase()}
          </AvatarFallback>
        </Avatar>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        id="user-menu-menu"
        aria-labelledby="user-menu-trigger"
        align="end"
        className="flex flex-col gap-1 min-w-[180px]"
      >
        <DropdownMenuItem className="cursor-pointer">
          <Link href={localizedHref('/dashboard')} className="flex w-full items-center">
            <Home className="mr-2 h-4 w-4" />
            <span>{t('nav.dashboard')}</span>
          </Link>
        </DropdownMenuItem>
        {isAdmin && (
          <DropdownMenuItem className="cursor-pointer">
            <Link href={localizedHref('/admin')} className="flex w-full items-center">
              <LayoutDashboard className="mr-2 h-4 w-4" />
              <span>{t('nav.admin')}</span>
            </Link>
          </DropdownMenuItem>
        )}
        <form action={handleSignOut} className="w-full">
          <button type="submit" className="flex w-full">
            <DropdownMenuItem className="w-full flex-1 cursor-pointer">
              <LogOut className="mr-2 h-4 w-4" />
              <span>{t('nav.signOut')}</span>
            </DropdownMenuItem>
          </button>
        </form>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Header() {
  const { localizedHref, t, locale } = useI18n();
  const { data: settings } = useSWR<LocalizedSettings>(
    `/api/site-settings?locale=${locale}`,
    fetcher
  );
  const siteName = settings?.siteName ?? 'API Intelligence';
  return (
    <header className="border-b border-gray-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex justify-between items-center">
        <Link href={localizedHref('/')} className="flex items-center">
          <CircleIcon className="h-6 w-6 text-orange-500" />
          <span className="ml-2 text-xl font-semibold text-gray-900">{siteName}</span>
        </Link>
        <div className="flex items-center space-x-4">
          <Link href={localizedHref('/providers')} className="hidden sm:inline text-sm font-medium text-gray-700 hover:text-gray-900">
            {t('adminNav.providers')}
          </Link>
          <Link href={localizedHref('/models')} className="hidden sm:inline text-sm font-medium text-gray-700 hover:text-gray-900">
            {t('adminNav.models')}
          </Link>
          <Link href={localizedHref('/calculator')} className="hidden sm:inline text-sm font-medium text-gray-700 hover:text-gray-900">
            {t('nav.calculator')}
          </Link>
          <Link href={localizedHref('/pricing')} className="hidden sm:inline text-sm font-medium text-gray-700 hover:text-gray-900">
            {t('nav.pricing')}
          </Link>
          <Link href={localizedHref('/compare')} className="hidden sm:inline text-sm font-medium text-gray-700 hover:text-gray-900">
            {t('nav.compare')}
          </Link>
          <Link href={localizedHref('/changes')} className="hidden md:inline text-sm font-medium text-gray-700 hover:text-gray-900">
            {t('publicNav.changes')}
          </Link>
          <Link href={localizedHref('/methodology')} className="hidden md:inline text-sm font-medium text-gray-700 hover:text-gray-900">
            {t('publicNav.methodology')}
          </Link>
          <Link href={localizedHref('/about')} className="hidden lg:inline text-sm font-medium text-gray-700 hover:text-gray-900">
            {t('publicNav.about')}
          </Link>
          <ThemeToggle />
          <LocaleSwitcher />
          <Suspense fallback={<div className="h-9" />}>
            <UserMenu />
          </Suspense>
        </div>
      </div>
    </header>
  );
}

export default function Layout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '/';
  const normalized = stripLocalePrefix(pathname) || '/';
  // Member center (/dashboard/**) keeps the original layout.
  const legacy =
    normalized === '/dashboard' ||
    normalized.startsWith('/dashboard/');

  if (!legacy) {
    return <PublicShell>{children}</PublicShell>;
  }

  return (
    <section className="flex flex-col min-h-screen">
      <Header />
      {children}
    </section>
  );
}
