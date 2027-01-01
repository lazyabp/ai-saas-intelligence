import Link from 'next/link';
import { desc, eq } from 'drizzle-orm';
import { MessageSquare } from 'lucide-react';
import { db } from '@/lib/db/drizzle';
import { dataFeedback } from '@/lib/db/schema';
import { getCurrentPlanContext } from '@/lib/billing/server';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { FeedbackForm } from '@/components/billing/feature-forms';

export const dynamic = 'force-dynamic';

export default async function FeedbackPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const plan = await getCurrentPlanContext();
  const rows = plan.teamId
    ? await db
        .select()
        .from(dataFeedback)
        .where(eq(dataFeedback.teamId, plan.teamId))
        .orderBy(desc(dataFeedback.id))
        .limit(50)
    : [];

  return (
    <section className="flex-1 p-4 lg:p-8">
      <h1 className="text-lg lg:text-2xl font-medium mb-2">{t('nav.feedback')}</h1>
      <p className="text-sm text-muted-foreground mb-6">{t('features.feedbackSubtitle')}</p>

      <div className="mb-6 flex flex-wrap items-center gap-3 text-sm">
        <span className="rounded-full border border-gray-200 dark:border-zinc-700 px-3 py-1">
          {t('features.planLabel')}: <b>{plan.entitlements.name}</b>
        </span>
        <span className="text-muted-foreground">
          {plan.entitlements.prioritySupport ? (
            t('features.prioritySupportIncluded')
          ) : (
            <>
              {t('features.prioritySupportUpgrade')}{' '}
              <Link href={lp('/pricing')} className="text-link">{t('features.upgradePlan')} →</Link>
            </>
          )}
        </span>
      </div>

      <div className="mb-6 rounded-md border border-gray-200 dark:border-zinc-800 p-4">
        <h2 className="mb-3 text-sm font-medium">{t('features.submitFeedback')}</h2>
        <FeedbackForm />
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('features.noFeedback')}</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((row) => (
            <li key={row.id} className="rounded-md border border-gray-200 dark:border-zinc-800 p-4">
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <MessageSquare size={14} />
                <b className="text-sm">{row.subject}</b>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs ${
                    row.priority === 'high'
                      ? 'bg-orange-100 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300'
                      : 'bg-gray-100 text-gray-600 dark:bg-zinc-800 dark:text-zinc-300'
                  }`}
                >
                  {row.priority === 'high' ? t('features.priorityHigh') : t('features.priorityNormal')}
                </span>
                <span className="text-xs text-muted-foreground">{row.status} · {row.createdAt.toISOString().slice(0, 10)}</span>
              </div>
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">{row.message}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
