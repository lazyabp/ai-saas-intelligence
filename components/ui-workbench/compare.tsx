'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowRight, Check, ExternalLink, GitCompareArrows, Trash2, X } from 'lucide-react';
import { useI18n } from '@/components/locale-provider';
import { stripLocalePrefix } from '@/lib/i18n';
import type { ComparisonResult } from '@/lib/pricing/domain';

const STORAGE_KEY = 'api-intelligence-compare-models';
const MAX_COMPARE = 10;

const DEFAULT_WORKLOAD = {
  monthlyRequests: '10000',
  inputTokens: '1000',
  outputTokens: '500',
  request: '1',
  conditions: {}
};

export type CompareItem = {
  slug: string;
  label: string;
  providerName?: string;
  modelId?: string;
};

type CompareContextValue = {
  items: CompareItem[];
  hydrated: boolean;
  maxCompare: number;
  has: (slug: string) => boolean;
  add: (item: CompareItem) => void;
  toggle: (item: CompareItem) => void;
  remove: (slug: string) => void;
  clear: () => void;
};

const CompareContext = createContext<CompareContextValue | null>(null);

export function useCompare() {
  const ctx = useContext(CompareContext);
  if (!ctx) throw new Error('useCompare must be used within CompareProvider');
  return ctx;
}

function isCompareItem(value: unknown): value is CompareItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.slug === 'string' && typeof item.label === 'string';
}

export function CompareProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<CompareItem[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [maxCompare, setMaxCompare] = useState(2);

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) setItems(parsed.filter(isCompareItem).slice(0, MAX_COMPARE));
      }
    } catch {
      // Ignore malformed or unavailable session storage.
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/billing/entitlements')
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        const limit = json?.data?.entitlements?.compareModels;
        if (typeof limit === 'number' && limit > 0) {
          setMaxCompare(limit);
          setItems((prev) => (prev.length > limit ? prev.slice(0, limit) : prev));
        }
      })
      .catch(() => {
        // Keep the Free plan limit when entitlement lookup fails.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Ignore quota or storage access errors.
    }
  }, [items, hydrated]);

  const has = useCallback((slug: string) => items.some((i) => i.slug === slug), [items]);
  const add = useCallback((item: CompareItem) => {
    setItems((prev) => (prev.some((i) => i.slug === item.slug) || prev.length >= maxCompare ? prev : [...prev, item]));
  }, [maxCompare]);
  const remove = useCallback((slug: string) => {
    setItems((prev) => prev.filter((i) => i.slug !== slug));
  }, []);
  const toggle = useCallback((item: CompareItem) => {
    setItems((prev) => {
      if (prev.some((i) => i.slug === item.slug)) return prev.filter((i) => i.slug !== item.slug);
      return prev.length >= maxCompare ? prev : [...prev, item];
    });
  }, [maxCompare]);
  const clear = useCallback(() => setItems([]), []);

  const value = useMemo(
    () => ({ items, hydrated, maxCompare, has, add, toggle, remove, clear }),
    [items, hydrated, maxCompare, has, add, toggle, remove, clear]
  );

  return <CompareContext.Provider value={value}>{children}</CompareContext.Provider>;
}

export function CompareToggleButton({ item, variant = 'default' }: {
  item: CompareItem;
  variant?: 'default' | 'primary';
}) {
  const { t } = useI18n();
  const { has, toggle, items, maxCompare } = useCompare();
  const active = has(item.slug);
  const full = !active && items.length >= maxCompare;
  const title = active
    ? t('workbench.compareRemove')
    : full
      ? t('features.compareLimitReached').replace('{limit}', String(maxCompare))
      : t('workbench.addToCompare');
  return (
    <button
      type="button"
      className={variant === 'primary' ? 'btn-primary' : `compare-row-btn${active ? ' active' : ''}`}
      aria-pressed={active}
      disabled={full}
      title={title}
      onClick={() => toggle(item)}
    >
      {active ? <Check size={14} /> : <GitCompareArrows size={14} />}
      {active ? t('workbench.compareAdded') : t('workbench.addToCompare')}
    </button>
  );
}

/** Floating shortcut that opens the full comparison page instead of a drawer. */
export function CompareTray() {
  const { t, localizedHref } = useI18n();
  const { items } = useCompare();
  const pathname = usePathname() ?? '/';

  if (items.length === 0) return null;
  if (stripLocalePrefix(pathname) === '/compare') return null;

  return (
    <Link
      href={localizedHref('/compare')}
      className="compare-tray"
      aria-label={`${t('workbench.comparePanelTitle')} (${items.length})`}
    >
      <GitCompareArrows size={17} />
      <span>{t('workbench.compareTray')}</span>
      <b>{items.length}</b>
    </Link>
  );
}

/** Full-page comparison view using the tray's matrix layout. */
export function ComparePageView() {
  const { t, localizedHref } = useI18n();
  const { items, remove, clear } = useCompare();
  const [result, setResult] = useState<ComparisonResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (items.length < 2) {
      setResult(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch('/api/intelligence/compare', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        modelSlugs: items.map((i) => i.slug),
        workload: DEFAULT_WORKLOAD
      })
    })
      .then(async (res) => ({ ok: res.ok, json: await res.json() }))
      .then(({ ok, json }) => {
        if (cancelled) return;
        if (!ok) {
          setError(json?.error?.message ?? 'Comparison failed.');
          setResult(null);
        } else {
          setResult(json.data as ComparisonResult);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Comparison failed.');
        setResult(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [items]);

  const entryBySlug = new Map((result?.models ?? []).map((e) => [e.modelSlug, e]));
  const allRateValues = (result?.rates ?? []).flatMap((r) => r.values);
  const findRateValue = (slug: string) => allRateValues.find((v) => v.modelSlug === slug);

  const rows: { label: string; values: React.ReactNode[] }[] = [];
  if (result) {
    rows.push({
      label: t('workbench.compareProvider'),
      values: items.map((i) => entryBySlug.get(i.slug)?.providerName ?? i.providerName ?? '—')
    });
    rows.push({
      label: t('workbench.compareModelId'),
      values: items.map((i) => i.modelId ?? '—')
    });
    for (const rate of result.rates) {
      rows.push({
        label: rate.rateType,
        values: items.map((i) => {
          const v = rate.values.find((x) => x.modelSlug === i.slug);
          return v && v.amount !== null
            ? `${v.amount} ${v.currency ?? ''} / ${v.unitQuantity ?? '1'} ${v.billingUnit ?? ''}`
            : '—';
        })
      });
    }
    rows.push({
      label: t('workbench.compareEstimate'),
      values: items.map((i) => {
        const estimate = entryBySlug.get(i.slug)?.estimate;
        return estimate?.monthlyCost != null ? `${estimate.monthlyCost} ${estimate.currency ?? ''}` : '—';
      })
    });
    rows.push({
      label: t('workbench.compareVerifiedAt'),
      values: items.map((i) => findRateValue(i.slug)?.verifiedAt?.slice(0, 10) ?? '—')
    });
    rows.push({
      label: t('workbench.compareSource'),
      values: items.map((i) => {
        const url = findRateValue(i.slug)?.sourceUrl;
        return url ? (
          <a className="source-link" href={url} target="_blank" rel="noopener noreferrer" title={url} aria-label={`${t('workbench.compareSource')}: ${url}`}>
            <ExternalLink size={14} />
          </a>
        ) : '—';
      })
    });
  }

  return (
    <section className="panel compare-view" aria-label={t('workbench.comparePanelTitle')}>
      <div className="compare-view-head">
        <div>
          <span className="section-kicker">{t('workbench.compareTray')}</span>
          <h2>{t('workbench.comparePanelTitle')} <span>({items.length})</span></h2>
        </div>
        {items.length > 0 && (
          <div className="compare-view-actions">
            <button type="button" className="btn-secondary" onClick={clear}>
              <Trash2 size={14} />{t('workbench.compareClear')}
            </button>
          </div>
        )}
      </div>

      {items.length > 0 && (
        <div className="compare-chips">
          {items.map((i) => (
            <span className="compare-chip" key={i.slug}>
              <span>{i.label}</span>
              <button type="button" onClick={() => remove(i.slug)} aria-label={`${t('workbench.compareRemove')}: ${i.label}`}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="compare-view-body">
        {items.length < 2 ? (
          <div className="empty-state">
            <GitCompareArrows size={22} />
            <strong>{t('workbench.compareHint')}</strong>
            <Link href={localizedHref('/models')} className="btn-primary">
              {t('workbench.browseAllModels')} <ArrowRight size={14} />
            </Link>
          </div>
        ) : loading ? (
          <div className="empty-state"><GitCompareArrows size={22} /><strong>{t('workbench.compareLoading')}</strong></div>
        ) : error ? (
          <div className="empty-state"><GitCompareArrows size={22} /><strong>{error}</strong></div>
        ) : result ? (
          <>
            <div className="compare-matrix-wrap">
              <table className="compare-matrix">
                <thead>
                  <tr>
                    <th>{t('workbench.compareAttribute')}</th>
                    {items.map((i) => (
                      <th key={i.slug}>
                        <Link href={localizedHref(`/models/${i.slug}`)}>{i.label}</Link>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.label}>
                      <th scope="row">{row.label}</th>
                      {row.values.map((value, idx) => (
                        <td key={`${row.label}-${items[idx]?.slug ?? idx}`}>{value}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
