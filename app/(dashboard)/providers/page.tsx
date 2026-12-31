import type { Metadata } from 'next';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { buildLocalizedAlternates } from '@/lib/i18n-seo';
import { count, eq } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { aiModels, aiSuppliers } from '@/lib/db/intelligence-schema';
import { listSuppliers } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { supplierQuerySchema, PUBLIC_VERIFICATION_STATUSES } from '@/lib/intelligence/validation';
import { ChevronDown, Filter, Layers3, Search, SlidersHorizontal } from 'lucide-react';
import { CountPill, Note, PageTitle } from '@/components/ui-workbench/primitives';
import { ProviderInfiniteList } from '@/components/ui-workbench/provider-infinite-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('intelligence.publicProvidersTitle'),
    description: t('intelligence.publicProvidersSubtitle'),
    metadataBase: new URL(baseUrl),
    alternates: await buildLocalizedAlternates('/providers')
  };
}

export default async function ProvidersPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const raw = searchParamsToRecord(await searchParams);
  const parsed = supplierQuerySchema.safeParse(raw);
  const q = { ...(parsed.success ? parsed.data : supplierQuerySchema.parse({})), pageSize: 20 };
  const [page, modelCountRows] = await Promise.all([
    listSuppliers(q, { publicOnly: true }),
    db
      .select({ slug: aiSuppliers.slug, c: count() })
      .from(aiModels)
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiModels.supplierId))
      .groupBy(aiSuppliers.slug)
  ]);
  const modelCounts = Object.fromEntries(modelCountRows.map((r) => [r.slug, Number(r.c)]));
  const basePath = localizedPath('/providers', locale);

  return (
    <>
      <Note text={t('workbench.disclaimer')} linkHref="/methodology" linkLabel={t('workbench.viewMethodology')} locale={locale} />
      <PageTitle
        eyebrow={t('workbench.providerCoverage')}
        title={t('intelligence.publicProvidersTitle')}
        description={t('intelligence.publicProvidersSubtitle')}
        action={<CountPill icon={Layers3}>{page.total}</CountPill>}
      />

      <form method="GET" action={basePath} className="filter-toolbar">
        <label className="filter-search">
          <Search size={15} />
          <input aria-label={t('intelligence.searchPlaceholder')} name="q" defaultValue={q.q} placeholder={t('intelligence.searchPlaceholder')} />
        </label>
        <label className="filter-select">
          <Filter size={14} />
          <select aria-label={t('intelligence.status')} name="verificationStatus" defaultValue={q.verificationStatus ?? ''}>
            <option value="">{t('shared.all')}</option>
            {PUBLIC_VERIFICATION_STATUSES.map((s) => (
              <option key={s} value={s}>{t(`intelligence.${s}`)}</option>
            ))}
          </select>
          <ChevronDown size={13} />
        </label>
        <label className="filter-select">
          <SlidersHorizontal size={14} />
          <select aria-label={t('intelligence.sort')} name="sort" defaultValue={q.sort}>
            <option value="name">{t('intelligence.name')}</option>
            <option value="slug">{t('intelligence.slug')}</option>
            <option value="lastVerifiedAt">{t('intelligence.lastVerified')}</option>
          </select>
          <ChevronDown size={13} />
        </label>
        <label className="filter-select">
          <select aria-label={t('intelligence.order')} name="order" defaultValue={q.order}>
            <option value="asc">{t('intelligence.asc')}</option>
            <option value="desc">{t('intelligence.desc')}</option>
          </select>
          <ChevronDown size={13} />
        </label>
        <button type="submit" className="btn-secondary">{t('intelligence.apply')}</button>
      </form>

      <div className="listing-intro">
        <span>{t('workbench.providers')}</span>
        <span>{t('workbench.modalities')} / {t('intelligence.models')}</span>
        <span>{t('pricingIntel.verifiedAt')}</span>
      </div>

      <ProviderInfiniteList
        key={JSON.stringify(raw)}
        locale={locale}
        initialItems={page.rows.map((p) => ({
          slug: p.slug,
          name: p.name,
          initials: p.name.slice(0, 2).toUpperCase(),
          category: p.providerCategory ?? '—',
          modalities: Array.isArray(p.supportedModalities) ? p.supportedModalities.map(String) : [],
          modelCount: modelCounts[p.slug] ?? 0,
          source: p.pricingUrl,
          logoUrl: p.logoUrl
        }))}
        total={page.total}
        totalPages={page.totalPages}
        pageSize={page.pageSize}
        query={Object.fromEntries(
          Object.entries(raw).filter(([k, v]) => k !== 'page' && k !== 'pageSize' && typeof v === 'string')
        )}
        modelCounts={modelCounts}
      />
      <p className="footnote">{t('publicHome.priceTableNote')}</p>
    </>
  );
}
