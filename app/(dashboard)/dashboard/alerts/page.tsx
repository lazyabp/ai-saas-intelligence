import Link from 'next/link';
import { desc, eq } from 'drizzle-orm';
import { BellRing } from 'lucide-react';
import { db } from '@/lib/db/drizzle';
import { priceAlertEvents } from '@/lib/db/schema';
import { getCurrentPlanContext } from '@/lib/billing/server';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';

export const dynamic = 'force-dynamic';

export default async function AlertsPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const plan = await getCurrentPlanContext();
  const rows = plan.teamId
    ? await db
        .select()
        .from(priceAlertEvents)
        .where(eq(priceAlertEvents.teamId, plan.teamId))
        .orderBy(desc(priceAlertEvents.id))
        .limit(100)
    : [];

  return (
    <section className="flex-1 p-4 lg:p-8">
      <h1 className="text-lg lg:text-2xl font-medium mb-2">{t('nav.alerts')}</h1>
      <p className="text-sm text-muted-foreground mb-6">{t('features.alertsSubtitle')}</p>

      {!plan.entitlements.priceAlerts && (
        <p className="mb-6 text-sm text-muted-foreground">
          {t('features.emailAlertUpgrade')}{' '}
          <Link href={lp('/pricing')} className="text-link">{t('features.upgradePlan')} →</Link>
        </p>
      )}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('features.noAlerts')}</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex items-start gap-3 rounded-md border border-gray-200 dark:border-zinc-800 p-4"
            >
              <span className="mt-0.5 rounded-full bg-orange-100 p-2 text-orange-600 dark:bg-orange-950/40 dark:text-orange-300">
                <BellRing size={16} />
              </span>
              <div className="flex-1">
                <p className="text-sm font-medium">{row.summary}</p>
                <p className="text-xs text-muted-foreground mono">
                  {row.modelSlug}
                  {row.rateType ? ` · ${row.rateType}` : ''} · {row.createdAt.toISOString().slice(0, 16).replace('T', ' ')}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
