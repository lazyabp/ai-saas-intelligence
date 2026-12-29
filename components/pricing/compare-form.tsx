'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useI18n } from '@/components/locale-provider';
import type { ComparisonResult } from '@/lib/pricing/domain';
import { buildWorkloadFromForm, WorkloadFields } from './workload-fields';

export function CompareForm({
  models
}: {
  models: { slug: string; label: string }[];
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<ComparisonResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const form = new FormData(e.currentTarget);
    const modelSlugs = form.getAll('modelSlugs').map(String);
    if (modelSlugs.length < 2) {
      setError(t('pricingIntel.selectAtLeastTwo'));
      setLoading(false);
      return;
    }
    try {
      const workload = buildWorkloadFromForm(form);
      const response = await fetch('/api/intelligence/compare', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelSlugs, workload })
      });
      const json = await response.json();
      if (!response.ok) {
        setError(json?.error?.message ?? 'Comparison failed.');
        setResult(null);
      } else {
        setResult(json.data as ComparisonResult);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Comparison failed.');
      setResult(null);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader><CardTitle className="text-base">{t('pricingIntel.selectModels')}</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {models.map((m) => (
                <label key={m.slug} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="modelSlugs" value={m.slug} className="size-4" />
                  <span>{m.label}</span>
                </label>
              ))}
            </div>
            <WorkloadFields />
            {error && <p className="text-sm text-red-600">{error}</p>}
            <Button type="submit" disabled={loading || models.length < 2}>
              {loading ? t('shared.loading') : t('pricingIntel.compare')}
            </Button>
          </form>
        </CardContent>
      </Card>

      {!result && <p className="text-sm text-gray-600">{t('pricingIntel.noResult')}</p>}

      {result && (
        <div className="space-y-4">
          <div className="rounded-md border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-900">
            {t('pricingIntel.estimateBanner')}
          </div>
          {result.status === 'incomplete' && (
            <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {t('pricingIntel.incompleteNotice')}
            </div>
          )}

          {result.issues.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="text-base">{t('pricingIntel.issues')}</CardTitle></CardHeader>
              <CardContent>
                <ul className="list-disc space-y-1 pl-5 text-sm text-red-700">
                  {result.issues.map((issue, i) => (
                    <li key={i}><strong>{issue.code}</strong>{issue.rateType ? ` (${issue.rateType})` : ''}: {issue.message}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          {result.workloadRanking.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="text-base">{t('pricingIntel.ranking')}</CardTitle></CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-left text-gray-600">
                    <tr>
                      <th className="px-4 py-2 font-medium">{t('pricingIntel.model')}</th>
                      <th className="px-4 py-2 font-medium">{t('pricingIntel.monthlyCost')}</th>
                      <th className="px-4 py-2 font-medium">{t('pricingIntel.difference')}</th>
                      <th className="px-4 py-2 font-medium">{t('pricingIntel.percent')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {result.workloadRanking.map((row) => (
                      <tr key={row.modelSlug}>
                        <td className="px-4 py-2">{row.modelSlug}</td>
                        <td className="px-4 py-2 font-mono">{row.monthlyCost} {row.currency}</td>
                        <td className="px-4 py-2 font-mono">{row.differenceFromBaseline ?? '—'}</td>
                        <td className="px-4 py-2 font-mono">{row.differencePercentFromBaseline ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader><CardTitle className="text-base">{t('pricingIntel.rateComparison')}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {result.rates.map((row) => (
                <div key={row.rateType} className="rounded-md border border-gray-200 p-3">
                  <div className="flex items-center justify-between text-sm font-medium">
                    <span>{row.rateType}</span>
                    <span className={row.comparable ? 'text-green-700' : 'text-red-700'}>
                      {row.comparable ? t('pricingIntel.comparable') : `${t('pricingIntel.notComparable')} (${row.reason})`}
                    </span>
                  </div>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {row.values.map((v) => (
                      <div key={v.modelSlug} className="text-xs text-gray-700">
                        <div className="font-medium">{v.modelSlug}</div>
                        <div className="font-mono">
                          {v.amount !== null
                            ? `${v.amount} ${v.currency} / ${v.unitQuantity} ${v.billingUnit}`
                            : '—'}
                        </div>
                        {v.verifiedAt && <div className="text-gray-500">{t('pricingIntel.verifiedAt')}: {v.verifiedAt}</div>}
                        {v.sourceUrl && (
                          <a href={v.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-orange-600 hover:underline break-all">
                            {v.sourceUrl}
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">{t('pricingIntel.assumptions')}</CardTitle></CardHeader>
            <CardContent className="grid gap-2 text-xs text-gray-700 sm:grid-cols-2">
              <div>{t('pricingIntel.monthlyRequests')}: {result.assumptions.monthlyRequests}</div>
              <div>{t('pricingIntel.cacheHitRatio')}: {result.assumptions.cacheHitRatio ?? '—'}</div>
              <div>{t('pricingIntel.inputTokens')}: {result.assumptions.derivedUncachedInputTokens}</div>
              <div>{t('pricingIntel.cachedInputTokens')}: {result.assumptions.derivedCachedInputTokens}</div>
              <div>{t('pricingIntel.conditions')}: <code>{JSON.stringify(result.assumptions.requestedConditions)}</code></div>
              <div>Method: {result.assumptions.calculationMethod}</div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
