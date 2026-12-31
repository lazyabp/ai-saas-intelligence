import {
  Card,
  CardContent,
  CardHeader,
  CardTitle
} from '@/components/ui/card';
import { listPlansForAdmin } from '@/lib/db/queries';
import {
  getPlanTranslationFor,
  getPlanTranslationsByLocale
} from '@/lib/i18n-plan';
import { getEnabledLocales } from '@/lib/i18n-registry';
import { PlanRowActions } from '../row-actions';
import { PlanForm, type PlanFormValues } from './plan-form';
import { getServerT } from '@/lib/i18n-server';

export default async function AdminPlansPage() {
  const t = await getServerT();
  const locales = await getEnabledLocales();
  const defaultLocale = locales.find((item) => item.isDefault)?.code ?? 'en';
  const transLocales = locales.filter((item) => item.code !== defaultLocale);
  const [plans, planTranslations] = await Promise.all([
    listPlansForAdmin(),
    getPlanTranslationsByLocale(transLocales.map((item) => item.code))
  ]);

  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-medium mb-1">{t('adminPlans.title')}</h1>
        <p className="text-sm text-gray-600">
          {t('adminPlans.subtitle')}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('adminPlans.newPlan')}</CardTitle>
        </CardHeader>
        <CardContent>
          <PlanForm />
        </CardContent>
      </Card>

      {plans.length === 0 ? (
        <p className="text-sm text-gray-500">{t('adminPlans.noPlans')}</p>
      ) : (
        <div className="space-y-4">
          {plans.map((plan) => {
            const features = Array.isArray(plan.features)
              ? (plan.features as string[])
              : [];
            const translations: PlanFormValues['translations'] = {};
            for (const loc of transLocales) {
              translations[loc.code] = getPlanTranslationFor(
                planTranslations,
                plan.id,
                loc.code
              );
            }
            const shownFeatures =
              translations[transLocales[0]?.code]?.features.length
                ? translations[transLocales[0].code].features
                : features;

            return (
              <Card key={plan.id} className={plan.active ? '' : 'opacity-60'}>
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <CardTitle className="text-base">
                        {plan.name}{' '}
                        <span className="text-sm font-normal text-gray-500">
                          #{plan.sortOrder}
                        </span>
                      </CardTitle>
                      {transLocales.length > 0 && (
                        <ul className="mt-1 space-y-0.5 text-xs text-gray-500">
                          {transLocales.map((loc) => {
                            const translated = translations[loc.code];
                            return (
                              <li key={loc.code}>
                                {loc.nativeLabel}:{' '}
                                {translated?.name ? (
                                  translated.name
                                ) : (
                                  <span className="text-gray-400">
                                    {t('adminI18n.statusMissing')}
                                  </span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                      <p className="text-sm text-gray-600 mt-1">
                        ${(plan.amountCents / 100).toFixed(2)} / {plan.interval} ·{' '}
                        {plan.currency.toUpperCase()} · {plan.trialDays}d trial
                      </p>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <PlanRowActions planId={plan.id} active={plan.active} />
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  {plan.description && (
                    <p className="text-sm text-gray-700 mb-2">{plan.description}</p>
                  )}
                  {shownFeatures.length > 0 && (
                    <ul className="text-sm text-gray-600 list-disc pl-5 mb-3">
                      {shownFeatures.map((feature) => (
                        <li key={feature}>{feature}</li>
                      ))}
                    </ul>
                  )}
                  <p className="text-xs text-gray-500 font-mono mb-3 break-all">
                    product: {plan.stripeProductId ?? '—'} · price:{' '}
                    {plan.stripePriceId ?? '—'}
                  </p>

                  <details className="text-sm">
                    <summary className="cursor-pointer text-gray-700">
                      {t('adminPlans.editToggle')}
                    </summary>
                    <div className="mt-4">
                      <PlanForm
                        plan={{
                          id: plan.id,
                          name: plan.name,
                          description: plan.description,
                          amountCents: plan.amountCents,
                          currency: plan.currency,
                          interval: plan.interval,
                          trialDays: plan.trialDays,
                          features,
                          sortOrder: plan.sortOrder,
                          translations
                        }}
                      />
                    </div>
                  </details>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}
