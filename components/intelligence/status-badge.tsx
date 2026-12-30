export function StatusBadge({ status, label }: { status: string; label: string }) {
  const styles: Record<string, string> = {
    draft: 'bg-gray-100 text-gray-700',
    pending_verification: 'bg-yellow-50 text-yellow-800',
    verified: 'bg-green-50 text-green-700',
    published: 'bg-green-50 text-green-700',
    unverified: 'bg-gray-100 text-gray-700',
    deprecated: 'bg-red-50 text-red-700'
  };
  return (
    <span
      className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${styles[status] ?? 'bg-gray-100 text-gray-700'}`}
    >
      {label}
    </span>
  );
}
