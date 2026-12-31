'use client';

import { t } from '@/components/locale-provider';
import { AdminDialog } from './admin-dialog';
import { SupplierForm } from './admin-forms';

export type SupplierDialogData = {
  id: number;
  name: string;
  slug: string;
  website: string;
  pricingUrl: string;
  logoUrl?: string | null;
  documentationUrl: string | null;
  providerCategory: string | null;
  supportedModalities: string[] | string;
  verificationStatus: string;
  lastVerifiedAt: string | Date | null;
};

export function SupplierDialog({ supplier }: { supplier?: SupplierDialogData }) {
  const label = supplier ? t('intelligence.editProvider') : t('intelligence.createProvider');
  return (
    <AdminDialog
      triggerLabel={label}
      title={label}
      subtitle={supplier ? `#${supplier.id}` : undefined}
      icon={supplier ? 'pencil' : 'plus'}
      variant={supplier ? 'outline' : 'default'}
    >
      {(onSuccess) => <SupplierForm supplier={supplier} onSuccess={onSuccess} />}
    </AdminDialog>
  );
}
