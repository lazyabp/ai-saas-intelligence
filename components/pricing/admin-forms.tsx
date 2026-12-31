'use client';

import { useActionState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { t } from '@/components/locale-provider';
import { RATE_TYPES, type PriceRate } from '@/lib/pricing/domain';
import {
  createPriceAction,
  publishPriceChangeAction
} from '@/app/(admin)/admin/pricing-actions';

type State = { error?: string; success?: string; id?: number };
const inputClass = 'flex h-9 w-full rounded-md border border-gray-200 bg-white px-3 text-sm';
const selectClass = 'h-9 w-full rounded-md border border-gray-200 bg-white px-2 text-sm';

function Message({ state }: { state: State }) {
  return (
    <>
      {state.error && <p className="text-sm text-red-600">{state.error}</p>}
      {state.success && <p className="text-sm text-green-600">{state.success}</p>}
    </>
  );
}

export function PriceForm({
  models,
  sources,
  onSuccess
}: {
  models: { id: number; label: string }[];
  sources: { id: number; label: string }[];
  onSuccess?: () => void;
}) {
  const [state, action, pending] = useActionState<State, FormData>(createPriceAction, {});
  useEffect(() => {
    if (state.success) onSuccess?.();
  }, [state.success, onSuccess]);

  return (
    <form action={action} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="price-model">{t('pricingIntel.model')}</Label>
          <select id="price-model" name="modelId" className={selectClass} required>
            <option value="">—</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="price-source">{t('pricingIntel.source')}</Label>
          <select id="price-source" name="sourceId" className={selectClass} required>
            <option value="">—</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="price-rateType">{t('pricingIntel.rateType')}</Label>
          <select id="price-rateType" name="rateType" className={selectClass} defaultValue="input_tokens">
            {RATE_TYPES.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="price-amount">{t('pricingIntel.amount')}</Label>
          <Input id="price-amount" name="amount" className={inputClass} placeholder="0.1500000000" required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="price-unitQuantity">{t('pricingIntel.unitQuantity')}</Label>
          <Input id="price-unitQuantity" name="unitQuantity" className={inputClass} defaultValue="1000000" required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="price-currency">{t('pricingIntel.currency')}</Label>
          <Input id="price-currency" name="currency" className={inputClass} defaultValue="USD" required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="price-verificationStatus">{t('intelligence.status')}</Label>
          <select id="price-verificationStatus" name="verificationStatus" className={selectClass} defaultValue="unverified">
            <option value="unverified">unverified</option>
            <option value="verified">verified</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="price-publicationStatus">{t('pricingIntel.publication')}</Label>
          <select id="price-publicationStatus" name="publicationStatus" className={selectClass} defaultValue="draft">
            <option value="draft">draft</option>
            <option value="published">published</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="price-verifiedAt">{t('pricingIntel.verifiedAt')}</Label>
          <Input id="price-verifiedAt" name="verifiedAt" className={inputClass} placeholder="2026-01-01T00:00:00.000Z" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="price-effectiveFrom">{t('pricingIntel.effectiveFrom')}</Label>
          <Input id="price-effectiveFrom" name="effectiveFrom" className={inputClass} placeholder="2026-01-01T00:00:00.000Z" />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="price-conditions">{t('pricingIntel.conditionsJson')}</Label>
        <textarea
          id="price-conditions"
          name="conditionsJson"
          rows={3}
          defaultValue="[]"
          className="w-full rounded-md border border-gray-200 bg-white p-2 text-sm font-mono"
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="price-confidence">{t('pricingIntel.confidence')}</Label>
          <Input id="price-confidence" name="confidence" className={inputClass} placeholder="0.9000" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="price-reason">{t('pricingIntel.changeReason')}</Label>
          <Input id="price-reason" name="changeReason" className={inputClass} />
        </div>
      </div>
      <Message state={state} />
      <Button type="submit" disabled={pending}>{t('intelligence.save')}</Button>
    </form>
  );
}

export function PublishPriceForm({
  price,
  sources,
  onSuccess
}: {
  price: PriceRate;
  sources: { id: number; label: string }[];
  onSuccess?: () => void;
}) {
  const [state, action, pending] = useActionState<State, FormData>(publishPriceChangeAction, {});
  useEffect(() => {
    if (state.success) onSuccess?.();
  }, [state.success, onSuccess]);
  const defaultConditions = JSON.stringify(price.conditions);

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="currentPriceId" value={price.priceVersionId} />
      <input type="hidden" name="rateType" value={price.rateType} />
      <input type="hidden" name="conditionsJson" value={defaultConditions} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="publish-source">{t('pricingIntel.source')}</Label>
          <select id="publish-source" name="sourceId" className={selectClass} defaultValue={String(price.sourceId)}>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="publish-amount">{t('pricingIntel.newAmount')}</Label>
          <Input id="publish-amount" name="amount" className={inputClass} defaultValue={price.amount} required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="publish-unitQuantity">{t('pricingIntel.unitQuantity')}</Label>
          <Input id="publish-unitQuantity" name="unitQuantity" className={inputClass} defaultValue={price.unitQuantity} required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="publish-currency">{t('pricingIntel.currency')}</Label>
          <Input id="publish-currency" name="currency" className={inputClass} defaultValue={price.currency} required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="publish-effectiveFrom">{t('pricingIntel.effectiveFrom')} (ISO 8601)</Label>
          <Input id="publish-effectiveFrom" name="effectiveFrom" className={inputClass} placeholder="2026-12-29T00:00:00.000Z" required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="publish-verifiedAt">{t('pricingIntel.verifiedAt')}</Label>
          <Input id="publish-verifiedAt" name="verifiedAt" className={inputClass} placeholder="2026-12-29T00:00:00.000Z" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="publish-confidence">{t('pricingIntel.confidence')}</Label>
          <Input id="publish-confidence" name="confidence" className={inputClass} defaultValue={price.confidence ?? ''} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="publish-reason">{t('pricingIntel.changeReason')}</Label>
          <Input id="publish-reason" name="changeReason" className={inputClass} required />
        </div>
      </div>
      <Message state={state} />
      <Button type="submit" disabled={pending}>{t('pricingIntel.publishChange')}</Button>
    </form>
  );
}
