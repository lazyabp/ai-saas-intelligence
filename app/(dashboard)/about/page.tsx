import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { InfoHero, MethodList, PageTitle, TrustStrip } from '@/components/ui-workbench/primitives';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('publicNav.about'),
    description: t('publicAbout.subtitle'),
    metadataBase: new URL(baseUrl),
    alternates: { canonical: '/about' }
  };
}

const EXPLORE = [
  { href: '/providers', key: 'intelligence.providers' },
  { href: '/models', key: 'intelligence.models' },
  { href: '/compare', key: 'nav.compare' },
  { href: '/calculator', key: 'nav.calculator' },
  { href: '/changes', key: 'publicNav.changes' },
  { href: '/methodology', key: 'publicNav.methodology' }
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
      <div className="panel" style={{ marginTop: 13 }}>
        <div className="panel-heading"><div><span className="section-kicker">{t('publicAbout.exploreTitle')}</span><h3>{t('publicAbout.exploreTitle')}</h3></div></div>
        <div className="pricing-fields">
          {EXPLORE.map((item) => (
            <Link key={item.href} href={lp(item.href)} className="text-link">
              {t(item.key)} <ArrowRight size={14} />
            </Link>
          ))}
        </div>
      </div>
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
