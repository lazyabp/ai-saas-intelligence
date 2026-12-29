import Link from 'next/link';

export function PageHeader({
  eyebrow,
  title,
  description,
  meta,
  breadcrumb
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  meta?: string;
  breadcrumb?: { href: string; label: string };
}) {
  return (
    <header className="border-b border-gray-200 pb-5">
      {breadcrumb && (
        <Link
          href={breadcrumb.href}
          className="inline-block text-xs text-gray-500 hover:text-gray-900 mb-3"
        >
          ← {breadcrumb.label}
        </Link>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          {eyebrow && (
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-orange-600 mb-1.5">
              {eyebrow}
            </p>
          )}
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-gray-900">
            {title}
          </h1>
          {description && (
            <p className="mt-2 text-sm text-gray-600 max-w-3xl leading-relaxed">
              {description}
            </p>
          )}
        </div>
        {meta && (
          <p className="text-xs font-mono text-gray-500 sm:text-right shrink-0">{meta}</p>
        )}
      </div>
    </header>
  );
}
