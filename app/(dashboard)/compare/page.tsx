import type { Metadata } from 'next';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { listModels } from '@/lib/intelligence/queries';
import { modelQuerySchema } from '@/lib/intelligence/validation';
import { CompareForm } from '@/components/pricing/compare-form';
import { CountPill, Note, PageTitle } from '@/components/ui-workbench/primitives';
import { GitCompareArrows } from 'lucide-react';
import Link from 'next/link';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('pricingIntel.compareTitle'),
    description: t('pricingIntel.compareSubtitle'),
    metadataBase: new URL(baseUrl),
    alternates: { canonical: '/compare' }
  };
}

export default async function ComparePage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const modelsPage = await listModels(modelQuerySchema.parse({ pageSize: 50 }), {
    publicOnly: true
  });
  const models = modelsPage.rows.map((m) => ({
    slug: m.slug,
    label: `${m.supplierName} / ${m.modelName} (${m.modelId})`
  }));

  return (
    <>
      <Note text={t('workbench.disclaimer')} linkHref="/methodology" linkLabel={t('workbench.viewMethodology')} locale={locale} />
      <PageTitle
        eyebrow={t('workbench.compare')}
        title={t('pricingIntel.compareTitle')}
        description={t('pricingIntel.compareSubtitle')}
        action={<CountPill icon={GitCompareArrows}>{models.length}</CountPill>}
      />
      {models.length === 0 ? (
        <div className="panel"><div className="empty-state"><GitCompareArrows size={22} /><strong>{t('pricingIntel.noModels')}</strong></div></div>
      ) : (
        <CompareForm models={models} />
      )}
      <div className="trust-strip">
        <div className="trust-icon"><GitCompareArrows size={20} /></div>
        <div><b>{t('workbench.trustTitle')}</b><p>{t('workbench.trustBody')}</p></div>
        <Link href={localizedPath('/calculator', locale)}>{t('pricingIntel.calculate')} →</Link>
      </div>
    </>
  );
}
