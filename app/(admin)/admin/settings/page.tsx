import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { getAppSettings, getSettingsTranslations } from '@/lib/settings';
import { getAdminStats } from '@/lib/db/queries';
import { hasStripeKey } from '@/lib/payments/stripe';
import { SettingsForm } from './settings-form';
import { Mail, CreditCard, Database, Server } from 'lucide-react';
import { getServerT } from '@/lib/i18n-server';

export default async function AdminSettingsPage() {
  const t = await getServerT();
  const [current, zh] = await Promise.all([
    getAppSettings(),
    getSettingsTranslations('zh')
  ]);
  const stats = await getAdminStats();
  const stripeOk = hasStripeKey();

  const envVars = {
    POSTGRES_URL: process.env.POSTGRES_URL ? 'configured' : 'missing',
    STRIPE_SECRET_KEY: stripeOk ? 'configured' : 'missing',
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET
      ? 'configured'
      : 'missing',
    BASE_URL: process.env.BASE_URL ?? 'missing',
    AUTH_SECRET: process.env.AUTH_SECRET ? 'configured' : 'missing',
    RESEND_API_KEY: process.env.RESEND_API_KEY ? 'configured' : 'missing',
    RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL ?? 'missing',
    UPLOADTHING_TOKEN: process.env.UPLOADTHING_TOKEN ? 'configured' : 'missing'
  };

  return (
    <section className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-medium mb-1">{t('adminSettings.title')}</h1>
        <p className="text-sm text-gray-600">
          {t('adminSettings.subtitle')}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('adminSettings.general')}</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingsForm
            siteName={current.siteName}
            siteNameZh={zh.siteName}
            announcement={current.announcement}
            announcementZh={zh.announcement}
            signupEnabled={current.signupEnabled}
            homeTitle={current.homeTitle}
            homeTitleZh={zh.homeTitle}
            homeKeywords={current.homeKeywords}
            homeKeywordsZh={zh.homeKeywords}
            homeDescription={current.homeDescription}
            homeDescriptionZh={zh.homeDescription}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Server className="h-4 w-4" /> {t('adminSettings.environment')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="text-sm divide-y divide-gray-100">
            {Object.entries(envVars).map(([key, value]) => (
              <div
                key={key}
                className="flex items-center justify-between py-2"
              >
                <dt className="font-mono text-gray-700">{key}</dt>
                <dd>
                  {value === 'configured' ? (
                    <span className="text-green-600 text-xs font-medium">
                      ✓ {t('adminSettings.ok')}
                    </span>
                  ) : value === 'missing' ? (
                    <span className="text-red-500 text-xs font-medium">
                      ✗ {t('adminSettings.missing')}
                    </span>
                  ) : (
                    <span className="text-gray-500 text-xs break-all max-w-[200px] truncate">
                      {value}
                    </span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Database className="h-4 w-4" /> {t('adminSettings.systemSnapshot')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="text-sm grid grid-cols-2 gap-y-2 gap-x-8">
            <dt className="text-gray-500">{t('adminSettings.users')}</dt>
            <dd className="font-medium">{stats.users}</dd>
            <dt className="text-gray-500">{t('adminSettings.teams')}</dt>
            <dd className="font-medium">{stats.teams}</dd>
            <dt className="text-gray-500">{t('adminSettings.activeSubs')}</dt>
            <dd className="font-medium">{stats.activeSubscriptions}</dd>
            <dt className="text-gray-500">{t('adminSettings.plans')}</dt>
            <dd className="font-medium">{stats.plans}</dd>
          </dl>
        </CardContent>
      </Card>

      {!stripeOk && (
        <Card>
          <CardContent className="p-4 flex gap-3 items-start bg-orange-50 border border-orange-200 rounded-lg">
            <CreditCard className="h-5 w-5 text-orange-500 shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-medium text-orange-800 dark:text-orange-200">{t('adminSettings.stripeNotConfiguredTitle')}</p>
              <p className="text-orange-700 dark:text-orange-300 mt-0.5">
                {t('adminSettings.noStripeKey')}
              </p>
            </div>
          </CardContent>
        </Card>
      )}
    </section>
  );
}
