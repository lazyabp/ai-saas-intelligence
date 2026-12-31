import type { Metadata } from 'next';
import { checkoutAction } from '@/lib/payments/actions';
import { Check, CreditCard, ShieldCheck } from 'lucide-react';
import { getActivePlans } from '@/lib/db/queries';
import { SubmitButton } from './submit-button';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { CountPill, PageTitle } from '@/components/ui-workbench/primitives';

// Plans live in the database now; the admin panel revalidates this route.
export const revalidate = 3600;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  return { title: t('pricing.title'), description: t('pricing.subtitle') };
}

export default async function PricingPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const plans = await getActivePlans();
  const formatMoney = (cents: number, currency: string) =>
    new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
      style: 'currency',
      currency: currency.toUpperCase(),
      maximumFractionDigits: 2
    }).format(cents / 100);
  const intervalLabels: Record<string, string> = locale === 'zh'
    ? { month: '月', year: '年', week: '周', day: '天' }
    : { month: 'month', year: 'year', week: 'week', day: 'day' };

  return (
    <>
      <PageTitle
        eyebrow={t('workbench.pricing')}
        title={t('pricing.title')}
        description={t('pricing.subtitle')}
        action={<CountPill icon={CreditCard}>{plans.length}</CountPill>}
        locale={locale}
      />

      {plans.length === 0 ? (
        <div className="panel empty-state">
          <CreditCard size={22} />
          <strong>{t('pricing.noPlans')}</strong>
          <span>{t('pricing.noPlansAdmin')}</span>
        </div>
      ) : (
        <div className="plan-grid">
          {plans.map((plan, index) => {
            const features = Array.isArray(plan.features) ? (plan.features as string[]) : [];
            const highlight = index === 1;
            return (
              <div key={plan.id} className={`plan-card${highlight ? ' is-highlight' : ''}`}>
                <div className="plan-head">
                  <span className="plan-name">{plan.name}</span>
                  {highlight && <span className="plan-badge">{t('pricing.mostPopular')}</span>}
                </div>
                {plan.description && <p className="plan-desc">{plan.description}</p>}
                <div className="plan-price">
                  <strong>{formatMoney(plan.amountCents, plan.currency)}</strong>
                  <span>{t('pricing.perUser').replace('{interval}', intervalLabels[plan.interval] ?? plan.interval)}</span>
                </div>
                {plan.trialDays > 0 && (
                  <p className="plan-trial">{t('pricing.withTrial').replace('{days}', String(plan.trialDays))}</p>
                )}
                <ul className="plan-features">
                  {features.map((feature) => (
                    <li key={feature}><Check size={15} /><span>{feature}</span></li>
                  ))}
                </ul>
                {plan.stripePriceId ? (
                  <form action={checkoutAction}>
                    <input type="hidden" name="priceId" value={plan.stripePriceId} />
                    <SubmitButton />
                  </form>
                ) : (
                  <p className="plan-desc">{t('pricing.noStripePrice')}</p>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="panel plan-note">
        <ShieldCheck size={15} />
        <span>{t('workbench.planNote')}</span>
      </div>
    </>
  );
}
