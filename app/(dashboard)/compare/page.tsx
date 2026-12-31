import type { Metadata } from 'next';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { buildLocalizedAlternates } from '@/lib/i18n-seo';
import { ComparePageView } from '@/components/ui-workbench/compare';
import { Note, PageTitle } from '@/components/ui-workbench/primitives';
import { GitCompareArrows } from 'lucide-react';
import Link from 'next/link';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('pricingIntel.compareTitle'),
    description: t('pricingIntel.compareSubtitle'),
    metadataBase: new URL(baseUrl),
    alternates: await buildLocalizedAlternates('/compare')
  };
}

export default async function ComparePage() {
  const t = await getServerT();
  const locale = await getServerLocale();

  return (
    <>
      <Note text={t('workbench.disclaimer')} linkHref="/methodology" linkLabel={t('workbench.viewMethodology')} locale={locale} />
      <PageTitle
        eyebrow={t('workbench.compare')}
        title={t('pricingIntel.compareTitle')}
        description={t('pricingIntel.compareSubtitle')}
      />
      <ComparePageView />
      <div className="trust-strip">
        <div className="trust-icon"><GitCompareArrows size={20} /></div>
        <div><b>{t('workbench.trustTitle')}</b><p>{t('workbench.trustBody')}</p></div>
        <Link href={localizedPath('/calculator', locale)}>{t('pricingIntel.calculate')} →</Link>
      </div>
    </>
  );
}
