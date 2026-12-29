'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import {
  reviewCandidateAction,
  triggerCollectionAction
} from '@/app/(admin)/admin/collection-actions';
import { COLLECTION_SUPPLIER_SLUGS } from '@/lib/collection/types';

type State = { error?: string; success?: string };
const inputClass = 'h-9 rounded-md border border-gray-200 bg-white px-2 text-sm';

function Message({ state }: { state: State }) {
  return (
    <>
      {state.error && <p className="text-sm text-red-600">{state.error}</p>}
      {state.success && <p className="text-sm text-green-700">{state.success}</p>}
    </>
  );
}

export function TriggerCollectionForm({ fixtureEnabled }: { fixtureEnabled: boolean }) {
  const [state, formAction, pending] = useActionState<State, FormData>(
    triggerCollectionAction,
    {}
  );
  return (
    <form action={formAction} className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="supplierSlug" className="block text-xs text-gray-600 mb-1">
            Supplier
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
            Use configured local fixture
          </label>
        )}
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? 'Running...' : 'Run collection'}
        </Button>
      </div>
      <Message state={state} />
    </form>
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
