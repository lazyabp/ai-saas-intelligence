'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowDownRight, ArrowRight, GitCompareArrows, ShieldCheck } from 'lucide-react';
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
  const [selected, setSelected] = useState<string[]>(() => models.slice(0, 3).map((m) => m.slug));

  const toggle = (slug: string) =>
    setSelected((prev) => (prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug]));

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const modelSlugs = selected.length >= 2 ? selected : [];
    if (modelSlugs.length < 2) {
      setError(t('pricingIntel.selectAtLeastTwo'));
      return;
    }
    setLoading(true);
    setError(null);
    const form = new FormData(e.currentTarget);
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
    <div className="space-y-3">
      <form onSubmit={handleSubmit}>
        <section className="panel pricing-workload">
          <div className="panel-heading">
            <div><span className="section-kicker">{t('workbench.compare')}</span><h3>{t('pricingIntel.selectModels')}</h3></div>
            <span className="assumption-tag">{selected.length} {t('workbench.models')}</span>
          </div>
          <div className="pricing-model-grid">
            {models.map((m) => (
              <label key={m.slug} className="pricing-model-card" style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" checked={selected.includes(m.slug)} onChange={() => toggle(m.slug)} />
                <span style={{ fontSize: 11 }}>{m.label}</span>
              </label>
            ))}
          </div>
        </section>
        <section className="panel pricing-workload">
          <div className="panel-heading"><h3>{t('pricingIntel.assumptions')}</h3></div>
          <WorkloadFields />
          {error && <p className="text-sm" style={{ color: 'var(--destructive)', marginTop: 10 }}>{error}</p>}
          <button type="submit" className="btn-primary" style={{ marginTop: 12 }} disabled={loading || models.length < 2}>
            {loading ? t('shared.loading') : t('pricingIntel.compare')} <ArrowRight size={14} />
          </button>
        </section>
      </form>

      {!result && <div className="panel"><div className="empty-state"><GitCompareArrows size={22} /><strong>{t('pricingIntel.noResult')}</strong></div></div>}

      {result && (
        <div className="space-y-3">
          <div className="demo-note"><span className="note-icon"><ShieldCheck size={15} /></span><span>{t('pricingIntel.estimateBanner')}</span></div>
          {result.status === 'incomplete' && (
            <div className="demo-note"><span className="note-icon"><ShieldCheck size={15} /></span><span>{t('pricingIntel.incompleteNotice')}</span></div>
          )}
          {result.issues.length > 0 && (
            <div className="panel">
              <div className="panel-heading"><h3>{t('pricingIntel.issues')}</h3></div>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {result.issues.map((issue, i) => (
                  <li key={i}><strong>{issue.code}</strong>{issue.rateType ? ` (${issue.rateType})` : ''}: {issue.message}</li>
                ))}
              </ul>
            </div>
          )}
          {result.workloadRanking.length > 0 && (
            <div className="panel">
              <div className="panel-heading"><div><span className="section-kicker">{t('workbench.compare')}</span><h3>{t('pricingIntel.ranking')}</h3></div></div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr>
                    <th>{t('pricingIntel.model')}</th>
                    <th>{t('pricingIntel.monthlyCost')}</th>
                    <th>{t('pricingIntel.difference')}</th>
                    <th>{t('pricingIntel.percent')}</th>
                  </tr></thead>
                  <tbody>
                    {result.workloadRanking.map((row) => (
                      <tr key={row.modelSlug}>
                        <td><Link href={`/models/${row.modelSlug}`} className="model-name"><strong>{row.modelSlug}</strong></Link></td>
                        <td className="mono">{row.monthlyCost} {row.currency}</td>
                        <td className="mono">{row.differenceFromBaseline ?? '—'}</td>
                        <td className="mono">{row.differencePercentFromBaseline ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <div className="panel">
            <div className="panel-heading"><h3>{t('pricingIntel.rateComparison')}</h3></div>
            <div className="space-y-2">
              {result.rates.map((row) => (
                <div key={row.rateType} className="rate-row" style={{ gridTemplateColumns: '1fr', gap: 6 }}>
                  <div className="pricing-winner" style={{ margin: 0 }}>
                    <span className="winner-mark"><ArrowDownRight size={15} /></span>
                    <span className="mono">{row.rateType}</span>
                    <span>{row.comparable ? t('pricingIntel.comparable') : `${t('pricingIntel.notComparable')} (${row.reason})`}</span>
                  </div>
                  <div className="pricing-fields">
                    {row.values.map((v) => (
                      <div key={v.modelSlug} className="rate-condition">
                        <b>{v.modelSlug}</b>: {v.amount !== null ? `${v.amount} ${v.currency} / ${v.unitQuantity} ${v.billingUnit}` : '—'}
                        {v.verifiedAt && <span> · {t('pricingIntel.verifiedAt')}: {v.verifiedAt}</span>}
                        {v.sourceUrl && <a className="source-link" href={v.sourceUrl} target="_blank" rel="noopener noreferrer" title={v.sourceUrl}>{v.sourceUrl}</a>}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
