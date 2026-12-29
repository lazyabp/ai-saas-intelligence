import { Input } from '@/components/ui/input';

export type FilterOption = { value: string; label: string };

export function FilterBar({
  action,
  qValue = '',
  searchPlaceholder,
  statusLabel,
  statuses,
  statusValue,
  sortLabel,
  sorts,
  sortValue,
  orderLabel,
  orders,
  orderValue,
  perPageLabel,
  pageSize,
  applyLabel,
  extra
}: {
  action?: string;
  qValue?: string;
  searchPlaceholder: string;
  statusLabel: string;
  statuses: FilterOption[];
  statusValue?: string;
  sortLabel: string;
  sorts: FilterOption[];
  sortValue: string;
  orderLabel: string;
  orders: FilterOption[];
  orderValue: string;
  perPageLabel: string;
  pageSize: number;
  applyLabel: string;
  extra?: React.ReactNode;
}) {
  const selectClass = 'h-9 rounded-md border border-gray-200 bg-white px-2 text-sm';
  return (
    <form
      method="get"
      action={action}
      className="flex flex-wrap items-end gap-2 rounded-md border border-gray-200 bg-white p-3"
    >
      <div className="min-w-[180px] flex-1">
        <Input name="q" defaultValue={qValue} placeholder={searchPlaceholder} className="h-9" />
      </div>
      {extra}
      {statuses.length > 0 && (
        <select name="verificationStatus" defaultValue={statusValue ?? ''} className={selectClass} aria-label={statusLabel}>
          <option value="">{statusLabel}</option>
          {statuses.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      )}
      {sorts.length > 0 && (
        <select name="sort" defaultValue={sortValue} className={selectClass} aria-label={sortLabel}>
          {sorts.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      )}
      <select name="order" defaultValue={orderValue} className={selectClass} aria-label={orderLabel}>
        {orders.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      <select name="pageSize" defaultValue={String(pageSize)} className={selectClass} aria-label={perPageLabel}>
        {[10, 20, 50].map((n) => (
          <option key={n} value={n}>{n}</option>
        ))}
      </select>
      <button type="submit" className="h-9 rounded-md bg-gray-900 px-3 text-sm text-white hover:bg-gray-700">
        {applyLabel}
      </button>
    </form>
  );
}
