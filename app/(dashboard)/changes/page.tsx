import type { Metadata } from 'next';
import Link from 'next/link';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { inArray } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { aiModels } from '@/lib/db/intelligence-schema';
import { searchParamsToRecord } from '@/lib/intelligence/http';
import { Decimal } from '@/lib/pricing/decimal';
import { RATE_TYPES } from '@/lib/pricing/domain';
import { listPrices } from '@/lib/pricing/queries';
import { priceQuerySchema } from '@/lib/pricing/validation';
import { PageHeader } from '@/components/public/page-header';
import { ConditionChips, SourceProvenance, priceTableLabels } from '@/components/public/price-table';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('publicNav.changes'),
    description: t('publicChanges.subtitle'),
    metadataBase: new URL(baseUrl),
    alternates: { canonical: '/changes' }
  };
}

export default async function ChangesPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const lp = (path: string) => localizedPath(path, locale);
  const raw = searchParamsToRecord(await searchParams);
  const parsed = priceQuerySchema.safeParse({ ...raw, includeHistory: 'true' });
  const query = parsed.success ? parsed.data : priceQuerySchema.parse({ includeHistory: 'true' });
  const page = await listPrices(query, { publicOnly: true });
  const labels = priceTableLabels(t);

  const byId = new Map(page.rows.map((p) => [p.priceVersionId, p]));
  const modelMap = new Map<number, { slug: string; name: string }>();
  const modelIds = [...new Set(page.rows.map((p) => p.modelId))];
  if (modelIds.length > 0) {
    const modelRows = await db
      .select({ id: aiModels.id, slug: aiModels.slug, name: aiModels.modelName })
      .from(aiModels)
      .where(inArray(aiModels.id, modelIds));
    for (const m of modelRows) modelMap.set(m.id, { slug: m.slug, name: m.name });
  }

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-6">
      <PageHeader
        eyebrow={t('publicHome.eyebrow')}
        title={t('publicNav.changes')}
        description={t('publicChanges.subtitle')}
        meta={`${t('shared.total')}: ${page.total}`}
      />

      <form method="GET" action={lp('/changes')} className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor="changes-model" className="text-xs text-gray-600">{t('pricingIntel.modelSlug')}</label>
          <input id="changes-model" name="modelSlug" defaultValue={query.modelSlug ?? ''} className="h-9 rounded-md border border-gray-200 bg-white px-2 text-sm" />
        </div>
        <div className="space-y-1">
          <label htmlFor="changes-rate" className="text-xs text-gray-600">{labels.rateType}</label>
          <select id="changes-rate" name="rateType" defaultValue={query.rateType ?? ''} className="h-9 rounded-md border border-gray-200 bg-white px-2 text-sm">
            <option value="">{t('shared.all')}</option>
            {RATE_TYPES.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <button type="submit" className="h-9 rounded-md bg-gray-900 px-4 text-sm text-white">
          {t('intelligence.apply')}
        </button>
      </form>

      <div className="border border-gray-200 bg-white overflow-x-auto">
        <table className="w-full min-w-[980px] border-collapse text-left text-[13px]">
          <thead>
            <tr className="border-b border-gray-200 bg-gray-50 text-[11px] uppercase tracking-wider text-gray-600">
              <th className="px-3 py-2.5 font-semibold">{t('pricingIntel.effectiveFrom')}</th>
              <th className="px-3 py-2.5 font-semibold">{labels.model}</th>
              <th className="px-3 py-2.5 font-semibold">{labels.rateType}</th>
              <th className="px-3 py-2.5 font-semibold text-right">{t('publicChanges.previous')}</th>
              <th className="px-3 py-2.5 font-semibold text-right">{t('publicChanges.current')}</th>
              <th className="px-3 py-2.5 font-semibold text-right">{t('publicChanges.delta')}</th>
              <th className="px-3 py-2.5 font-semibold">{labels.conditions}</th>
              <th className="px-3 py-2.5 font-semibold">{labels.source}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {page.rows.map((row) => {
              const parent = row.parentVersionId !== null ? byId.get(row.parentVersionId) : undefined;
              let delta: string | null = null;
              if (parent && parent.currency === row.currency) {
                delta = Decimal.from(row.amount).sub(Decimal.from(parent.amount)).toString();
              }
              const model = modelMap.get(row.modelId);
              return (
                <tr key={row.priceVersionId} className="align-top hover:bg-gray-50/70">
                  <td className="px-3 py-2.5 font-mono text-xs text-gray-700 whitespace-nowrap">
                    {row.effectiveFrom.slice(0, 10)}
                    <div className="text-[11px] text-gray-400">v#{row.versionNumber}{row.effectiveTo ? ` · ${t('publicChanges.closed')}` : ''}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    {model ? (
                      <Link href={lp(`/models/${model.slug}`)} className="font-medium text-gray-900 hover:text-orange-700">
                        {model.name}
                      </Link>
                    ) : (
                      <span className="text-gray-700">Model #{row.modelId}</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-xs">{row.rateType}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-xs text-gray-500">
                    {parent ? `${parent.amount} ${parent.currency}` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-gray-900">
                    {row.amount} {row.currency}
                    <div className="text-[11px] font-normal text-gray-500">/ {row.unitQuantity} {row.billingUnit}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-xs">
                    {delta !== null ? (
                      <span className={delta.startsWith('-') ? 'text-green-700' : delta === '0' ? 'text-gray-500' : 'text-red-700'}>
                        {delta}
                      </span>
                    ) : <span className="text-gray-400">—</span>}
                  </td>
                  <td className="px-3 py-2.5">
                    <ConditionChips conditions={row.conditions} emptyLabel={labels.noConditions} />
                  </td>
                  <td className="px-3 py-2.5">
                    <SourceProvenance
                      sourceUrl={row.sourceUrl}
                      verifiedAt={row.verifiedAt}
                      versionNumber={row.versionNumber}
                      changeReason={row.changeReason}
                      sourceLabel={labels.source}
                      verifiedLabel={labels.verified}
                    />
                  </td>
                </tr>
              );
            })}
            {page.rows.length === 0 && (
              <tr><td colSpan={8} className="px-3 py-10 text-center text-sm text-gray-500">{t('publicChanges.empty')}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </main>
  );
}
