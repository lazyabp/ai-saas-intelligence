import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { getModelBySlug } from '@/lib/intelligence/queries';
import { StatusBadge } from '@/components/intelligence/status-badge';

type Ctx = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Ctx): Promise<Metadata> {
  const { slug } = await params;
  const model = await getModelBySlug(slug, true);
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  if (!model) return { title: t('intelligence.empty') };
  return {
    title: `${model.modelName} — ${model.supplier.name}`,
    description: `${model.modelName} (${model.modelId}) — ${t('intelligence.publicModelsSubtitle')}`,
    metadataBase: new URL(baseUrl),
    alternates: { canonical: `/models/${model.slug}` }
  };
}

export default async function ModelDetailPage({ params }: Ctx) {
  const { slug } = await params;
  const model = await getModelBySlug(slug, true);
  if (!model) notFound();
  const t = await getServerT();
  const locale = await getServerLocale();

  return (
    <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-6">
      <Link href={localizedPath('/models', locale)} className="text-sm text-gray-600 hover:underline">
        ← {t('intelligence.back')}
      </Link>

      <Card>
        <CardHeader>
          <CardTitle className="text-2xl flex items-center justify-between gap-2 flex-wrap">
            <span>{model.modelName}</span>
            <StatusBadge status={model.verificationStatus} label={t(`intelligence.${model.verificationStatus}`)} />
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="font-mono text-xs text-gray-500">{model.modelId} · {model.slug}</p>
          <p className="text-gray-700">
            {t('intelligence.supplier')}:{' '}
            <Link href={localizedPath(`/providers/${model.supplier.slug}`, locale)} className="text-blue-600 hover:underline">
              {model.supplier.name}
            </Link>
          </p>
          <dl className="grid sm:grid-cols-2 gap-2">
            <div><dt className="text-gray-500">{t('intelligence.modality')}</dt><dd>{model.modality ?? '—'}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.modelStatus')}</dt><dd>{model.modelStatus}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.contextWindow')}</dt><dd>{model.contextWindow ?? '—'}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.lastVerified')}</dt><dd>{model.lastVerifiedAt ? new Date(model.lastVerifiedAt).toISOString().slice(0, 10) : '—'}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.inputModalities')}</dt><dd>{(model.inputModalities as string[]).join(', ') || '—'}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.outputModalities')}</dt><dd>{(model.outputModalities as string[]).join(', ') || '—'}</dd></div>
          </dl>
          {model.sourceUrl && (
            <p>
              <a href={model.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline break-all">
                {t('intelligence.officialSource')}: {model.sourceUrl}
              </a>
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">{t('intelligence.pricing')}</CardTitle></CardHeader>
        <CardContent>
          {model.publishedPriceCount === 0 ? (
            <p className="text-sm text-gray-500">{t('intelligence.noPrices')}</p>
          ) : (
            <p className="text-sm text-gray-600">{model.publishedPriceCount} published price record(s).</p>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
