import type { Metadata } from 'next';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { buildLocalizedAlternates } from '@/lib/i18n-seo';
import { InfoHero, MethodList, PageTitle, TrustStrip } from '@/components/ui-workbench/primitives';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('publicNav.methodology'),
    description: t('publicMethodology.subtitle'),
    metadataBase: new URL(baseUrl),
    alternates: await buildLocalizedAlternates('/methodology')
  };
}

const SECTIONS = [
  { key: 'verification', titleKey: 'publicMethodology.s1Title', bodyKey: 'publicMethodology.s1Body' },
  { key: 'provenance', titleKey: 'publicMethodology.s2Title', bodyKey: 'publicMethodology.s2Body' },
  { key: 'decimal', titleKey: 'publicMethodology.s3Title', bodyKey: 'publicMethodology.s3Body' },
  { key: 'conditions', titleKey: 'publicMethodology.s4Title', bodyKey: 'publicMethodology.s4Body' },
  { key: 'history', titleKey: 'publicMethodology.s5Title', bodyKey: 'publicMethodology.s5Body' },
  { key: 'estimates', titleKey: 'publicMethodology.s6Title', bodyKey: 'publicMethodology.s6Body' }
] as const;

export default async function MethodologyPage() {
  const t = await getServerT();
  const locale = await getServerLocale();

  return (
    <>
      <PageTitle
        locale={locale}
        eyebrow={t('workbench.methodology')}
        title={t('publicNav.methodology')}
        description={t('publicMethodology.subtitle')}
        action={<span className="demo-tag"><span />{t('workbench.dataNote')}</span>}
      />
      <InfoHero title={t('workbench.trustTitle')} body={t('publicMethodology.s1Body')} tag={t('workbench.dataNote')} />
      <MethodList items={SECTIONS.map((s, i) => ({
        num: String(i + 1).padStart(2, '0'),
        title: t(s.titleKey),
        body: t(s.bodyKey)
      }))} />
      <TrustStrip
        locale={locale}
        title={t('workbench.trustTitle')}
        body={t('publicMethodology.s6Body')}
        href="/models"
        linkLabel={t('workbench.browseAllModels')}
      />
    </>
  );
}
