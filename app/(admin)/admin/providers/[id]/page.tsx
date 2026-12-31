import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { getSupplierBySlug, getSupplierById } from '@/lib/intelligence/queries';
import { parseId } from '@/lib/intelligence/http';
import { StatusBadge } from '@/components/intelligence/status-badge';
import { DeleteActionForm, StatusActionForm } from '@/components/intelligence/admin-forms';
import { SupplierDialog } from '@/components/intelligence/supplier-dialog';

export default async function AdminProviderDetailPage({
  params
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getServerT();
  await requireAdmin();
  const id = parseId((await params).id);
  const supplier = await getSupplierById(id);
  if (!supplier) {
    return <p className="text-sm text-gray-600">{t('intelligence.empty')}</p>;
  }
  const detail = await getSupplierBySlug(supplier.slug, false);
  const models = detail?.models ?? [];
  const sources = detail?.sources ?? [];

  return (
    <section className="space-y-6">
      <Link href="/admin/providers" className="text-sm text-gray-600 hover:underline">
        ← {t('intelligence.back')}
      </Link>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center justify-between gap-2 flex-wrap">
            <span>{supplier.name} <span className="text-xs font-mono text-gray-500">#{supplier.id}</span></span>
            <StatusBadge status={supplier.verificationStatus} label={t(`intelligence.${supplier.verificationStatus}`)} />
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="grid sm:grid-cols-2 gap-2 text-sm">
            <div><dt className="text-gray-500">{t('intelligence.slug')}</dt><dd className="font-mono">{supplier.slug}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.website')}</dt><dd><a href={supplier.website} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline break-all">{supplier.website}</a></dd></div>
            <div><dt className="text-gray-500">{t('intelligence.pricingUrl')}</dt><dd><a href={supplier.pricingUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline break-all">{supplier.pricingUrl}</a></dd></div>
            <div><dt className="text-gray-500">{t('intelligence.logoUrl')}</dt><dd>{supplier.logoUrl ? <img src={supplier.logoUrl} alt={supplier.name} className="h-9 w-9 rounded border border-gray-200 bg-white object-contain" /> : '—'}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.category')}</dt><dd>{supplier.providerCategory ?? '—'}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.lastVerified')}</dt><dd>{supplier.lastVerifiedAt ? new Date(supplier.lastVerifiedAt).toISOString() : '—'}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.modalities')}</dt><dd>{(supplier.supportedModalities as string[]).join(', ') || '—'}</dd></div>
          </dl>
          <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-gray-100">
            <SupplierDialog supplier={{ ...supplier, supportedModalities: supplier.supportedModalities as string[] }} />
            <StatusActionForm id={supplier.id} status={supplier.verificationStatus} kind="supplier" />
            <DeleteActionForm id={supplier.id} kind="supplier" />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">{t('intelligence.models')} ({models.length})</CardTitle></CardHeader>
        <CardContent className="p-0">
          {models.length === 0 ? (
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
                {models.map((m) => (
                  <tr key={m.id}>
                    <td className="px-4 py-2"><Link href={`/admin/models/${m.id}`} className="text-blue-600 hover:underline">{m.modelName}</Link></td>
                    <td className="px-4 py-2 font-mono text-xs">{m.modelId}</td>
                    <td className="px-4 py-2"><StatusBadge status={m.verificationStatus} label={t(`intelligence.${m.verificationStatus}`)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">{t('intelligence.sources')} ({sources.length})</CardTitle></CardHeader>
        <CardContent className="p-0">
          {sources.length === 0 ? (
            <p className="p-4 text-sm text-gray-500">{t('intelligence.empty')}</p>
          ) : (
            <ul className="divide-y divide-gray-100 text-sm">
              {sources.map((s) => (
                <li key={s.id} className="px-4 py-2 flex items-center justify-between gap-4">
                  <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline break-all">{s.url}</a>
                  <span className="text-xs text-gray-500 shrink-0">{s.sourceType}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
