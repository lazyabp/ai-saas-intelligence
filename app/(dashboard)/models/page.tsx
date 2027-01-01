import type { Metadata } from 'next';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { buildLocalizedAlternates } from '@/lib/i18n-seo';
import { listModels } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { modelQuerySchema, PUBLIC_VERIFICATION_STATUSES } from '@/lib/intelligence/validation';
import { getPublicPriceRows } from '@/lib/pricing/queries';
import { getPublicHistorySince } from '@/lib/billing/server';
import { Table2 } from 'lucide-react';
import { CountPill, Note, PageTitle } from '@/components/ui-workbench/primitives';
import { ModelFilterToolbar } from '@/components/ui-workbench/model-filter-toolbar';
import { ModelInfiniteList } from '@/components/ui-workbench/model-infinite-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('intelligence.publicModelsTitle'),
    description: t('intelligence.publicModelsSubtitle'),
    metadataBase: new URL(baseUrl),
    alternates: await buildLocalizedAlternates('/models')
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
  const q = { ...(parsed.success ? parsed.data : modelQuerySchema.parse({})), pageSize: 20 };
  const since = await getPublicHistorySince();
  const [page, prices] = await Promise.all([
    listModels(q, { publicOnly: true }),
    getPublicPriceRows({ limit: 1000, since })
  ]);

  const ratesBySlug: Record<string, { input?: string; output?: string; currency?: string; unit?: string }> = {};
  for (const p of prices) {
    const entry = ratesBySlug[p.modelSlug] ?? { currency: p.currency, unit: `${p.unitQuantity} ${p.billingUnit}` };
    if (p.rateType === 'input_tokens') entry.input = p.amount;
    if (p.rateType === 'output_tokens') entry.output = p.amount;
    ratesBySlug[p.modelSlug] = entry;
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

      <ModelFilterToolbar
        key={`${locale}:${JSON.stringify(raw)}`}
        locale={locale}
        q={q.q}
        verificationStatus={q.verificationStatus}
        sort={q.sort}
        order={q.order}
        statuses={PUBLIC_VERIFICATION_STATUSES}
        labels={{
          search: t('intelligence.searchPlaceholder'),
          status: t('intelligence.status'),
          all: t('shared.all'),
          sort: t('intelligence.sort'),
          modelName: t('intelligence.modelName'),
          modelId: t('intelligence.modelId'),
          lastVerified: t('intelligence.lastVerified'),
          order: t('intelligence.order'),
          asc: t('intelligence.asc'),
          desc: t('intelligence.desc'),
          apply: t('intelligence.apply')
        }}
      />

      <div className="panel model-panel">
        <ModelInfiniteList
          key={JSON.stringify(raw)}
          locale={locale}
          emptyLabel={t('workbench.noModels')}
          initialItems={page.rows.map((m) => ({
            slug: m.slug,
            name: m.modelName,
            modelId: m.modelId,
            providerName: m.supplierName,
            providerSlug: m.supplierSlug,
            ...(ratesBySlug[m.slug] ?? {}),
            contextWindow: m.contextWindow,
            status: m.modelStatus,
            verifiedAt: m.lastVerifiedAt ? new Date(m.lastVerifiedAt).toISOString().slice(0, 10) : null,
            sourceUrl: m.sourceUrl
          }))}
          total={page.total}
          totalPages={page.totalPages}
          pageSize={page.pageSize}
          query={Object.fromEntries(
            Object.entries(raw).filter(([k, v]) => k !== 'page' && k !== 'pageSize' && typeof v === 'string' && v !== '')
          )}
          ratesBySlug={ratesBySlug}
        />
      </div>
      <p className="footnote">{t('publicHome.priceTableNote')}</p>
    </>
  );
}
