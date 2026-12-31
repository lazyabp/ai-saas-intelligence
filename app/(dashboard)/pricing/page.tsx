import type { Metadata } from 'next';
import { checkoutAction } from '@/lib/payments/actions';
import { ArrowRight, Check, CreditCard, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { getActivePlans } from '@/lib/db/queries';
import { getTeamForUser } from '@/lib/db/queries';
import { SubmitButton } from './submit-button';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizePlanText, localizedPath } from '@/lib/i18n';
import { CountPill, PageTitle } from '@/components/ui-workbench/primitives';

// Current plan is user-specific; always render per request.
export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  return { title: t('pricing.title'), description: t('pricing.subtitle') };
}

export default async function PricingPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const [plans, team] = await Promise.all([getActivePlans(), getTeamForUser()]);
  const hasActiveSubscription =
    team?.subscriptionStatus === 'active' || team?.subscriptionStatus === 'trialing';
  const currentPlan = hasActiveSubscription
    ? plans.find((p) => p.id === team.planId) ?? plans.find((p) => p.name === team.planName) ?? null
    : null;
  const statusLabel =
    team?.subscriptionStatus === 'trialing'
      ? t('dashboard.trialPeriod')
      : t('dashboard.billedMonthly');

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

      {currentPlan && (
        <div className="plan-current-banner">
          <ShieldCheck size={16} />
          <span>{t('dashboard.currentPlan')} <b>{localizePlanText(currentPlan.name, locale)}</b></span>
          <small>{statusLabel}</small>
          <Link className="text-link" href={localizedPath('/dashboard', locale)}>
            {t('dashboard.manageSubscription')} <ArrowRight size={14} />
          </Link>
        </div>
      )}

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
            const isCurrent = currentPlan?.id === plan.id;
            const isPopular = index === 1 && !isCurrent;
            return (
              <div
                key={plan.id}
                className={`plan-card${isCurrent ? ' is-current' : ''}${isPopular ? ' is-highlight' : ''}`}
              >
                <div className="plan-head">
                  <span className="plan-name">{localizePlanText(plan.name, locale)}</span>
                  {isCurrent && <span className="plan-badge is-current">{t('pricing.current')}</span>}
                  {isPopular && <span className="plan-badge">{t('pricing.mostPopular')}</span>}
                </div>
                {plan.description && <p className="plan-desc">{localizePlanText(plan.description, locale)}</p>}
                <div className="plan-price">
                  <strong>{formatMoney(plan.amountCents, plan.currency)}</strong>
                  <span>{t('pricing.perUser').replace('{interval}', intervalLabels[plan.interval] ?? plan.interval)}</span>
                </div>
                {plan.trialDays > 0 && (
                  <p className="plan-trial">{t('pricing.withTrial').replace('{days}', String(plan.trialDays))}</p>
                )}
                <ul className="plan-features">
                  {features.map((feature) => (
                    <li key={feature}><Check size={15} /><span>{localizePlanText(feature, locale)}</span></li>
                  ))}
                </ul>
                {isCurrent ? (
                  <button type="button" className="btn-secondary plan-current-btn" disabled>
                    <Check size={14} /> {t('pricing.current')}
                  </button>
                ) : plan.stripePriceId ? (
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
