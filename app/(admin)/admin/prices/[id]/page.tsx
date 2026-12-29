import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { t } from '@/lib/i18n';
import { listSources } from '@/lib/intelligence/queries';
import { sourceQuerySchema } from '@/lib/intelligence/validation';
import { getPriceById, listPriceHistory } from '@/lib/pricing/queries';
import { PublishPriceForm } from '@/components/pricing/admin-forms';

export default async function AdminPriceDetailPage({
  params
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const price = await getPriceById(id);
  if (!price) notFound();
  const [history, sourcesPage] = await Promise.all([
    listPriceHistory(price.modelId, {
      rateType: price.rateType,
      conditionsDigest: price.conditionsDigest
    }),
    listSources(sourceQuerySchema.parse({ pageSize: 50 }))
  ]);
  const sourceOptions = sourcesPage.rows.map((s) => ({
    id: s.id,
    label: `${s.supplierName} — ${s.url}`
  }));

  return (
    <section className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-medium mb-1">
            {t('pricingIntel.version')} #{price.versionNumber} ({price.rateType})
          </h1>
          <p className="text-sm text-gray-600">
            {t('pricingIntel.model')} #{price.modelId} · {t('pricingIntel.supplier')} #{price.supplierId}
          </p>
        </div>
        <Link href="/admin/prices" className="text-sm text-orange-600 hover:underline">
          {t('pricingIntel.backToPrices')}
        </Link>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">{t('pricingIntel.provenance')}</CardTitle></CardHeader>
        <CardContent className="grid gap-2 text-sm sm:grid-cols-2">
          <div><span className="text-gray-500">{t('pricingIntel.amount')}: </span><span className="font-mono">{price.amount} {price.currency} / {price.unitQuantity} {price.billingUnit}</span></div>
          <div><span className="text-gray-500">{t('pricingIntel.publication')}: </span>{price.publicationStatus} / {price.verificationStatus}</div>
          <div><span className="text-gray-500">{t('pricingIntel.effectiveFrom')}: </span>{price.effectiveFrom}</div>
          <div><span className="text-gray-500">{t('pricingIntel.effectiveTo')}: </span>{price.effectiveTo ?? '—'}</div>
          <div><span className="text-gray-500">{t('pricingIntel.verifiedAt')}: </span>{price.verifiedAt}</div>
          <div><span className="text-gray-500">{t('pricingIntel.confidence')}: </span>{price.confidence ?? '—'}</div>
          <div className="sm:col-span-2 break-all"><span className="text-gray-500">{t('pricingIntel.sourceUrl')}: </span>{price.sourceUrl}</div>
          <div className="sm:col-span-2"><span className="text-gray-500">{t('pricingIntel.conditions')}: </span><code className="text-xs">{JSON.stringify(price.conditions)}</code></div>
          <div className="sm:col-span-2"><span className="text-gray-500">{t('pricingIntel.conditionsDigest')}: </span><code className="text-xs">{price.conditionsDigest || '—'}</code></div>
          {price.changeReason && <div className="sm:col-span-2"><span className="text-gray-500">{t('pricingIntel.changeReason')}: </span>{price.changeReason}</div>}
        </CardContent>
      </Card>

      {price.effectiveTo === null && price.publicationStatus === 'published' && (
        <Card>
          <CardHeader><CardTitle className="text-base">{t('pricingIntel.publishChange')}</CardTitle></CardHeader>
          <CardContent>
            <PublishPriceForm price={price} sources={sourceOptions} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">{t('pricingIntel.history')}</CardTitle></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-gray-600">
              <tr>
                <th className="px-4 py-2 font-medium">{t('pricingIntel.version')}</th>
                <th className="px-4 py-2 font-medium">{t('pricingIntel.amount')}</th>
                <th className="px-4 py-2 font-medium">{t('pricingIntel.effectiveFrom')}</th>
                <th className="px-4 py-2 font-medium">{t('pricingIntel.effectiveTo')}</th>
                <th className="px-4 py-2 font-medium">{t('pricingIntel.verifiedAt')}</th>
                <th className="px-4 py-2 font-medium">{t('pricingIntel.changeReason')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {history.all.map((row) => (
                <tr key={row.priceVersionId}>
                  <td className="px-4 py-2">#{row.versionNumber}</td>
                  <td className="px-4 py-2 font-mono">{row.amount} {row.currency}</td>
                  <td className="px-4 py-2 text-xs">{row.effectiveFrom}</td>
                  <td className="px-4 py-2 text-xs">{row.effectiveTo ?? '— (current)'}</td>
                  <td className="px-4 py-2 text-xs">{row.verifiedAt}</td>
                  <td className="px-4 py-2 text-xs text-gray-600">{row.changeReason ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </section>
  );
}
