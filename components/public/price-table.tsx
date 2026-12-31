import Link from 'next/link';
import type { PriceRate } from '@/lib/pricing/domain';

export function priceTableLabels(t: (key: string) => string) {
  return {
    model: t('publicTable.model'),
    rateType: t('publicTable.rateType'),
    rate: t('publicTable.rate'),
    conditions: t('publicTable.conditions'),
    noConditions: t('publicTable.noConditions'),
    source: t('publicTable.source'),
    verified: t('pricingIntel.verifiedAt'),
    empty: t('pricingIntel.noModels')
  };
}

export type PriceTableRow = PriceRate & {
  modelSlug?: string;
  modelName?: string;
  supplierName?: string;
};

function formatConditionValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(String).join(', ');
  if (typeof value === 'boolean') return String(value);
  return String(value);
}

export function ConditionChips({
  conditions,
  emptyLabel
}: {
  conditions: PriceRate['conditions'];
  emptyLabel: string;
}) {
  if (conditions.length === 0) {
    return <span className="text-[11px] text-gray-400">{emptyLabel}</span>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {conditions.map((c, idx) => (
        <span
          key={`${c.group}-${c.key}-${idx}`}
          className="inline-flex items-center gap-1 rounded border border-gray-200 bg-gray-50 px-1.5 py-0.5 font-mono text-[11px] text-gray-700"
          title={`${c.comparison} · ${c.valueType} · group=${c.group}`}
        >
          <span className="text-gray-500">{c.key}</span>
          <span>{c.comparison === 'eq' ? '=' : c.comparison}</span>
          <span className="font-medium">{formatConditionValue(c.value)}</span>
        </span>
      ))}
    </div>
  );
}

export function SourceProvenance({
  sourceUrl,
  verifiedAt,
  versionNumber,
  confidence,
  changeReason,
  sourceLabel,
  verifiedLabel
}: {
  sourceUrl: string;
  verifiedAt: string;
  versionNumber: number;
  confidence?: string | null;
  changeReason?: string | null;
  sourceLabel: string;
  verifiedLabel: string;
}) {
  return (
    <div className="space-y-0.5 text-[11px] text-gray-600">
      <a
        href={sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="block max-w-[220px] truncate text-orange-700 hover:underline"
        title={sourceUrl}
      >
        {sourceLabel} · v#{versionNumber}
      </a>
      <p className="font-mono text-gray-500">
        {verifiedLabel}: {verifiedAt.slice(0, 10)}
      </p>
      {confidence && (
        <p className="font-mono text-gray-500">conf: {confidence}</p>
      )}
      {changeReason && (
        <p className="max-w-[220px] truncate text-gray-500" title={changeReason}>
          {changeReason}
        </p>
      )}
    </div>
  );
}

// Dense, horizontally scrollable price grid. No static price literals; all rows
// come from published verified ai_price_versions rows.
export function PriceTable({
  rows,
  labels,
  showModel = false,
  modelBasePath = '/models',
  emptyLabel
}: {
  rows: PriceTableRow[];
  labels: {
    model: string;
    rateType: string;
    rate: string;
    conditions: string;
    noConditions: string;
    source: string;
    verified: string;
    empty: string;
  };
  showModel?: boolean;
  modelBasePath?: string;
  emptyLabel?: string;
}) {
  if (rows.length === 0) {
    return (
      <div className="border border-gray-200 bg-white px-4 py-10 text-center text-sm text-gray-500">
        {emptyLabel ?? labels.empty}
      </div>
    );
  }

  return (
    <div className="border border-gray-200 bg-white overflow-x-auto">
      <table className="w-full min-w-[860px] border-collapse text-left text-[13px]">
        <thead>
          <tr className="border-b border-gray-200 bg-gray-50 text-[11px] uppercase tracking-wider text-gray-600">
            {showModel && <th className="px-3 py-2.5 font-semibold">{labels.model}</th>}
            <th className="px-3 py-2.5 font-semibold">{labels.rateType}</th>
            <th className="px-3 py-2.5 font-semibold text-right">{labels.rate}</th>
            <th className="px-3 py-2.5 font-semibold">{labels.conditions}</th>
            <th className="px-3 py-2.5 font-semibold">{labels.source}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map((row) => (
            <tr key={row.priceVersionId} className="align-top hover:bg-gray-50/70">
              {showModel && (
                <td className="px-3 py-2.5">
                  {row.modelSlug ? (
                    <Link
                      href={`${modelBasePath}/${row.modelSlug}`}
                      className="font-medium text-gray-900 hover:text-orange-700"
                    >
                      {row.modelName ?? row.modelSlug}
                    </Link>
                  ) : (
                    <span className="text-gray-700">{labels.model} #{row.modelId}</span>
                  )}
                  {row.supplierName && (
                    <div className="text-[11px] text-gray-500">{row.supplierName}</div>
                  )}
                  <div className="font-mono text-[11px] text-gray-400">#{row.modelId}</div>
                </td>
              )}
              <td className="px-3 py-2.5 font-mono text-xs text-gray-800 whitespace-nowrap">
                {row.rateType}
              </td>
              <td className="px-3 py-2.5 text-right whitespace-nowrap">
                <span className="font-mono tabular-nums font-semibold text-gray-900">
                  {row.amount}
                </span>
                <span className="ml-1 font-mono text-[11px] text-gray-500">
                  {row.currency}
                </span>
                <div className="font-mono text-[11px] text-gray-500">
                  / {row.unitQuantity} {row.billingUnit}
                </div>
              </td>
              <td className="px-3 py-2.5">
                <ConditionChips conditions={row.conditions} emptyLabel={labels.noConditions} />
              </td>
              <td className="px-3 py-2.5">
                <SourceProvenance
                  sourceUrl={row.sourceUrl}
                  verifiedAt={row.verifiedAt}
                  versionNumber={row.versionNumber}
                  confidence={row.confidence}
                  changeReason={row.changeReason}
                  sourceLabel={labels.source}
                  verifiedLabel={labels.verified}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
