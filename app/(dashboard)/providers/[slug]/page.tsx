import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { getSupplierBySlug } from '@/lib/intelligence/queries';
import { StatusBadge } from '@/components/intelligence/status-badge';

type Ctx = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Ctx): Promise<Metadata> {
  const { slug } = await params;
  const supplier = await getSupplierBySlug(slug, true);
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  if (!supplier) return { title: t('intelligence.empty') };
  return {
    title: supplier.name,
    description: `${supplier.name} — ${t('intelligence.publicProvidersSubtitle')}`,
    metadataBase: new URL(baseUrl),
    alternates: { canonical: `/providers/${supplier.slug}` }
  };
}

export default async function ProviderDetailPage({ params }: Ctx) {
  const { slug } = await params;
  const supplier = await getSupplierBySlug(slug, true);
  if (!supplier) notFound();
  const t = await getServerT();
  const locale = await getServerLocale();

  return (
    <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-6">
      <Link href={localizedPath('/providers', locale)} className="text-sm text-gray-600 hover:underline">
        ← {t('intelligence.back')}
      </Link>

      <Card>
        <CardHeader>
          <CardTitle className="text-2xl flex items-center justify-between gap-2 flex-wrap">
            <span>{supplier.name}</span>
            <StatusBadge status={supplier.verificationStatus} label={t(`intelligence.${supplier.verificationStatus}`)} />
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="font-mono text-xs text-gray-500">{supplier.slug}</p>
          {supplier.providerCategory && <p className="text-gray-600">{supplier.providerCategory}</p>}
          <div className="flex flex-wrap gap-4">
            <a href={supplier.website} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
              {t('intelligence.officialWebsite')}
            </a>
            <a href={supplier.pricingUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
              {t('intelligence.pricingPage')}
            </a>
            {supplier.documentationUrl && (
              <a href={supplier.documentationUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                {t('intelligence.documentation')}
              </a>
            )}
          </div>
          <p className="text-xs text-gray-500">
            {t('intelligence.lastVerified')}: {supplier.lastVerifiedAt ? new Date(supplier.lastVerifiedAt).toISOString().slice(0, 10) : '—'}
          </p>
          {(supplier.supportedModalities as string[]).length > 0 && (
            <p className="text-xs text-gray-600">
              {t('intelligence.modalities')}: {(supplier.supportedModalities as string[]).join(', ')}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('intelligence.models')} ({supplier.models.length})</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {supplier.models.length === 0 ? (
            <p className="p-4 text-sm text-gray-500">{t('intelligence.empty')}</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-600">
                <tr>
                  <th className="px-4 py-2 font-medium">{t('intelligence.modelName')}</th>
                  <th className="px-4 py-2 font-medium">{t('intelligence.modelId')}</th>
                  <th className="px-4 py-2 font-medium">{t('intelligence.status')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {supplier.models.map((m) => (
                  <tr key={m.id}>
                    <td className="px-4 py-2">
                      <Link href={localizedPath(`/models/${m.slug}`, locale)} className="text-blue-600 hover:underline">
                        {m.modelName}
                      </Link>
                    </td>
                    <td className="px-4 py-2 font-mono text-xs">{m.modelId}</td>
                    <td className="px-4 py-2">
                      <StatusBadge status={m.verificationStatus} label={t(`intelligence.${m.verificationStatus}`)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
