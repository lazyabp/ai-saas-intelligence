'use client';

import { t } from '@/components/locale-provider';
import { AdminDialog } from '@/components/intelligence/admin-dialog';
import { PriceForm } from './admin-forms';

export function PriceDialog({
  models,
  sources
}: {
  models: { id: number; label: string }[];
  sources: { id: number; label: string }[];
}) {
  const label = t('pricingIntel.create');
  return (
    <AdminDialog triggerLabel={label} title={label}>
      {(onSuccess) => <PriceForm models={models} sources={sources} onSuccess={onSuccess} />}
    </AdminDialog>
  );
}
