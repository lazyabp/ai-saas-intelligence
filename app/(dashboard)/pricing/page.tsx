import { checkoutAction } from '@/lib/payments/actions';
import { Check } from 'lucide-react';
import { getActivePlans } from '@/lib/db/queries';
import { SubmitButton } from './submit-button';
import { getServerT } from '@/lib/i18n-server';

// Plans live in the database now; the admin panel revalidates this route.
export const revalidate = 3600;

export default async function PricingPage() {
  const t = await getServerT();
  const plans = await getActivePlans();

  if (plans.length === 0) {
    return (
      <main className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-24 text-center">
        <h1 className="text-2xl font-medium text-gray-900 mb-2">
          {t('pricing.noPlans')}
        </h1>
        <p className="text-gray-600">
          {t('pricing.noPlansAdmin')}
        </p>
      </main>
    );
  }

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
      <div className="grid md:grid-cols-2 gap-8 max-w-xl mx-auto">
        {plans.map((plan) => {
          const features = Array.isArray(plan.features)
            ? (plan.features as string[])
            : [];

          return (
            <div key={plan.id} className="pt-6">
              <h2 className="text-2xl font-medium text-gray-900 mb-2">
                {plan.name}
              </h2>
              <p className="text-sm text-gray-600 mb-4">
                {t('pricing.withTrial').replace('{days}', String(plan.trialDays))}
              </p>
              <p className="text-4xl font-medium text-gray-900 mb-6">
                {(plan.amountCents / 100).toLocaleString(undefined, {
                  style: 'currency',
                  currency: plan.currency.toUpperCase()
                })}{' '}
                <span className="text-xl font-normal text-gray-600">
                  {t('pricing.perUser').replace('{interval}', plan.interval)}
                </span>
              </p>
              {plan.description && (
                <p className="text-sm text-gray-600 mb-4">{plan.description}</p>
              )}
              <ul className="space-y-4 mb-8">
                {features.map((feature) => (
                  <li key={feature} className="flex items-start">
                    <Check className="h-5 w-5 text-orange-500 mr-2 mt-0.5 flex-shrink-0" />
                    <span className="text-gray-700">{feature}</span>
                  </li>
                ))}
              </ul>
              {plan.stripePriceId ? (
                <form action={checkoutAction}>
                  <input
                    type="hidden"
                    name="priceId"
                    value={plan.stripePriceId}
                  />
                  <SubmitButton />
                </form>
              ) : (
                <p className="text-sm text-gray-500">
                  {t('pricing.noStripePrice')}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </main>
  );
}
