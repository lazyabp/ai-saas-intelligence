export function StatStrip({
  items
}: {
  items: { label: string; value: string; hint?: string }[];
}) {
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 border border-gray-200 bg-white divide-x divide-y lg:divide-y-0 divide-gray-200">
      {items.map((item) => (
        <div key={item.label} className="px-4 py-3">
          <p className="text-[11px] uppercase tracking-wider text-gray-500">{item.label}</p>
          <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-gray-900">
            {item.value}
          </p>
          {item.hint && <p className="mt-0.5 text-[11px] text-gray-500">{item.hint}</p>}
        </div>
      ))}
    </div>
  );
}
