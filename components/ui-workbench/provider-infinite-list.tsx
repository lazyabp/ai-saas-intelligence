'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '@/components/locale-provider';
import type { Locale } from '@/lib/i18n';
import { ProviderCards, type ProviderCardItem } from './primitives';

type ProviderRow = {
  slug: string;
  name: string;
  providerCategory: string | null;
  supportedModalities: unknown;
  pricingUrl: string | null;
  logoUrl: string | null;
};

function toCard(row: ProviderRow, modelCounts: Record<string, number>): ProviderCardItem {
  return {
    slug: row.slug,
    name: row.name,
    initials: row.name.slice(0, 2).toUpperCase(),
    category: row.providerCategory ?? '—',
    modalities: Array.isArray(row.supportedModalities) ? row.supportedModalities.map(String) : [],
    modelCount: modelCounts[row.slug] ?? 0,
    source: row.pricingUrl ?? '',
    logoUrl: row.logoUrl
  };
}

export function ProviderInfiniteList({
  initialItems,
  total,
  totalPages,
  pageSize,
  query,
  modelCounts,
  locale
}: {
  initialItems: ProviderCardItem[];
  total: number;
  totalPages: number;
  pageSize: number;
  query: Record<string, string>;
  modelCounts: Record<string, number>;
  locale: Locale;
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
      const res = await fetch(`/api/intelligence/providers?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? 'Failed to load providers');
      const rows = (json.data?.rows ?? []) as ProviderRow[];
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.slug));
        return [...prev, ...rows.filter((r) => !seen.has(r.slug)).map((r) => toCard(r, modelCounts))];
      });
      setPage(nextPage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load providers');
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, [hasMore, page, pageSize, query, modelCounts]);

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
      <ProviderCards
        locale={locale}
        verifiedLabel={t('intelligence.verified')}
        labels={{
          noProvidersTitle: t('workbench.noProvidersFound'),
          noProvidersBody: t('workbench.adjustFilters'),
          modelCountOne: t('workbench.modelCountOne'),
          modelCountMany: t('workbench.modelCountMany')
        }}
        items={items}
      />
      <div ref={sentinelRef} className="infinite-sentinel" aria-live="polite">
        {loading && <span>{t('workbench.loadMoreLoading')}</span>}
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
            {t('workbench.loadMore')}
          </button>
        )}
        {!loading && !error && !hasMore && total > 0 && (
          <span>{t('workbench.loadMoreDone')} · {items.length}/{total}</span>
        )}
      </div>
    </>
  );
}
