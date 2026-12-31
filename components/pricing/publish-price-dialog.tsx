'use client';

import { t } from '@/components/locale-provider';
import type { PriceRate } from '@/lib/pricing/domain';
import { AdminDialog } from '@/components/intelligence/admin-dialog';
import { PublishPriceForm } from './admin-forms';

export function PublishPriceDialog({
  price,
  sources,
  variant = 'outline'
}: {
  price: PriceRate;
  sources: { id: number; label: string }[];
  variant?: 'default' | 'outline';
}) {
  const label = t('pricingIntel.publishChange');
  return (
    <AdminDialog
      triggerLabel={label}
      title={label}
      subtitle={`#${price.versionNumber} (${price.priceVersionId})`}
      icon="publish"
      variant={variant}
    >
      {(onSuccess) => <PublishPriceForm price={price} sources={sources} onSuccess={onSuccess} />}
    </AdminDialog>
  );
}
