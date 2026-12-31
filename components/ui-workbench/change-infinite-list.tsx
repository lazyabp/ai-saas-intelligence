'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Activity, ArrowRight, ExternalLink, TrendingUp } from 'lucide-react';
import { useI18n } from '@/components/locale-provider';
import { priceTableLabels } from '@/components/public/price-table';
import type { PricingCondition } from '@/lib/pricing/conditions';

type ChangeRow = {
  priceVersionId: number;
  modelId: number;
  modelSlug: string | null;
  modelName: string | null;
  rateType: string;
  versionNumber: number;
  amount: string;
  currency: string;
  unitQuantity: string;
  billingUnit: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  verifiedAt: string;
  conditions: PricingCondition[];
  sourceUrl: string;
  parentAmount: string | null;
  parentCurrency: string | null;
  delta: string | null;
};

function formatConditionValue(value: unknown) {
  return Array.isArray(value) ? value.join(', ') : String(value);
}

export function ChangeInfiniteList({
  initialRows,
  total,
  totalPages,
  pageSize,
  query
}: {
  initialRows: ChangeRow[];
  total: number;
  totalPages: number;
  pageSize: number;
  query: Record<string, string>;
}) {
  const { t, localizedHref } = useI18n();
  const labels = priceTableLabels(t);
  const [rows, setRows] = useState(initialRows);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const inFlightRef = useRef(false);

  const hasMore = rows.length < total && page < totalPages;

  const loadMore = useCallback(async () => {
    if (inFlightRef.current || !hasMore) return;
    inFlightRef.current = true;
    setLoading(true);
    setError(null);
    const nextPage = page + 1;
    try {
      const params = new URLSearchParams(query);
      params.set('includeHistory', 'true');
      params.set('page', String(nextPage));
      params.set('pageSize', String(pageSize));
      const res = await fetch(`/api/intelligence/changes?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? 'Failed to load changes');
      const nextRows = (json.data?.rows ?? []) as ChangeRow[];
      setRows((prev) => {
        const seen = new Set(prev.map((r) => r.priceVersionId));
        return [...prev, ...nextRows.filter((r) => !seen.has(r.priceVersionId))];
      });
      setPage(nextPage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load changes');
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, [hasMore, page, pageSize, query]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: '180px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loadMore]);

  if (rows.length === 0) {
    return (
      <div className="panel pricing-change-list">
        <div className="empty-state"><Activity size={22} /><strong>{t('publicChanges.empty')}</strong></div>
      </div>
    );
  }

  return (
    <>
      <div className="panel pricing-change-list">
        {rows.map((row, i) => {
          const changeType = row.delta === null ? 'new' : row.delta.startsWith('-') ? 'down' : 'up';
          return (
            <article className="pricing-change-row" key={row.priceVersionId}>
              <div className={`change-icon change-${i % 4}`}>
                <i>{changeType === 'down' ? <ArrowRight size={15} /> : changeType === 'up' ? <TrendingUp size={15} /> : <Activity size={15} />}</i>
              </div>
              <div className="pricing-change-main">
                <div className="pricing-change-name">
                  {row.modelSlug ? (
                    <Link href={localizedHref(`/models/${row.modelSlug}`)}><b>{row.modelName ?? row.modelSlug}</b></Link>
                  ) : <b>{t('publicTable.model')} #{row.modelId}</b>}
                  <span className="change-provider">{row.rateType} · v#{row.versionNumber}</span>
                  <span className={`type-badge ${changeType === 'down' ? 'type-down' : ''}`}>
                    {row.delta ?? t('publicChanges.current')}
                  </span>
                </div>
                <p>{row.effectiveFrom.slice(0, 10)} <span>· {labels.verified}: {row.verifiedAt.slice(0, 10)}{row.effectiveTo ? ` · ${t('publicChanges.closed')}` : ''}</span></p>
                <small>
                  {row.conditions.length === 0 ? labels.noConditions : (
                    <div className="tag-row">
                      {row.conditions.map((c, idx) => (
                        <span className="tag" key={`${c.key}-${idx}`} title={`${c.comparison} · ${c.group}`}>
                          {c.key}={formatConditionValue(c.value)}
                        </span>
                      ))}
                    </div>
                  )}
                </small>
              </div>
              <div className="pricing-change-values">
                <span>{row.parentAmount !== null && row.parentCurrency !== null ? `${row.parentAmount} ${row.parentCurrency}` : '—'} <ArrowRight size={12} /> {row.amount} {row.currency}</span>
                <small>{t('publicChanges.delta')}: {row.delta ?? '—'} / {row.unitQuantity} {row.billingUnit}</small>
              </div>
              <a className="source-link" href={row.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={`${labels.source}: ${row.sourceUrl}`} title={row.sourceUrl}>
                <ExternalLink size={14} />
              </a>
            </article>
          );
        })}
      </div>
      <div ref={sentinelRef} className="infinite-sentinel" aria-live="polite">
        {loading && <span>{t('pricingIntel.loadMoreLoadingChanges')}</span>}
        {!loading && error && (
          <span className="infinite-error">
            {error}{' '}
            <button type="button" className="text-link" onClick={() => void loadMore()}>
              {t('workbench.loadMoreRetry')}
            </button>
          </span>
        )}
        {!loading && !error && hasMore && (
          <button type="button" className="btn-secondary" onClick={() => void loadMore()}>
            {t('pricingIntel.loadMoreChanges')}
          </button>
        )}
        {!loading && !error && !hasMore && (
          <span>{t('pricingIntel.loadMoreDoneChanges')} · {rows.length}/{total}</span>
        )}
      </div>
    </>
  );
}
