'use client';

import { useState } from 'react';
import { ArrowRight, Calculator, Check, ShieldCheck } from 'lucide-react';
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
    <div className="calc-layout">
      <section className="panel calc-input-panel">
        <div className="panel-heading">
          <div><span className="section-kicker">{t('workbench.calculator')}</span><h3>{t('pricingIntel.selectModel')}</h3></div>
          <span className="step-chip"><Calculator size={13} />{t('pricingIntel.calculate')}</span>
        </div>
        <form onSubmit={handleSubmit} className="space-y-3">
          <label className="pricing-field-label">
            <span>{t('pricingIntel.selectModel')}</span>
            <select name="modelSlug" defaultValue="" required className="filter-select">
              <option value="" disabled>{t('pricingIntel.selectModel')}</option>
              {models.map((m) => (
                <option key={m.slug} value={m.slug}>{m.label}</option>
              ))}
            </select>
          </label>
          <WorkloadFields />
          {error && <p className="text-sm" style={{ color: 'var(--destructive)' }}>{error}</p>}
          <button type="submit" className="btn-primary" disabled={loading || models.length === 0}>
            {loading ? t('shared.loading') : t('pricingIntel.calculate')} <ArrowRight size={14} />
          </button>
        </form>
      </section>

      <div className="space-y-3">
        {!result && <div className="panel"><div className="empty-state"><Calculator size={22} /><strong>{t('pricingIntel.noResult')}</strong></div></div>}

        {result && (
          <>
            <div className="demo-note"><span className="note-icon"><ShieldCheck size={15} /></span><span>{t('pricingIntel.estimateBanner')}</span></div>
            {result.status === 'incomplete' && (
              <div className="demo-note"><span className="note-icon"><ShieldCheck size={15} /></span><span>{t('pricingIntel.incompleteNotice')}</span></div>
            )}

            <div className="pricing-winner">
              <span className="winner-mark"><Check size={17} /></span>
              <span>{t('pricingIntel.monthlyCost')}</span>
              <strong>{result.monthlyCost !== null ? `${result.monthlyCost} ${result.currency ?? ''}` : '—'}<small> / {t('pricingIntel.costPerRequest')}: {result.costPerRequest ?? '—'}</small></strong>
            </div>

            <div className="metrics-grid">
              {[
                { label: t('pricingIntel.costPerRequest'), value: result.costPerRequest !== null ? `${result.costPerRequest} ${result.currency ?? ''}` : '—' },
                { label: t('pricingIntel.monthlyCost'), value: result.monthlyCost !== null ? `${result.monthlyCost} ${result.currency ?? ''}` : '—' },
                { label: t('pricingIntel.dailyCost'), value: result.dailyCost !== null ? `${result.dailyCost} ${result.currency ?? ''}` : '—' },
                { label: t('pricingIntel.costPer1000Requests'), value: result.costPer1000Requests !== null ? `${result.costPer1000Requests} ${result.currency ?? ''}` : '—' }
              ].map((card) => (
                <div className="metric" key={card.label}>
                  <div className="metric-top"><span>{card.label}</span></div>
                  <strong>{card.value}</strong>
                </div>
              ))}
            </div>

            {result.issues.length > 0 && (
              <div className="panel">
                <div className="panel-heading"><h3>{t('pricingIntel.issues')}</h3></div>
                <ul className="list-disc space-y-1 pl-5 text-xs">
                  {result.issues.map((issue, i) => (
                    <li key={i}><strong>{issue.code}</strong>{issue.rateType ? ` (${issue.rateType})` : ''}: {issue.message}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="panel">
              <div className="panel-heading"><h3>{t('pricingIntel.assumptions')}</h3></div>
              <div className="pricing-fields">
                <div>{t('pricingIntel.monthlyRequests')}: {result.assumptions.monthlyRequests}</div>
                <div>{t('pricingIntel.cacheHitRatio')}: {result.assumptions.cacheHitRatio ?? '—'}</div>
                <div>{t('pricingIntel.inputTokens')}: {result.assumptions.derivedUncachedInputTokens}</div>
                <div>{t('pricingIntel.cachedInputTokens')}: {result.assumptions.derivedCachedInputTokens}</div>
                <div>{t('pricingIntel.conditions')}: <code>{JSON.stringify(result.assumptions.requestedConditions)}</code></div>
                <div>{t('pricingIntel.verifiedAt')}: {result.assumptions.at ?? 'current'}</div>
                <div>Method: {result.assumptions.calculationMethod}</div>
              </div>
            </div>

            {result.lineItems.length > 0 && (
              <div className="panel">
                <div className="panel-heading"><h3>{t('pricingIntel.lineItems')}</h3></div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead><tr>
                      <th>{t('pricingIntel.rateType')}</th>
                      <th>{t('pricingIntel.quantity')}</th>
                      <th>{t('pricingIntel.rate')}</th>
                      <th>{t('pricingIntel.cost')}</th>
                      <th>{t('pricingIntel.provenance')}</th>
                    </tr></thead>
                    <tbody>
                      {result.lineItems.map((item, i) => (
                        <tr key={i}>
                          <td className="mono">{item.rateType}</td>
                          <td className="mono">{item.quantity} {item.billingUnit}</td>
                          <td className="mono">{item.rateAmount} {item.currency} / {item.unitQuantity}</td>
                          <td className="mono">{item.cost} {item.currency}</td>
                          <td>
                            <div className="rate-condition">v#{item.provenance.versionNumber} · {t('pricingIntel.verifiedAt')}: {item.provenance.verifiedAt}</div>
                            <a className="source-link" href={item.provenance.sourceUrl} target="_blank" rel="noopener noreferrer" title={item.provenance.sourceUrl}>
                              {item.provenance.sourceUrl}
                            </a>
                            <div className="rate-condition">{t('pricingIntel.conditions')}: <code>{JSON.stringify(item.provenance.conditions)}</code></div>
                            {item.provenance.confidence && <div className="rate-condition">{t('pricingIntel.confidence')}: {item.provenance.confidence}</div>}
                            {item.provenance.changeReason && <div className="rate-condition">{t('pricingIntel.changeReason')}: {item.provenance.changeReason}</div>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
