import type { Metadata } from 'next';
import Link from 'next/link';
import { Activity, ArrowRight, BookOpen, Calculator, GitCompareArrows, Layers3, Table2 } from 'lucide-react';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { buildLocalizedAlternates } from '@/lib/i18n-seo';
import { InfoHero, MethodList, PageTitle, TrustStrip } from '@/components/ui-workbench/primitives';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('publicNav.about'),
    description: t('publicAbout.subtitle'),
    metadataBase: new URL(baseUrl),
    alternates: await buildLocalizedAlternates('/about')
  };
}

const EXPLORE = [
  { href: '/providers', icon: Layers3, titleKey: 'workbench.providers', descKey: 'publicAbout.exploreProviders' },
  { href: '/models', icon: Table2, titleKey: 'workbench.models', descKey: 'publicAbout.exploreModels' },
  { href: '/compare', icon: GitCompareArrows, titleKey: 'nav.compare', descKey: 'publicAbout.exploreCompare' },
  { href: '/calculator', icon: Calculator, titleKey: 'nav.calculator', descKey: 'publicAbout.exploreCalculator' },
  { href: '/changes', icon: Activity, titleKey: 'publicNav.changes', descKey: 'publicAbout.exploreChanges' },
  { href: '/methodology', icon: BookOpen, titleKey: 'publicNav.methodology', descKey: 'publicAbout.exploreMethodology' }
] as const;

export default async function AboutPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);

  return (
    <>
      <PageTitle
        locale={locale}
        eyebrow={t('workbench.about')}
        title={t('publicNav.about')}
        description={t('publicAbout.subtitle')}
        action={<span className="demo-tag"><span />{t('workbench.dataNote')}</span>}
      />
      <InfoHero title={t('workbench.aboutTitle')} body={t('publicAbout.p1')} tag={t('workbench.dataNote')} />
      <MethodList items={[
        { num: '01', title: t('publicAbout.dataTitle'), body: t('publicAbout.data1') },
        { num: '02', title: t('publicAbout.data2'), body: t('publicAbout.data2') },
        { num: '03', title: t('publicAbout.data3'), body: t('publicAbout.data3') },
        { num: '04', title: t('workbench.aboutTitle'), body: t('publicAbout.p2') },
        { num: '05', title: t('workbench.estimateNote'), body: t('publicAbout.p3') }
      ]} />
      <section className="panel explore-panel">
        <div className="explore-head">
          <div>
            <h3>{t('publicAbout.exploreTitle')}</h3>
            <p>{t('publicAbout.exploreHint')}</p>
          </div>
        </div>
        <div className="explore-grid">
          {EXPLORE.map((item) => {
            const Icon = item.icon;
            return (
              <Link key={item.href} href={lp(item.href)} className="explore-card">
                <span className="explore-icon"><Icon size={17} /></span>
                <span className="explore-card-body">
                  <strong>{t(item.titleKey)}</strong>
                  <small>{t(item.descKey)}</small>
                </span>
                <ArrowRight size={15} />
              </Link>
            );
          })}
        </div>
      </section>
      <TrustStrip
        locale={locale}
        title={t('workbench.trustTitle')}
        body={t('publicAbout.subtitle')}
        href="/calculator"
        linkLabel={t('pricingIntel.calculate')}
      />
    </>
  );
}
