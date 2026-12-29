'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useI18n } from '@/components/locale-provider';
import type { CalculationResult } from '@/lib/pricing/domain';
import { buildWorkloadFromForm, WorkloadFields } from './workload-fields';

export function CalculatorForm({
  models
}: {
  models: { slug: string; label: string; verifiedAt: string | null }[];
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<CalculationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const form = new FormData(e.currentTarget);
    try {
      const workload = buildWorkloadFromForm(form);
      const response = await fetch('/api/intelligence/calculate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelSlug: form.get('modelSlug'), workload })
      });
      const json = await response.json();
      if (!response.ok) {
        setError(json?.error?.message ?? 'Calculation failed.');
        setResult(null);
      } else {
        setResult(json.data as CalculationResult);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Calculation failed.');
      setResult(null);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader><CardTitle className="text-base">{t('pricingIntel.selectModel')}</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-5">
            <select
              name="modelSlug"
              defaultValue=""
              required
              className="flex h-9 w-full rounded-md border border-gray-200 bg-white px-3 text-sm"
            >
              <option value="" disabled>{t('pricingIntel.selectModel')}</option>
              {models.map((m) => (
                <option key={m.slug} value={m.slug}>{m.label}</option>
              ))}
            </select>
            <WorkloadFields />
            {error && <p className="text-sm text-red-600">{error}</p>}
            <Button type="submit" disabled={loading || models.length === 0}>
              {loading ? t('shared.loading') : t('pricingIntel.calculate')}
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

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: t('pricingIntel.costPerRequest'), value: result.costPerRequest },
              { label: t('pricingIntel.monthlyCost'), value: result.monthlyCost },
              { label: t('pricingIntel.dailyCost'), value: result.dailyCost },
              { label: t('pricingIntel.costPer1000Requests'), value: result.costPer1000Requests }
            ].map((card) => (
              <Card key={card.label}>
                <CardContent className="p-4">
                  <p className="text-xs text-gray-500">{card.label}</p>
                  <p className="mt-1 font-mono text-lg">
                    {card.value !== null ? `${card.value} ${result.currency ?? ''}` : '—'}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>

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

          <Card>
            <CardHeader><CardTitle className="text-base">{t('pricingIntel.assumptions')}</CardTitle></CardHeader>
            <CardContent className="grid gap-2 text-xs text-gray-700 sm:grid-cols-2">
              <div>{t('pricingIntel.monthlyRequests')}: {result.assumptions.monthlyRequests}</div>
              <div>{t('pricingIntel.cacheHitRatio')}: {result.assumptions.cacheHitRatio ?? '—'}</div>
              <div>{t('pricingIntel.inputTokens')}: {result.assumptions.derivedUncachedInputTokens}</div>
              <div>{t('pricingIntel.cachedInputTokens')}: {result.assumptions.derivedCachedInputTokens}</div>
              <div>{t('pricingIntel.conditions')}: <code>{JSON.stringify(result.assumptions.requestedConditions)}</code></div>
              <div>{t('pricingIntel.verifiedAt')}: {result.assumptions.at ?? 'current'}</div>
              <div className="sm:col-span-2">Method: {result.assumptions.calculationMethod}</div>
            </CardContent>
          </Card>

          {result.lineItems.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="text-base">{t('pricingIntel.lineItems')}</CardTitle></CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-left text-gray-600">
                    <tr>
                      <th className="px-4 py-2 font-medium">{t('pricingIntel.rateType')}</th>
                      <th className="px-4 py-2 font-medium">{t('pricingIntel.quantity')}</th>
                      <th className="px-4 py-2 font-medium">{t('pricingIntel.rate')}</th>
                      <th className="px-4 py-2 font-medium">{t('pricingIntel.cost')}</th>
                      <th className="px-4 py-2 font-medium">{t('pricingIntel.provenance')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {result.lineItems.map((item, i) => (
                      <tr key={i}>
                        <td className="px-4 py-2">{item.rateType}</td>
                        <td className="px-4 py-2 font-mono">{item.quantity} {item.billingUnit}</td>
                        <td className="px-4 py-2 font-mono">{item.rateAmount} {item.currency} / {item.unitQuantity}</td>
                        <td className="px-4 py-2 font-mono">{item.cost} {item.currency}</td>
                        <td className="px-4 py-2 text-xs text-gray-600 space-y-1">
                          <div>v#{item.provenance.versionNumber} · {t('pricingIntel.verifiedAt')}: {item.provenance.verifiedAt}</div>
                          <div className="break-all">
                            <a href={item.provenance.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-orange-600 hover:underline">
                              {item.provenance.sourceUrl}
                            </a>
                          </div>
                          <div>{t('pricingIntel.conditions')}: <code>{JSON.stringify(item.provenance.conditions)}</code></div>
                          {item.provenance.confidence && <div>{t('pricingIntel.confidence')}: {item.provenance.confidence}</div>}
                          {item.provenance.changeReason && <div>{t('pricingIntel.changeReason')}: {item.provenance.changeReason}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
