'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ArrowRight, Calculator, Check, ChevronDown, ChevronUp, ExternalLink, ShieldCheck, Tag } from 'lucide-react';
import { useI18n } from '@/components/locale-provider';
import { SaveScenarioForm } from '@/components/billing/feature-forms';
import type { CalculationIssue, CalculationIssueCode, CalculationResult } from '@/lib/pricing/domain';
import { buildWorkloadFromForm, WorkloadFields } from './workload-fields';

type Translate = (key: string, fallback?: string) => string;

type CurrentPriceRow = {
  priceVersionId: number;
  rateType: string;
  amount: string;
  currency: string;
  billingUnit: string;
  unitQuantity: string;
  conditions: { key: string; value: unknown }[];
  effectiveFrom: string;
  verifiedAt: string | null;
  sourceUrl: string | null;
};

function formatConditionValue(value: unknown) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

const ISSUE_LABEL_KEYS: Record<CalculationIssueCode, string> = {
  MISSING_PRICE: 'pricingIntel.issueMissingPrice',
  MISSING_CONDITION: 'pricingIntel.issueMissingCondition',
  AMBIGUOUS_PRICE: 'pricingIntel.issueAmbiguousPrice',
  CURRENCY_MISMATCH: 'pricingIntel.issueCurrencyMismatch',
  UNIT_INCOMPATIBLE: 'pricingIntel.issueUnitIncompatible',
  INVALID_WORKLOAD: 'pricingIntel.issueInvalidWorkload',
  SOURCE_NOT_VERIFIED: 'pricingIntel.issueSourceNotVerified'
};

function issueLabel(t: Translate, code: CalculationIssueCode) {
  return t(ISSUE_LABEL_KEYS[code], code);
}

function issueDetail(t: Translate, issue: CalculationIssue) {
  const rateType = issue.rateType;
  if (!rateType) return issue.message;
  if (issue.code === 'MISSING_CONDITION') {
    return t('pricingIntel.issueMissingConditionDetail', issue.message).replace('{rateType}', rateType);
  }
  if (issue.code === 'MISSING_PRICE') {
    return t('pricingIntel.issueMissingPriceDetail', issue.message).replace('{rateType}', rateType);
  }
  return issue.message;
}

export function CalculatorForm({
  models,
  defaultModelSlug,
  authenticated = false,
  saveLimit = 0,
  savedCount = 0,
  canForecast = false,
  planName = 'Free'
}: {
  models: { slug: string; label: string; verifiedAt: string | null }[];
  defaultModelSlug?: string;
  authenticated?: boolean;
  saveLimit?: number | null;
  savedCount?: number;
  canForecast?: boolean;
  planName?: string;
}) {
  const { t, localizedHref } = useI18n();
  const [selectedSlug, setSelectedSlug] = useState(
    defaultModelSlug && models.some((m) => m.slug === defaultModelSlug) ? defaultModelSlug : ''
  );
  const [priceRows, setPriceRows] = useState<CurrentPriceRow[]>([]);
  const [priceLoading, setPriceLoading] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [result, setResult] = useState<CalculationResult | null>(null);
  const [submittedWorkload, setSubmittedWorkload] = useState<Record<string, unknown> | null>(null);
  const [forecast, setForecast] = useState<{
    currency: string | null;
    months: { month: number; monthlyCost: string; cumulativeCost: string }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [issuesExpanded, setIssuesExpanded] = useState(false);

  useEffect(() => {
    if (!selectedSlug) {
      setPriceRows([]);
      setPriceError(null);
      setPriceLoading(false);
      return;
    }
    let cancelled = false;
    setPriceRows([]);
    setPriceLoading(true);
    setPriceError(null);
    fetch(`/api/intelligence/prices?modelSlug=${encodeURIComponent(selectedSlug)}&includeHistory=false&pageSize=50`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message ?? 'Failed to load prices');
        return (json.data?.rows ?? []) as CurrentPriceRow[];
      })
      .then((rows) => {
        if (!cancelled) setPriceRows(rows);
      })
      .catch((err) => {
        if (!cancelled) {
          setPriceRows([]);
          setPriceError(err instanceof Error ? err.message : 'Failed to load prices');
        }
      })
      .finally(() => {
        if (!cancelled) setPriceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSlug]);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setIssuesExpanded(false);
    const form = new FormData(e.currentTarget);
    try {
      const workload = buildWorkloadFromForm(form);
      setSubmittedWorkload(workload);
      setForecast(null);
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

  useEffect(() => {
    if (!canForecast || !result || !submittedWorkload || result.monthlyCost === null) {
      setForecast(null);
      return;
    }
    let cancelled = false;
    fetch('/api/intelligence/forecast', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelSlug: result.modelSlug ?? selectedSlug, workload: submittedWorkload })
    })
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        if (json?.data?.months) {
          setForecast({ currency: json.data.currency ?? null, months: json.data.months });
        } else {
          setForecast(null);
        }
      })
      .catch(() => {
        if (!cancelled) setForecast(null);
      });
    return () => {
      cancelled = true;
    };
  }, [canForecast, result, submittedWorkload, selectedSlug]);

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
            <select
              name="modelSlug"
              value={selectedSlug}
              onChange={(e) => {
                const next = e.target.value;
                setSelectedSlug(next);
                setPriceRows([]);
                setPriceError(null);
                setPriceLoading(Boolean(next));
              }}
              required
              className="filter-select"
            >
              <option value="" disabled>{t('pricingIntel.selectModel')}</option>
              {models.map((m) => (
                <option key={m.slug} value={m.slug}>{m.label}</option>
              ))}
            </select>
          </label>

          {selectedSlug && (
            <section className="calc-price-summary" aria-live="polite">
              <div className="calc-price-head">
                <span className="calc-price-icon"><Tag size={14} /></span>
                <div className="calc-price-title">
                  <strong>{t('pricingIntel.currentPrices')}</strong>
                  <span>{t('pricingIntel.currentPricesHint')}</span>
                </div>
                {!priceLoading && !priceError && <span className="calc-price-count mono">{priceRows.length}</span>}
              </div>
              {priceLoading && <p className="calc-price-status">{t('shared.loading')}</p>}
              {!priceLoading && priceError && <p className="calc-price-status is-error">{priceError}</p>}
              {!priceLoading && !priceError && priceRows.length === 0 && (
                <p className="calc-price-status">
                  {t('pricingIntel.noPublishedPrices')}{' '}
                  <Link className="text-link" href={localizedHref(`/models/${selectedSlug}`)}>
                    {t('pricingIntel.viewModelDetail')} <ArrowRight size={13} />
                  </Link>
                </p>
              )}
              {!priceLoading && !priceError && priceRows.length > 0 && (
                <ul className="calc-price-list">
                  {priceRows.map((row) => (
                    <li className="calc-price-row" key={row.priceVersionId}>
                      <div className="calc-price-main">
                        <span className="calc-price-rate mono">{row.rateType}</span>
                        <strong className="mono">
                          {row.amount} {row.currency} <small>/ {row.unitQuantity} {row.billingUnit}</small>
                        </strong>
                      </div>
                      <div className="calc-price-meta">
                        <span className="calc-price-conditions">
                          {row.conditions.length > 0
                            ? row.conditions.map((c, i) => (
                                <span className="calc-condition-chip mono" key={`${c.key}-${i}`}>
                                  {c.key}={formatConditionValue(c.value)}
                                </span>
                              ))
                            : <span className="calc-condition-chip">{t('pricingIntel.noConditions')}</span>}
                        </span>
                        {row.verifiedAt && <span className="calc-price-verified">{t('pricingIntel.verifiedAt')}: {row.verifiedAt.slice(0, 10)}</span>}
                        {row.sourceUrl && (
                          <a className="calc-price-source" href={row.sourceUrl} target="_blank" rel="noopener noreferrer" title={row.sourceUrl}>
                            <ExternalLink size={12} />
                          </a>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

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
              <div className="calc-incomplete-note"><span><AlertTriangle size={15} /></span><span>{t('pricingIntel.incompleteNotice')}</span></div>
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

            {submittedWorkload && (
              <section className="panel calc-result-panel">
                <div className="panel-heading calc-result-heading">
                  <div>
                    <span className="section-kicker">{planName}</span>
                    <h3>{t('features.saveScenario')}</h3>
                  </div>
                </div>
                <SaveScenarioForm
                  modelSlug={selectedSlug}
                  workload={submittedWorkload}
                  authenticated={authenticated}
                  blockedReason={
                    authenticated && saveLimit !== null && savedCount >= saveLimit
                      ? t('features.savedLimitReached').replace('{limit}', String(saveLimit))
                      : undefined
                  }
                />
              </section>
            )}

            {canForecast && forecast && forecast.months.length > 0 && (
              <section className="panel calc-result-panel">
                <div className="panel-heading calc-result-heading">
                  <div>
                    <span className="section-kicker">{planName}</span>
                    <h3>{t('features.forecastTitle')}</h3>
                  </div>
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>{t('features.forecastMonth')}</th>
                        <th>{t('pricingIntel.monthlyCost')}</th>
                        <th>{t('features.forecastCumulative')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {forecast.months.map((item) => (
                        <tr key={item.month}>
                          <td className="mono">{item.month}</td>
                          <td className="mono">{item.monthlyCost} {forecast.currency ?? ''}</td>
                          <td className="mono">{item.cumulativeCost} {forecast.currency ?? ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
            {!canForecast && (
              <p className="footnote">
                {t('features.forecastUpgrade')}{' '}
                <Link href={localizedHref('/pricing')}>{t('features.upgradePlan')} →</Link>
              </p>
            )}

            {result.issues.length > 0 && (
              <section className="panel calc-result-panel calc-issues-panel">
                <div className="calc-issues-head">
                  <span className="calc-issues-icon"><AlertTriangle size={16} /></span>
                  <div className="calc-issues-title">
                    <h3>{t('pricingIntel.issues')}</h3>
                    <p>{t('pricingIntel.issuesHint')}</p>
                  </div>
                  <span className="calc-issues-count mono">{result.issues.length}</span>
                </div>
                <ul className="calc-issue-list">
                  {(issuesExpanded ? result.issues : result.issues.slice(0, 4)).map((issue, i) => (
                    <li className="calc-issue-row" key={`${issue.code}-${issue.rateType ?? ''}-${i}`} title={issue.message}>
                      <span className={`calc-issue-badge${issue.code === 'MISSING_CONDITION' ? ' is-condition' : ''}`}>
                        {issueLabel(t, issue.code)}
                      </span>
                      {issue.rateType && <span className="calc-issue-rate mono">{issue.rateType}</span>}
                      <span className="calc-issue-msg">{issueDetail(t, issue)}</span>
                    </li>
                  ))}
                </ul>
                {result.issues.length > 4 && (
                  <button
                    type="button"
                    className="calc-issues-toggle"
                    onClick={() => setIssuesExpanded((v) => !v)}
                  >
                    {issuesExpanded ? t('pricingIntel.issuesCollapse') : t('pricingIntel.issuesExpand')} ({result.issues.length})
                    {issuesExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                )}
              </section>
            )}

            <section className="panel calc-result-panel calc-assumptions-panel">
              <div className="panel-heading calc-result-heading">
                <div><span className="section-kicker">{t('workbench.calculator')}</span><h3>{t('pricingIntel.assumptions')}</h3></div>
              </div>
              <dl className="calc-assumptions">
                <div className="assumption-item">
                  <dt>{t('pricingIntel.monthlyRequests')}</dt>
                  <dd className="mono">{result.assumptions.monthlyRequests}</dd>
                </div>
                <div className="assumption-item">
                  <dt>{t('pricingIntel.cacheHitRatio')}</dt>
                  <dd className="mono">{result.assumptions.cacheHitRatio ?? '—'}</dd>
                </div>
                <div className="assumption-item">
                  <dt>{t('pricingIntel.derivedUncachedInputTokens')}</dt>
                  <dd className="mono">{result.assumptions.derivedUncachedInputTokens}</dd>
                </div>
                <div className="assumption-item">
                  <dt>{t('pricingIntel.derivedCachedInputTokens')}</dt>
                  <dd className="mono">{result.assumptions.derivedCachedInputTokens}</dd>
                </div>
                <div className="assumption-item">
                  <dt>{t('pricingIntel.verifiedAt')}</dt>
                  <dd className="mono">{result.assumptions.at ?? t('pricingIntel.currentTime')}</dd>
                </div>
                <div className="assumption-item">
                  <dt>{t('pricingIntel.conditions')}</dt>
                  <dd className="mono">{Object.keys(result.assumptions.requestedConditions).length > 0 ? JSON.stringify(result.assumptions.requestedConditions) : t('pricingIntel.noConditions')}</dd>
                </div>
                <div className="assumption-item wide">
                  <dt>{t('pricingIntel.calculationMethod')}</dt>
                  <dd><span className="method-chip mono">{result.assumptions.calculationMethod}</span></dd>
                </div>
              </dl>
            </section>

            {result.lineItems.length > 0 && (
              <div className="panel">
                <div className="panel-heading calc-result-heading"><h3>{t('pricingIntel.lineItems')}</h3></div>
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
