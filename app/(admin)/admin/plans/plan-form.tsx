'use client';

import { useActionState, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { savePlan } from '../actions';
import { t, useI18n } from '@/components/locale-provider';
import {
  CopySourceButton,
  LocaleTabPanel,
  LocaleTabs
} from '@/components/i18n/locale-tabs';
import {
  computeTranslationStatus,
  type TranslationStatus
} from '@/lib/i18n-coverage';

type ActionState = { error?: string; success?: string };

export type PlanFormTranslation = {
  name: string;
  description: string;
  features: string[];
};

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
  translations: Record<string, PlanFormTranslation>;
};

const COPY_FIELDS = [
  { source: 'name', field: 'name' },
  { source: 'description', field: 'description' },
  { source: 'features', field: 'features' }
];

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
  const { locales, defaultLocale } = useI18n();
  const [active, setActive] = useState(defaultLocale);
  const transLocales = locales.filter((item) => item.code !== defaultLocale);

  const sourceValues: Record<string, unknown> = {
    name: plan?.name ?? '',
    description: plan?.description ?? '',
    features: plan?.features ?? []
  };
  const statuses: Record<string, TranslationStatus> = {};
  for (const loc of transLocales) {
    const tr = plan?.translations?.[loc.code];
    statuses[loc.code] = computeTranslationStatus(sourceValues, {
      name: tr?.name ?? '',
      description: tr?.description ?? '',
      features: tr?.features ?? []
    });
  }

  return (
    <form action={action} className="space-y-4">
      {plan ? <input type="hidden" name="id" value={plan.id} /> : null}

      <div className="grid sm:grid-cols-2 gap-4">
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

      <LocaleTabs
        locales={locales}
        value={active}
        onChange={setActive}
        statuses={statuses}
        sourceLocale={defaultLocale}
      >
        <LocaleTabPanel code={defaultLocale}>
          <div className="space-y-4">
            <div>
              <Label htmlFor={`name-${key}`}>{t('adminPlans.planName')}</Label>
              <Input
                id={`name-${key}`}
                name="name"
                defaultValue={plan?.name}
                placeholder="Pro"
              />
            </div>
            <div>
              <Label htmlFor={`description-${key}`}>
                {t('adminPlans.planDescription')}
              </Label>
              <Input
                id={`description-${key}`}
                name="description"
                defaultValue={plan?.description ?? ''}
                placeholder="For growing teams"
              />
            </div>
            <div>
              <Label htmlFor={`features-${key}`}>
                {t('adminPlans.planFeatures')}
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
          </div>
        </LocaleTabPanel>
        {transLocales.map((loc) => {
          const tr = plan?.translations?.[loc.code];
          const dir = loc.direction === 'rtl' ? 'rtl' : 'ltr';
          return (
            <LocaleTabPanel key={loc.code} code={loc.code}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-gray-500">
                  {t('adminI18n.fallbackHint')}
                </p>
                <CopySourceButton targetLocale={loc.code} fields={COPY_FIELDS} />
              </div>
              <div className="space-y-4">
                <div>
                  <Label htmlFor={`name-${loc.code}-${key}`}>
                    {t('adminPlans.planName')} · {loc.nativeLabel}
                  </Label>
                  <Input
                    id={`name-${loc.code}-${key}`}
                    name={`tr.${loc.code}.name`}
                    defaultValue={tr?.name ?? ''}
                    placeholder={t('adminI18n.fallbackHint')}
                    lang={loc.code}
                    dir={dir}
                  />
                </div>
                <div>
                  <Label htmlFor={`description-${loc.code}-${key}`}>
                    {t('adminPlans.planDescription')} · {loc.nativeLabel}
                  </Label>
                  <Input
                    id={`description-${loc.code}-${key}`}
                    name={`tr.${loc.code}.description`}
                    defaultValue={tr?.description ?? ''}
                    placeholder={t('adminI18n.fallbackHint')}
                    lang={loc.code}
                    dir={dir}
                  />
                </div>
                <div>
                  <Label htmlFor={`features-${loc.code}-${key}`}>
                    {t('adminPlans.planFeatures')} · {loc.nativeLabel}
                  </Label>
                  <textarea
                    id={`features-${loc.code}-${key}`}
                    name={`tr.${loc.code}.features`}
                    rows={4}
                    defaultValue={(tr?.features ?? []).join('\n')}
                    placeholder={t('adminI18n.fallbackHint')}
                    lang={loc.code}
                    dir={dir}
                    className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
                  />
                </div>
              </div>
            </LocaleTabPanel>
          );
        })}
      </LocaleTabs>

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
