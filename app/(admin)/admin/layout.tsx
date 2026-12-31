import { requireAdmin } from '@/lib/auth/middleware';
import { LocaleSwitcher } from '@/components/locale-switcher';
import { AdminNav } from './nav';

export const dynamic = 'force-dynamic';

export default async function AdminLayout({
  children
}: {
  children: React.ReactNode;
}) {
  const admin = await requireAdmin();

  return (
    <div className="flex flex-col lg:flex-row min-h-[calc(100dvh-68px)]">
      <AdminNav email={admin.email} />
      <main className="flex-1 p-4 lg:p-8 max-w-6xl">
        <div className="flex justify-end mb-4">
          <LocaleSwitcher />
        </div>
        {children}
      </main>
    </div>
  );
}
