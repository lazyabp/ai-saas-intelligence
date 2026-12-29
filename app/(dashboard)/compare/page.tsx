import type { Metadata } from 'next';
import Link from 'next/link';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { listModels } from '@/lib/intelligence/queries';
import { modelQuerySchema } from '@/lib/intelligence/validation';
import { CompareForm } from '@/components/pricing/compare-form';
import { PageHeader } from '@/components/public/page-header';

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
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-6">
      <PageHeader
        eyebrow={t('publicHome.eyebrow')}
        title={t('pricingIntel.compareTitle')}
        description={t('pricingIntel.compareSubtitle')}
        meta={`${t('shared.total')}: ${models.length}`}
      />
      {models.length === 0 ? (
        <p className="text-sm text-gray-600">{t('pricingIntel.noModels')}</p>
      ) : (
        <CompareForm models={models} />
      )}
      <Link href={localizedPath('/calculator', locale)} className="text-sm text-orange-600 hover:underline">
        {t('pricingIntel.calculate')}
      </Link>
    </main>
  );
}
