'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Users, Settings, Shield, Activity, Menu, Calculator, Bell, BellRing, Wallet, KeyRound, MessageSquare } from 'lucide-react';
import { useI18n } from '@/components/locale-provider';

export default function DashboardLayout({
  children
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { t, localizedHref } = useI18n();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  const navItems = [
    {
      href: localizedHref('/dashboard'),
      icon: Users,
      label: t('nav.team')
    },
    {
      href: localizedHref('/dashboard/general'),
      icon: Settings,
      label: t('nav.general')
    },
    {
      href: localizedHref('/dashboard/activity'),
      icon: Activity,
      label: t('nav.activity')
    },
    {
      href: localizedHref('/dashboard/scenarios'),
      icon: Calculator,
      label: t('nav.scenarios')
    },
    {
      href: localizedHref('/dashboard/monitors'),
      icon: Bell,
      label: t('nav.monitors')
    },
    {
      href: localizedHref('/dashboard/alerts'),
      icon: BellRing,
      label: t('nav.alerts')
    },
    {
      href: localizedHref('/dashboard/budgets'),
      icon: Wallet,
      label: t('nav.budgets')
    },
    {
      href: localizedHref('/dashboard/api'),
      icon: KeyRound,
      label: t('nav.api')
    },
    {
      href: localizedHref('/dashboard/feedback'),
      icon: MessageSquare,
      label: t('nav.feedback')
    },
    {
      href: localizedHref('/dashboard/security'),
      icon: Shield,
      label: t('nav.security')
    }
  ];

  return (
    <div className="flex flex-col min-h-[calc(100dvh-68px)] max-w-7xl mx-auto w-full">
      {/* Mobile header */}
      <div className="lg:hidden flex items-center justify-between bg-white dark:bg-zinc-900 border-b border-gray-200 p-4">
        <div className="flex items-center">
          <span className="font-medium">{t('nav.settings')}</span>
        </div>
        <Button
          className="-mr-3"
          variant="ghost"
          onClick={() => setIsSidebarOpen(!isSidebarOpen)}
        >
          <Menu className="h-6 w-6" />
          <span className="sr-only">{t('nav.toggleSidebar')}</span>
        </Button>
      </div>

      <div className="flex flex-1 overflow-hidden h-full">
        {/* Sidebar */}
        <aside
          className={`w-64 bg-white lg:bg-gray-50 dark:bg-zinc-900 lg:dark:bg-zinc-950 border-r border-gray-200 lg:block ${
            isSidebarOpen ? 'block' : 'hidden'
          } lg:relative absolute inset-y-0 left-0 z-40 transform transition-transform duration-300 ease-in-out lg:translate-x-0 ${
            isSidebarOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          <nav className="h-full overflow-y-auto p-4">
            {navItems.map((item) => (
              <Link key={item.href} href={item.href} passHref>
                <Button
                  variant={pathname === item.href ? 'secondary' : 'ghost'}
                  className={`shadow-none my-1 w-full justify-start ${
                    pathname === item.href ? 'bg-gray-100' : ''
                  }`}
                  onClick={() => setIsSidebarOpen(false)}
                >
                  <item.icon className="h-4 w-4" />
                  {item.label}
                </Button>
              </Link>
            ))}
          </nav>
        </aside>

        {/* Main content */}
        <main className="flex-1 overflow-y-auto p-0 lg:p-4">{children}</main>
      </div>
    </div>
  );
}
