'use client';

import { t } from '@/components/locale-provider';
import { AdminDialog } from './admin-dialog';
import { ModelForm } from './admin-forms';

export type ModelDialogData = {
  id: number;
  supplierId: number;
  modelId: string;
  slug: string;
  modelName: string;
  modality: string | null;
  inputModalities: string[] | string;
  outputModalities: string[] | string;
  modelStatus: string;
  contextWindow: number | null;
  sourceUrl: string | null;
  verificationStatus: string;
  lastVerifiedAt: string | Date | null;
};

export function ModelDialog({
  model,
  suppliers
}: {
  model?: ModelDialogData;
  suppliers: { id: number; name: string }[];
}) {
  const label = model ? t('intelligence.editModel') : t('intelligence.createModel');
  return (
    <AdminDialog
      triggerLabel={label}
      title={label}
      subtitle={model ? `#${model.id}` : undefined}
      icon={model ? 'pencil' : 'plus'}
      variant={model ? 'outline' : 'default'}
    >
      {(onSuccess) => <ModelForm model={model} suppliers={suppliers} onSuccess={onSuccess} />}
    </AdminDialog>
  );
}
