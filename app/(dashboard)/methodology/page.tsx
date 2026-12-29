import type { Metadata } from 'next';
import { getServerT } from '@/lib/i18n-server';
import { PageHeader } from '@/components/public/page-header';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('publicNav.methodology'),
    description: t('publicMethodology.subtitle'),
    metadataBase: new URL(baseUrl),
    alternates: { canonical: '/methodology' }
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
  return (
    <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <PageHeader
        eyebrow={t('publicHome.eyebrow')}
        title={t('publicNav.methodology')}
        description={t('publicMethodology.subtitle')}
      />
      <div className="divide-y divide-gray-200 border-y border-gray-200">
        {SECTIONS.map((s, i) => (
          <section key={s.key} className="grid gap-2 sm:grid-cols-12 py-5">
            <div className="sm:col-span-1 font-mono text-xs text-gray-400">{String(i + 1).padStart(2, '0')}</div>
            <h2 className="sm:col-span-4 text-sm font-semibold text-gray-900">{t(s.titleKey)}</h2>
            <p className="sm:col-span-7 text-sm text-gray-600 leading-relaxed">{t(s.bodyKey)}</p>
          </section>
        ))}
      </div>
    </main>
  );
}
