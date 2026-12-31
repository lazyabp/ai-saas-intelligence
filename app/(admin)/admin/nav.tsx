'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Activity, Building2, CreditCard, Database, Layers, LayoutDashboard, Mail, Settings, Users, Box, Tag, Radar, ClipboardCheck, ScrollText } from 'lucide-react';
import { t } from '@/lib/i18n';

const navItems = [
  { href: '/admin', icon: LayoutDashboard, label: t('adminNav.overview') },
  { href: '/admin/plans', icon: Layers, label: t('adminNav.plans') },
  { href: '/admin/orders', icon: CreditCard, label: t('adminNav.orders') },
  { href: '/admin/users', icon: Users, label: t('adminNav.users') },
  { href: '/admin/teams', icon: Building2, label: t('adminNav.teams') },
  { href: '/admin/settings', icon: Settings, label: t('adminNav.settings') },
  { href: '/admin/emails', icon: Mail, label: t('adminNav.emailTemplates') },
  { href: '/admin/email-logs', icon: ScrollText, label: t('adminNav.emailLogs') },
  { href: '/admin/providers', icon: Database, label: t('adminNav.providers') },
  { href: '/admin/models', icon: Box, label: t('adminNav.models') },
  { href: '/admin/prices', icon: Tag, label: t('adminNav.prices') },
  { href: '/admin/sources', icon: Activity, label: t('adminNav.sources') },
  { href: '/admin/monitoring', icon: Radar, label: t('adminNav.monitoring') },
  { href: '/admin/reviews', icon: ClipboardCheck, label: t('adminNav.reviews') },
  { href: '/admin/review-logs', icon: ScrollText, label: t('adminNav.reviewLogs') }
];

function isActive(currentPath: string, href: string) {
  if (href === '/admin') {
    return currentPath === '/admin' || currentPath === '/admin/';
  }
  return currentPath.startsWith(href);
}

export function AdminNav({ email }: { email: string }) {
  const pathname = usePathname();

  return (
    <>
      {/* 移动端顶部导航 */}
      <nav className="lg:hidden border-b border-gray-200 px-4 py-2">
        <div className="flex items-center gap-2 mb-2">
          <Activity className="h-4 w-4 text-orange-500" />
          <span className="font-medium text-sm">{t('nav.adminHeader')}</span>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs whitespace-nowrap transition-colors ${
                isActive(pathname, item.href)
                  ? 'bg-gray-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'text-gray-700 hover:bg-gray-100'
              }`}
            >
              <item.icon className="h-3.5 w-3.5" />
              {item.label}
            </Link>
          ))}
        </div>
      </nav>

      {/* 桌面端侧边栏 */}
      <aside className="hidden lg:block w-56 shrink-0 border-r border-gray-200 p-4">
        <div className="flex items-center gap-2 mb-6 px-2">
          <Activity className="h-4 w-4 text-orange-500" />
          <span className="font-medium text-sm">{t('nav.adminHeader')}</span>
        </div>
        <nav className="space-y-1">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`flex items-center gap-3 rounded-md px-2 py-2 text-sm transition-colors ${
                isActive(pathname, item.href)
                  ? 'bg-gray-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'text-gray-700 hover:bg-gray-100'
              }`}
            >
              <item.icon className="h-4 w-4" />
              {item.label}
            </Link>
          ))}
        </nav>
        <p className="mt-8 px-2 text-xs text-gray-500 break-all">
          {t('nav.signedInAs').replace('{email}', email)}
        </p>
      </aside>
    </>
  );
}
