'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Activity, Building2, CreditCard, Database, Layers, LayoutDashboard, Mail, Settings, Users, Box, Tag, Radar, ClipboardCheck, ScrollText, Languages, Globe } from 'lucide-react';
import { useI18n } from '@/components/locale-provider';

const navItems = [
  { href: '/admin', icon: LayoutDashboard, labelKey: 'adminNav.overview' },
  { href: '/admin/plans', icon: Layers, labelKey: 'adminNav.plans' },
  { href: '/admin/orders', icon: CreditCard, labelKey: 'adminNav.orders' },
  { href: '/admin/users', icon: Users, labelKey: 'adminNav.users' },
  { href: '/admin/teams', icon: Building2, labelKey: 'adminNav.teams' },
  { href: '/admin/settings', icon: Settings, labelKey: 'adminNav.settings' },
  { href: '/admin/emails', icon: Mail, labelKey: 'adminNav.emailTemplates' },
  { href: '/admin/email-logs', icon: ScrollText, labelKey: 'adminNav.emailLogs' },
  { href: '/admin/translations', icon: Languages, labelKey: 'adminNav.translations' },
  { href: '/admin/languages', icon: Globe, labelKey: 'adminNav.languages' },
  { href: '/admin/providers', icon: Database, labelKey: 'adminNav.providers' },
  { href: '/admin/models', icon: Box, labelKey: 'adminNav.models' },
  { href: '/admin/prices', icon: Tag, labelKey: 'adminNav.prices' },
  { href: '/admin/sources', icon: Activity, labelKey: 'adminNav.sources' },
  { href: '/admin/monitoring', icon: Radar, labelKey: 'adminNav.monitoring' },
  { href: '/admin/reviews', icon: ClipboardCheck, labelKey: 'adminNav.reviews' },
  { href: '/admin/review-logs', icon: ScrollText, labelKey: 'adminNav.reviewLogs' }
];

function isActive(currentPath: string, href: string) {
  if (href === '/admin') {
    return currentPath === '/admin' || currentPath === '/admin/';
  }
  return currentPath.startsWith(href);
}

export function AdminNav({ email }: { email: string }) {
  const pathname = usePathname();
  const { t } = useI18n();
  const items = navItems.map((item) => ({
    ...item,
    label: t(item.labelKey)
  }));

  return (
    <>
      {/* 移动端顶部导航 */}
      <nav className="lg:hidden border-b border-gray-200 px-4 py-2">
        <div className="flex items-center gap-2 mb-2">
          <Activity className="h-4 w-4 text-orange-500" />
          <span className="font-medium text-sm">{t('nav.adminHeader')}</span>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {items.map((item) => (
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
          {items.map((item) => (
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
