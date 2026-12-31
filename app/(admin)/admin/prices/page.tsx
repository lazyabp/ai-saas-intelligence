import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { listModels, listSources } from '@/lib/intelligence/queries';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { modelQuerySchema, sourceQuerySchema } from '@/lib/intelligence/validation';
import { listPrices } from '@/lib/pricing/queries';
import { RATE_TYPES } from '@/lib/pricing/domain';
import { priceQuerySchema } from '@/lib/pricing/validation';
import { PriceDialog } from '@/components/pricing/price-dialog';
import { PublishPriceDialog } from '@/components/pricing/publish-price-dialog';
import { StatusBadge } from '@/components/intelligence/status-badge';

export default async function AdminPricesPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  await requireAdmin();
  const raw = searchParamsToRecord(await searchParams);
  const parsed = priceQuerySchema.safeParse(raw);
  const query = parsed.success ? parsed.data : priceQuerySchema.parse({});
  const [page, modelsPage, sourcesPage] = await Promise.all([
    listPrices(query, { publicOnly: false }),
    listModels(modelQuerySchema.parse({ pageSize: 50 })),
    listSources(sourceQuerySchema.parse({ pageSize: 50 }))
  ]);
  const modelOptions = modelsPage.rows.map((m) => ({
    id: m.id,
    label: `${m.supplierName} / ${m.modelName} (${m.modelId})`
  }));
  const sourceOptions = sourcesPage.rows.map((s) => ({
    id: s.id,
    label: `${s.supplierName} — ${s.url}`
  }));

  return (
    <section className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-medium mb-1">{t('pricingIntel.adminTitle')}</h1>
          <p className="text-sm text-gray-600">{t('pricingIntel.adminSubtitle')}</p>
        </div>
        <PriceDialog models={modelOptions} sources={sourceOptions} />
      </div>

      <form method="GET" className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor="prices-q" className="text-xs text-gray-600">{t('shared.search')}</label>
          <input id="prices-q" name="q" defaultValue={query.q} className="h-9 rounded-md border border-gray-200 bg-white px-2 text-sm" />
        </div>
        <div className="space-y-1">
          <label htmlFor="prices-rate" className="text-xs text-gray-600">{t('pricingIntel.rateType')}</label>
          <select id="prices-rate" name="rateType" defaultValue={query.rateType ?? ''} className="h-9 rounded-md border border-gray-200 bg-white px-2 text-sm">
            <option value="">All</option>
            {RATE_TYPES.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="prices-currency" className="text-xs text-gray-600">{t('pricingIntel.currency')}</label>
          <input id="prices-currency" name="currency" defaultValue={query.currency ?? ''} placeholder="USD" className="h-9 w-24 rounded-md border border-gray-200 bg-white px-2 text-sm" />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="includeHistory" value="true" defaultChecked={query.includeHistory} />
          {t('pricingIntel.includeHistory')}
        </label>
        <button type="submit" className="h-9 rounded-md bg-gray-900 px-4 text-sm text-white">
          {t('intelligence.apply')}
        </button>
      </form>

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-gray-600">
              <tr>
                <th className="px-4 py-2 font-medium">ID</th>
                <th className="px-4 py-2 font-medium">{t('pricingIntel.model')}</th>
                <th className="px-4 py-2 font-medium">{t('pricingIntel.rateType')}</th>
                <th className="px-4 py-2 font-medium">{t('pricingIntel.amount')}</th>
                <th className="px-4 py-2 font-medium">{t('intelligence.status')}</th>
                <th className="px-4 py-2 font-medium">{t('pricingIntel.publication')}</th>
                <th className="px-4 py-2 font-medium">{t('pricingIntel.verifiedAt')}</th>
                <th className="px-4 py-2 font-medium text-right">{t('shared.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {page.rows.map((row) => (
                <tr key={row.priceVersionId}>
                  <td className="px-4 py-2 text-gray-500">#{row.versionNumber} ({row.priceVersionId})</td>
                  <td className="px-4 py-2">Model #{row.modelId}</td>
                  <td className="px-4 py-2">{row.rateType}</td>
                  <td className="px-4 py-2 font-mono">{row.amount} {row.currency} / {row.unitQuantity} {row.billingUnit}</td>
                  <td className="px-4 py-2">
                    <StatusBadge
                      status={row.verificationStatus}
                      label={t(`intelligence.${row.verificationStatus}`)}
                    />
                  </td>
                  <td className="px-4 py-2">
                    <StatusBadge
                      status={row.publicationStatus}
                      label={t(`intelligence.${row.publicationStatus}`)}
                    />
                  </td>
                  <td className="px-4 py-2 text-xs text-gray-600">{row.verifiedAt.slice(0, 10)}</td>
                  <td className="px-4 py-2 text-right">
                    <div className="flex justify-end items-center gap-3">
                      {row.effectiveTo === null && row.publicationStatus === 'published' && (
                        <PublishPriceDialog price={row} sources={sourceOptions} />
                      )}
                      <Link href={`/admin/prices/${row.priceVersionId}`} className="text-orange-600 hover:underline">
                        {t('intelligence.detail')}
                      </Link>
                    </div>
                  </td>
                </tr>
              ))}
              {page.rows.length === 0 && (
                <tr><td colSpan={8} className="px-4 py-8 text-center text-gray-500">{t('shared.empty')}</td></tr>
              )}
            </tbody>
          </table>
          <div className="px-4 py-3 text-xs text-gray-500">
            {page.total} total · page {page.page}/{page.totalPages}
          </div>
        </CardContent>
      </Card>
    </section>
  );
}
