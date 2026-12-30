import type { Metadata } from 'next';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { listModels } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { modelQuerySchema, PUBLIC_VERIFICATION_STATUSES } from '@/lib/intelligence/validation';
import { getPublicPriceRows } from '@/lib/pricing/queries';
import { ChevronDown, Filter, Search, SlidersHorizontal, Table2 } from 'lucide-react';
import { CountPill, ModelTable, Note, PageTitle, WorkbenchPagination } from '@/components/ui-workbench/primitives';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('intelligence.publicModelsTitle'),
    description: t('intelligence.publicModelsSubtitle'),
    metadataBase: new URL(baseUrl),
    alternates: { canonical: '/models' }
  };
}

export default async function ModelsPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const raw = searchParamsToRecord(await searchParams);
  const parsed = modelQuerySchema.safeParse(raw);
  const q = parsed.success ? parsed.data : modelQuerySchema.parse({});
  const [page, prices] = await Promise.all([
    listModels(q, { publicOnly: true }),
    getPublicPriceRows({ limit: 1000 })
  ]);
  const basePath = localizedPath('/models', locale);

  const ratesBySlug = new Map<string, { input?: string; output?: string; currency?: string; unit?: string }>();
  for (const p of prices) {
    const entry = ratesBySlug.get(p.modelSlug) ?? { currency: p.currency, unit: `${p.unitQuantity} ${p.billingUnit}` };
    if (p.rateType === 'input_tokens') entry.input = p.amount;
    if (p.rateType === 'output_tokens') entry.output = p.amount;
    ratesBySlug.set(p.modelSlug, entry);
  }

  return (
    <>
      <Note text={t('workbench.disclaimer')} linkHref="/methodology" linkLabel={t('workbench.viewMethodology')} locale={locale} />
      <PageTitle
        eyebrow={t('workbench.indexedModels')}
        title={t('intelligence.publicModelsTitle')}
        description={t('intelligence.publicModelsSubtitle')}
        action={<CountPill icon={Table2}>{page.total}</CountPill>}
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
            <option value="modelName">{t('intelligence.modelName')}</option>
            <option value="modelId">{t('intelligence.modelId')}</option>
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

      <div className="panel model-panel">
        <ModelTable
          locale={locale}
          emptyLabel={t('workbench.noModels')}
          compareAction
          compareLabel={t('workbench.addToCompare')}
          items={page.rows.map((m) => ({
            slug: m.slug,
            name: m.modelName,
            modelId: m.modelId,
            providerName: m.supplierName,
            providerSlug: m.supplierSlug,
            ...(ratesBySlug.get(m.slug) ?? {}),
            contextWindow: m.contextWindow,
            status: m.modelStatus,
            verifiedAt: m.lastVerifiedAt ? new Date(m.lastVerifiedAt).toISOString().slice(0, 10) : null,
            sourceUrl: m.sourceUrl
          }))}
        />
        <div className="table-footer">
          <span>{page.total} {t('intelligence.models')}</span>
          <WorkbenchPagination
            basePath={basePath}
            query={raw}
            page={page.page}
            totalPages={page.totalPages}
            prevLabel={t('pagination.prev')}
            nextLabel={t('pagination.next')}
          />
        </div>
      </div>
      <p className="footnote">{t('publicHome.priceTableNote')}</p>
    </>
  );
}
