'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { savePlan } from '../actions';
import { t } from '@/lib/i18n';

type ActionState = { error?: string; success?: string };

export type PlanFormValues = {
  id: number;
  name: string;
  description: string | null;
  amountCents: number;
  currency: string;
  interval: string;
  trialDays: number;
  features: string[];
  sortOrder: number;
};

export function PlanForm({
  plan,
  onDone
}: {
  plan?: PlanFormValues;
  onDone?: () => void;
}) {
  const [state, action, isPending] = useActionState<ActionState, FormData>(
    savePlan,
    {}
  );

  return (
    <form action={action} className="space-y-4">
      {plan ? <input type="hidden" name="id" value={plan.id} /> : null}

      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <Label htmlFor={`name-${plan?.id ?? 'new'}`}>{t('adminPlans.planName')}</Label>
          <Input
            id={`name-${plan?.id ?? 'new'}`}
            name="name"
            defaultValue={plan?.name}
            placeholder="Pro"
            required
          />
        </div>
        <div>
          <Label htmlFor={`description-${plan?.id ?? 'new'}`}>{t('adminPlans.planDescription')}</Label>
          <Input
            id={`description-${plan?.id ?? 'new'}`}
            name="description"
            defaultValue={plan?.description ?? ''}
            placeholder="For growing teams"
          />
        </div>
        <div>
          <Label htmlFor={`amount-${plan?.id ?? 'new'}`}>{t('adminPlans.planAmountCents')}</Label>
          <Input
            id={`amount-${plan?.id ?? 'new'}`}
            name="amountCents"
            type="number"
            min="0"
            step="1"
            defaultValue={plan?.amountCents ?? 1200}
            required
          />
        </div>
        <div>
          <Label htmlFor={`currency-${plan?.id ?? 'new'}`}>{t('adminPlans.currency')}</Label>
          <Input
            id={`currency-${plan?.id ?? 'new'}`}
            name="currency"
            defaultValue={plan?.currency ?? 'usd'}
            maxLength={3}
            required
          />
        </div>
        <div>
          <Label htmlFor={`interval-${plan?.id ?? 'new'}`}>{t('adminPlans.planInterval')}</Label>
          <select
            id={`interval-${plan?.id ?? 'new'}`}
            name="interval"
            defaultValue={plan?.interval ?? 'month'}
            className="flex h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm"
          >
            {['day', 'week', 'month', 'year'].map((value) => (
              <option key={value} value={value}>
                {t(`adminPlans.${value}`)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor={`trial-${plan?.id ?? 'new'}`}>{t('adminPlans.planTrialDays')}</Label>
          <Input
            id={`trial-${plan?.id ?? 'new'}`}
            name="trialDays"
            type="number"
            min="0"
            max="365"
            defaultValue={plan?.trialDays ?? 7}
          />
        </div>
        <div>
          <Label htmlFor={`sort-${plan?.id ?? 'new'}`}>{t('adminPlans.planSortOrder')}</Label>
          <Input
            id={`sort-${plan?.id ?? 'new'}`}
            name="sortOrder"
            type="number"
            defaultValue={plan?.sortOrder ?? 0}
          />
        </div>
      </div>

      <div>
        <Label htmlFor={`features-${plan?.id ?? 'new'}`}>
          {t('adminPlans.planFeatures')}
        </Label>
        <textarea
          id={`features-${plan?.id ?? 'new'}`}
          name="features"
          rows={4}
          defaultValue={(plan?.features ?? []).join('\n')}
          className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
          placeholder={'Unlimited usage\nEmail support'}
        />
      </div>

      {plan && (
        <p className="text-xs text-gray-500 leading-relaxed bg-gray-50 rounded p-3 border border-gray-100">
          <b className="text-gray-700">{t('adminPlans.stripeSyncTitle')}</b> — {t('adminPlans.stripeSyncDesc')}
        </p>
      )}

      {state?.error && <p className="text-sm text-red-500">{state.error}</p>}
      {state?.success && (
        <p className="text-sm text-green-600">{state.success}</p>
      )}

      <div className="flex gap-2">
        <Button type="submit" disabled={isPending}>
          {isPending ? t('shared.savingNow') : plan ? t('adminPlans.save') : t('adminPlans.createPlan')}
        </Button>
        {onDone && (
          <Button type="button" variant="outline" onClick={onDone}>
            {t('shared.cancel')}
          </Button>
        )}
      </div>
    </form>
  );
}
