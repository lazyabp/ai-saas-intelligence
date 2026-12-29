import Link from 'next/link';

export function Pagination({
  basePath,
  query,
  page,
  totalPages,
  prevLabel,
  nextLabel
}: {
  basePath: string;
  query: Record<string, string | undefined>;
  page: number;
  totalPages: number;
  prevLabel: string;
  nextLabel: string;
}) {
  const hrefFor = (target: number) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v) params.set(k, v);
    }
    params.set('page', String(target));
    return `${basePath}?${params.toString()}`;
  };
  const linkClass = 'rounded-md border border-gray-200 px-3 py-1 text-sm hover:bg-gray-100';
  const disabledClass = 'rounded-md border border-gray-100 px-3 py-1 text-sm text-gray-300';

  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="text-gray-500">
        {page} / {totalPages}
      </span>
      <div className="flex gap-2">
        {page > 1 ? (
          <Link href={hrefFor(page - 1)} className={linkClass}>
            {prevLabel}
          </Link>
        ) : (
          <span className={disabledClass}>{prevLabel}</span>
        )}
        {page < totalPages ? (
          <Link href={hrefFor(page + 1)} className={linkClass}>
            {nextLabel}
          </Link>
        ) : (
          <span className={disabledClass}>{nextLabel}</span>
        )}
      </div>
    </div>
  );
}
