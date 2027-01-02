'use client';

import { useActionState, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/components/locale-provider';
import {
  cancelJobAction,
  retryJobAction,
  reviewCandidateAction,
  triggerCollectionAction
} from '@/app/(admin)/admin/collection-actions';
import { COLLECTION_SUPPLIER_SLUGS } from '@/lib/collection/types';

type State = {
  error?: string;
  success?: string;
  jobId?: number;
  jobStatus?: string;
};
const inputClass = 'h-9 rounded-md border border-gray-200 bg-white px-2 text-sm';

function Message({ state }: { state: State }) {
  return (
    <>
      {state.error && <p className="text-sm text-red-600">{state.error}</p>}
      {state.success && <p className="text-sm text-green-700">{state.success}</p>}
    </>
  );
}

export function MonitoringRefresh({ intervalMs = 15000 }: { intervalMs?: number }) {
  const { t } = useI18n();
  const router = useRouter();
  const [auto, setAuto] = useState(false);

  useEffect(() => {
    if (!auto) return;
    const timer = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [auto, intervalMs, router]);

  return (
    <div className="flex items-center gap-3">
      <Button type="button" size="sm" variant="outline" onClick={() => router.refresh()}>
        {t('adminMonitoring.refreshNow')}
      </Button>
      <label className="flex items-center gap-2 text-xs text-gray-700">
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
        {t('adminMonitoring.autoRefresh')}
      </label>
    </div>
  );
}

export function TriggerCollectionForm({ fixtureEnabled }: { fixtureEnabled: boolean }) {
  const { t } = useI18n();
  const [state, formAction, pending] = useActionState<State, FormData>(
    triggerCollectionAction,
    {}
  );
  return (
    <form action={formAction} className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="supplierSlug" className="block text-xs text-gray-600 mb-1">
            {t('adminMonitoring.supplierLabel')}
          </label>
          <select id="supplierSlug" name="supplierSlug" className={inputClass} defaultValue="openai">
            {COLLECTION_SUPPLIER_SLUGS.map((slug) => (
              <option key={slug} value={slug}>
                {slug}
              </option>
            ))}
          </select>
        </div>
        {fixtureEnabled && (
          <label className="flex items-center gap-2 text-xs text-gray-700 pb-2">
            <input type="checkbox" name="useFixture" />
            {t('adminMonitoring.useFixture')}
          </label>
        )}
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? t('adminMonitoring.running') : t('adminMonitoring.runCollection')}
        </Button>
      </div>
      <Message state={state} />
      {state.jobId !== undefined && (
        <p className="text-sm text-green-700">
          {t('adminMonitoring.jobQueuedPrefix')}{' '}
          <Link href={`/admin/monitoring/jobs/${state.jobId}`} className="font-mono underline">
            #{state.jobId}
          </Link>
          {state.jobStatus ? ` (${state.jobStatus})` : ''}
        </p>
      )}
    </form>
  );
}

export function JobActions({
  jobId,
  canRetry,
  canCancel
}: {
  jobId: number;
  canRetry: boolean;
  canCancel: boolean;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [retryState, retryAction, retryPending] = useActionState<State, FormData>(
    retryJobAction,
    {}
  );
  const [cancelState, cancelAction, cancelPending] = useActionState<State, FormData>(
    cancelJobAction,
    {}
  );

  useEffect(() => {
    if (retryState.success || cancelState.success) router.refresh();
  }, [retryState.success, cancelState.success, router]);

  const success =
    retryState.success === 'retried'
      ? t('adminMonitoring.retrySuccess')
      : cancelState.success === 'cancelled'
        ? t('adminMonitoring.cancelSuccess')
        : undefined;
  const error = retryState.error ?? cancelState.error;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-1.5">
        {canRetry && (
          <form action={retryAction}>
            <input type="hidden" name="jobId" value={jobId} />
            <Button type="submit" variant="outline" size="sm" disabled={retryPending}>
              {retryPending ? t('adminMonitoring.retrying') : t('adminMonitoring.retry')}
            </Button>
          </form>
        )}
        {canCancel && (
          <form action={cancelAction}>
            <input type="hidden" name="jobId" value={jobId} />
            <Button type="submit" variant="outline" size="sm" disabled={cancelPending}>
              {cancelPending ? t('adminMonitoring.cancelling') : t('adminMonitoring.cancel')}
            </Button>
          </form>
        )}
      </div>
      {success && <p className="text-xs text-green-700">{success}</p>}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

export function ReviewDecisionForm({
  candidateId,
  models
}: {
  candidateId: number;
  models: { id: number; label: string }[];
}) {
  const [state, formAction, pending] = useActionState<State, FormData>(
    reviewCandidateAction,
    {}
  );
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="candidateId" value={candidateId} />
      {models.length > 0 && (
        <select name="modelId" className={inputClass} defaultValue="">
          <option value="">Keep linked model</option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      )}
      <input
        name="reason"
        placeholder="Review note (optional)"
        className={`${inputClass} min-w-[180px]`}
      />
      <Button type="submit" name="decision" value="approved" size="sm" disabled={pending}>
        Approve
      </Button>
      <Button
        type="submit"
        name="decision"
        value="rejected"
        size="sm"
        variant="outline"
        disabled={pending}
      >
        Reject
      </Button>
      <Message state={state} />
    </form>
  );
}
