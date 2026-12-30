'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronDown, Filter, Search, SlidersHorizontal } from 'lucide-react';
import { useI18n } from '@/components/locale-provider';
import { localizedPath, type Locale } from '@/lib/i18n';

export function ModelFilterToolbar({
  locale,
  q,
  verificationStatus,
  sort,
  order,
  statuses,
  labels
}: {
  locale: Locale;
  q: string;
  verificationStatus?: string;
  sort: string;
  order: string;
  statuses: readonly string[];
  labels: {
    search: string;
    status: string;
    all: string;
    sort: string;
    modelName: string;
    modelId: string;
    lastVerified: string;
    order: string;
    asc: string;
    desc: string;
    apply: string;
  };
}) {
  const { t } = useI18n();
  const router = useRouter();
  const basePath = localizedPath('/models', locale);
  const [queryText, setQueryText] = useState(q);
  const [status, setStatus] = useState(verificationStatus ?? '');
  const [sortBy, setSortBy] = useState(sort);
  const [sortOrder, setSortOrder] = useState(order);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(false);

  const navigate = (next: {
    q: string;
    status: string;
    sort: string;
    order: string;
  }) => {
    const params = new URLSearchParams();
    if (next.q.trim()) params.set('q', next.q.trim());
    if (next.status) params.set('verificationStatus', next.status);
    if (next.sort !== 'modelName') params.set('sort', next.sort);
    if (next.order !== 'asc') params.set('order', next.order);
    const qs = params.toString();
    const target = qs ? `${basePath}?${qs}` : basePath;
    if (typeof window !== 'undefined' && `${window.location.pathname}${window.location.search}` === target) return;
    router.push(target);
  };

  useEffect(() => {
    setQueryText(q);
    setStatus(verificationStatus ?? '');
    setSortBy(sort);
    setSortOrder(order);
  }, [q, verificationStatus, sort, order]);

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      navigate({ q: queryText, status, sort: sortBy, order: sortOrder });
    }, 350);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [queryText, status, sortBy, sortOrder]);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (timerRef.current) clearTimeout(timerRef.current);
    navigate({ q: queryText, status, sort: sortBy, order: sortOrder });
  };

  return (
    <form onSubmit={submit} className="filter-toolbar" role="search">
      <label className="filter-search">
        <Search size={15} />
        <input
          aria-label={labels.search}
          name="q"
          value={queryText}
          onChange={(e) => setQueryText(e.target.value)}
          placeholder={labels.search}
        />
      </label>
      <label className="filter-select">
        <Filter size={14} />
        <select
          aria-label={labels.status}
          name="verificationStatus"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{labels.all}</option>
          {statuses.map((s) => (
            <option key={s} value={s}>{t(`intelligence.${s}`)}</option>
          ))}
        </select>
        <ChevronDown size={13} />
      </label>
      <label className="filter-select">
        <SlidersHorizontal size={14} />
        <select
          aria-label={labels.sort}
          name="sort"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
        >
          <option value="modelName">{labels.modelName}</option>
          <option value="modelId">{labels.modelId}</option>
          <option value="lastVerifiedAt">{labels.lastVerified}</option>
        </select>
        <ChevronDown size={13} />
      </label>
      <label className="filter-select">
        <select
          aria-label={labels.order}
          name="order"
          value={sortOrder}
          onChange={(e) => setSortOrder(e.target.value)}
        >
          <option value="asc">{labels.asc}</option>
          <option value="desc">{labels.desc}</option>
        </select>
      </label>
      <button type="submit" className="btn-secondary">{labels.apply}</button>
    </form>
  );
}
