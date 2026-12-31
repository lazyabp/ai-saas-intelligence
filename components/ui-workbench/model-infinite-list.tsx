'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '@/components/locale-provider';
import type { Locale } from '@/lib/i18n';
import { ModelTable, type ModelTableItem } from './primitives';

type ModelRow = {
  slug: string;
  modelName: string;
  modelId: string;
  supplierName: string;
  supplierSlug: string;
  contextWindow: number | null;
  lastVerifiedAt: string | Date | null;
  sourceUrl: string | null;
};

type Rate = { input?: string; output?: string; currency?: string; unit?: string };

function toItem(row: ModelRow, ratesBySlug: Record<string, Rate>): ModelTableItem {
  const rate = ratesBySlug[row.slug] ?? {};
  return {
    slug: row.slug,
    name: row.modelName,
    modelId: row.modelId,
    providerName: row.supplierName,
    providerSlug: row.supplierSlug,
    ...rate,
    contextWindow: row.contextWindow,
    verifiedAt: row.lastVerifiedAt ? new Date(row.lastVerifiedAt).toISOString().slice(0, 10) : null,
    sourceUrl: row.sourceUrl
  };
}

export function ModelInfiniteList({
  initialItems,
  total,
  totalPages,
  pageSize,
  query,
  ratesBySlug,
  locale,
  emptyLabel
}: {
  initialItems: ModelTableItem[];
  total: number;
  totalPages: number;
  pageSize: number;
  query: Record<string, string>;
  ratesBySlug: Record<string, Rate>;
  locale: Locale;
  emptyLabel: string;
}) {
  const { t } = useI18n();
  const [items, setItems] = useState(initialItems);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const inFlightRef = useRef(false);

  const hasMore = items.length < total && page < totalPages;

  const loadMore = useCallback(async () => {
    if (inFlightRef.current || !hasMore) return;
    inFlightRef.current = true;
    setLoading(true);
    setError(null);
    const nextPage = page + 1;
    try {
      const params = new URLSearchParams(query);
      params.set('page', String(nextPage));
      params.set('pageSize', String(pageSize));
      const res = await fetch(`/api/intelligence/models?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? 'Failed to load models');
      const rows = (json.data?.rows ?? []) as ModelRow[];
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.slug));
        return [...prev, ...rows.filter((r) => !seen.has(r.slug)).map((r) => toItem(r, ratesBySlug))];
      });
      setPage(nextPage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load models');
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, [hasMore, page, pageSize, query, ratesBySlug]);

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

  return (
    <>
      <ModelTable
        locale={locale}
        hideSource
        compareAction
        compareLabel={t('workbench.addToCompare')}
        labels={{
          model: t('workbench.tableModel'),
          provider: t('workbench.tableProvider'),
          input: t('workbench.tableInput'),
          output: t('workbench.tableOutput'),
          context: t('workbench.tableContext'),
          verified: t('workbench.tableVerified'),
          source: t('workbench.tableSource'),
          compare: t('workbench.tableCompare'),
          noMatchingModels: t('workbench.noMatchingModels'),
          adjustSearch: t('workbench.adjustSearch'),
          officialSourceFor: t('workbench.officialSourceFor')
        }}
        emptyLabel={emptyLabel}
        items={items}
      />
      <div ref={sentinelRef} className="infinite-sentinel" aria-live="polite">
        {loading && <span>{t('workbench.loadMoreLoadingModels')}</span>}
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
            {t('workbench.loadMoreModels')}
          </button>
        )}
        {!loading && !error && !hasMore && total > 0 && (
          <span>{t('workbench.loadMoreDoneModels')} · {items.length}/{total}</span>
        )}
      </div>
    </>
  );
}
