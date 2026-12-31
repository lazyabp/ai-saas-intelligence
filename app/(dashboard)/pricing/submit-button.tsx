'use client';

import { ArrowRight, Loader2 } from 'lucide-react';
import { useFormStatus } from 'react-dom';
import { useI18n } from '@/components/locale-provider';

export function SubmitButton() {
  const { pending } = useFormStatus();
  const { t } = useI18n();

  return (
    <button type="submit" disabled={pending} className="btn-primary">
      {pending ? (
        <>
          <Loader2 size={15} className="animate-spin" />
          {t('shared.loading')}
        </>
      ) : (
        <>
          {t('pricing.getStarted')}
          <ArrowRight size={14} />
        </>
      )}
    </button>
  );
}
