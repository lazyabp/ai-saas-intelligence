'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { savePlan } from '../actions';
import { t } from '@/components/locale-provider';

type ActionState = { error?: string; success?: string };

export type PlanFormValues = {
  id: number;
  name: string;
  nameZh: string | null;
  description: string | null;
  descriptionZh: string | null;
  amountCents: number;
  currency: string;
  interval: string;
  trialDays: number;
  features: string[];
  featuresZh: string[];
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
  const key = plan?.id ?? 'new';

  return (
    <form action={action} className="space-y-4">
      {plan ? <input type="hidden" name="id" value={plan.id} /> : null}

      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <Label htmlFor={`name-${key}`}>{t('adminPlans.planName')} (EN)</Label>
          <Input
            id={`name-${key}`}
            name="name"
            defaultValue={plan?.name}
            placeholder="Pro"
            required
          />
        </div>
        <div>
          <Label htmlFor={`nameZh-${key}`}>
            {t('adminPlans.planName')} ({t('adminSettings.chinese')})
          </Label>
          <Input
            id={`nameZh-${key}`}
            name="nameZh"
            defaultValue={plan?.nameZh ?? ''}
            placeholder={t('adminPlans.zhFallbackHint')}
          />
        </div>
        <div>
          <Label htmlFor={`description-${key}`}>
            {t('adminPlans.planDescription')} (EN)
          </Label>
          <Input
            id={`description-${key}`}
            name="description"
            defaultValue={plan?.description ?? ''}
            placeholder="For growing teams"
          />
        </div>
        <div>
          <Label htmlFor={`descriptionZh-${key}`}>
            {t('adminPlans.planDescription')} ({t('adminSettings.chinese')})
          </Label>
          <Input
            id={`descriptionZh-${key}`}
            name="descriptionZh"
            defaultValue={plan?.descriptionZh ?? ''}
            placeholder={t('adminPlans.zhFallbackHint')}
          />
        </div>
        <div>
          <Label htmlFor={`amount-${key}`}>{t('adminPlans.planAmountCents')}</Label>
          <Input
            id={`amount-${key}`}
            name="amountCents"
            type="number"
            min="0"
            step="1"
            defaultValue={plan?.amountCents ?? 1200}
            required
          />
        </div>
        <div>
          <Label htmlFor={`currency-${key}`}>{t('adminPlans.currency')}</Label>
          <Input
            id={`currency-${key}`}
            name="currency"
            defaultValue={plan?.currency ?? 'usd'}
            maxLength={3}
            required
          />
        </div>
        <div>
          <Label htmlFor={`interval-${key}`}>{t('adminPlans.planInterval')}</Label>
          <select
            id={`interval-${key}`}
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
          <Label htmlFor={`trial-${key}`}>{t('adminPlans.planTrialDays')}</Label>
          <Input
            id={`trial-${key}`}
            name="trialDays"
            type="number"
            min="0"
            max="365"
            defaultValue={plan?.trialDays ?? 7}
          />
        </div>
        <div>
          <Label htmlFor={`sort-${key}`}>{t('adminPlans.planSortOrder')}</Label>
          <Input
            id={`sort-${key}`}
            name="sortOrder"
            type="number"
            defaultValue={plan?.sortOrder ?? 0}
          />
        </div>
      </div>

      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <Label htmlFor={`features-${key}`}>
            {t('adminPlans.planFeatures')} (EN)
          </Label>
          <textarea
            id={`features-${key}`}
            name="features"
            rows={4}
            defaultValue={(plan?.features ?? []).join('\n')}
            className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
            placeholder={'Unlimited usage\nEmail support'}
          />
        </div>
        <div>
          <Label htmlFor={`featuresZh-${key}`}>
            {t('adminPlans.planFeatures')} ({t('adminSettings.chinese')})
          </Label>
          <textarea
            id={`featuresZh-${key}`}
            name="featuresZh"
            rows={4}
            defaultValue={(plan?.featuresZh ?? []).join('\n')}
            className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
            placeholder={t('adminPlans.zhFallbackHint')}
          />
        </div>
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
