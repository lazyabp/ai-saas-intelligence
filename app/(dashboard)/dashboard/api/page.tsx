import Link from 'next/link';
import { desc, eq } from 'drizzle-orm';
import { KeyRound, Trash2 } from 'lucide-react';
import { db } from '@/lib/db/drizzle';
import { apiKeys } from '@/lib/db/schema';
import { getCurrentPlanContext, getUsageSummary } from '@/lib/billing/server';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { ApiKeyManager } from '@/components/billing/feature-forms';
import { revokeApiKeyAction } from '../features-actions';

export const dynamic = 'force-dynamic';

export default async function ApiPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const plan = await getCurrentPlanContext();
  const usage = plan.teamId
    ? await getUsageSummary(plan.teamId)
    : { apiRequestsThisMonth: 0, savedCalculations: 0, priceMonitors: 0, budgets: 0, csvExportsThisMonth: 0, feedbackCount: 0 };
  const rows = plan.teamId
    ? await db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.teamId, plan.teamId))
        .orderBy(desc(apiKeys.id))
        .limit(50)
    : [];
  const allowed = plan.entitlements.apiRequestsPerMonth > 0;
  const remaining = Math.max(
    0,
    plan.entitlements.apiRequestsPerMonth - usage.apiRequestsThisMonth
  );

  return (
    <section className="flex-1 p-4 lg:p-8">
      <h1 className="text-lg lg:text-2xl font-medium mb-2">{t('nav.api')}</h1>
      <p className="text-sm text-muted-foreground mb-6">{t('features.apiSubtitle')}</p>

      <div className="mb-6 flex flex-wrap items-center gap-3 text-sm">
        <span className="rounded-full border border-gray-200 dark:border-zinc-700 px-3 py-1">
          {t('features.planLabel')}: <b>{plan.entitlements.name}</b>
        </span>
        {allowed ? (
          <span className="rounded-full border border-gray-200 dark:border-zinc-700 px-3 py-1">
            {t('features.apiUsage')}: {usage.apiRequestsThisMonth} / {plan.entitlements.apiRequestsPerMonth}
            {' '}({t('features.apiRemaining')}: {remaining})
          </span>
        ) : (
          <span className="text-muted-foreground">
            {t('features.apiUpgrade')}{' '}
            <Link href={lp('/pricing')} className="text-link">{t('features.upgradePlan')} →</Link>
          </span>
        )}
      </div>

      {allowed && (
        <div className="mb-6 rounded-md border border-gray-200 dark:border-zinc-800 p-4">
          <h2 className="mb-3 text-sm font-medium">{t('features.createApiKey')}</h2>
          <ApiKeyManager allowed={allowed} />
        </div>
      )}

      <div className="mb-6 rounded-md border border-gray-200 dark:border-zinc-800 p-4 text-sm">
        <h2 className="mb-2 font-medium">{t('features.apiDocs')}</h2>
        <p className="mb-2 text-muted-foreground">{t('features.apiDocsHint')}</p>
        <pre className="overflow-x-auto rounded bg-gray-50 dark:bg-zinc-900 p-3 text-xs">
{`curl -H "Authorization: Bearer <your-api-key>" \\
  "${(process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/api/v1/models"

curl -X POST -H "Authorization: Bearer <your-api-key>" \\
  -H "Content-Type: application/json" \\
  -d '{"modelSlug":"<model-slug>","workload":{"monthlyRequests":"10000","inputTokens":"1000","outputTokens":"500","cacheHitRatio":"0.2","conditions":{}}}' \\
  "${(process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/api/v1/calculate"`}
        </pre>
        <p className="mt-2 text-xs text-muted-foreground">
          {t('features.apiEndpoints')}: GET /api/v1/models, GET /api/v1/providers, GET /api/v1/prices, GET /api/v1/changes, POST /api/v1/calculate, POST /api/v1/compare
        </p>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('features.noApiKeys')}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-gray-200 dark:border-zinc-800">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 dark:border-zinc-800 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2">{t('features.apiKeyName')}</th>
                <th className="px-3 py-2">{t('features.apiKeyPrefix')}</th>
                <th className="px-3 py-2">{t('features.createdAt')}</th>
                <th className="px-3 py-2">{t('features.lastUsed')}</th>
                <th className="px-3 py-2">{t('features.status')}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-gray-100 dark:border-zinc-800 last:border-0">
                  <td className="px-3 py-2 font-medium">
                    <KeyRound size={14} className="mr-1 inline" /> {row.name}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">aipp_{row.keyPrefix}_…</td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">{row.createdAt.toISOString().slice(0, 10)}</td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">
                    {row.lastUsedAt ? row.lastUsedAt.toISOString().slice(0, 16).replace('T', ' ') : '—'}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {row.revokedAt ? t('features.revoked') : t('features.active')}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {!row.revokedAt && (
                      <form action={revokeApiKeyAction}>
                        <input type="hidden" name="id" value={row.id} />
                        <button type="submit" className="btn-secondary">
                          <Trash2 size={14} /> {t('features.revoke')}
                        </button>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
