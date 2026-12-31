'use client';

import { t } from '@/components/locale-provider';
import { AdminDialog } from './admin-dialog';
import { SourceForm } from './admin-forms';

export type SourceDialogData = {
  id: number;
  supplierId: number;
  url: string;
  title: string | null;
  sourceType: string;
  isActive: boolean;
  fetchIntervalSeconds: number;
};

export function SourceDialog({
  source,
  suppliers
}: {
  source?: SourceDialogData;
  suppliers: { id: number; name: string }[];
}) {
  const label = source ? t('intelligence.editSource') : t('intelligence.createSource');
  return (
    <AdminDialog
      triggerLabel={label}
      title={label}
      subtitle={source ? `#${source.id}` : undefined}
      icon={source ? 'pencil' : 'plus'}
      variant={source ? 'outline' : 'default'}
    >
      {(onSuccess) => <SourceForm source={source} suppliers={suppliers} onSuccess={onSuccess} />}
    </AdminDialog>
  );
}
