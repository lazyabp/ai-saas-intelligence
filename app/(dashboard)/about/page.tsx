import type { Metadata } from 'next';
import Link from 'next/link';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { PageHeader } from '@/components/public/page-header';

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

export default async function AboutPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);

  return (
    <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <PageHeader
        eyebrow={t('publicHome.eyebrow')}
        title={t('publicNav.about')}
        description={t('publicAbout.subtitle')}
      />
      <div className="space-y-5 text-sm text-gray-700 leading-relaxed">
        <p>{t('publicAbout.p1')}</p>
        <p>{t('publicAbout.p2')}</p>
        <p>{t('publicAbout.p3')}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="border border-gray-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-gray-900">{t('publicAbout.dataTitle')}</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-gray-600">
            <li>{t('publicAbout.data1')}</li>
            <li>{t('publicAbout.data2')}</li>
            <li>{t('publicAbout.data3')}</li>
          </ul>
        </div>
        <div className="border border-gray-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-gray-900">{t('publicAbout.exploreTitle')}</h2>
          <div className="mt-2 flex flex-col gap-1.5 text-xs">
            <Link href={lp('/providers')} className="text-orange-700 hover:underline">{t('intelligence.providers')}</Link>
            <Link href={lp('/models')} className="text-orange-700 hover:underline">{t('intelligence.models')}</Link>
            <Link href={lp('/calculator')} className="text-orange-700 hover:underline">{t('nav.calculator')}</Link>
            <Link href={lp('/compare')} className="text-orange-700 hover:underline">{t('nav.compare')}</Link>
            <Link href={lp('/changes')} className="text-orange-700 hover:underline">{t('publicNav.changes')}</Link>
            <Link href={lp('/methodology')} className="text-orange-700 hover:underline">{t('publicNav.methodology')}</Link>
          </div>
        </div>
      </div>
    </main>
  );
}
