import type { Metadata } from 'next';
import { checkoutAction } from '@/lib/payments/actions';
import { ArrowRight, Check, CreditCard, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { getActivePlans } from '@/lib/db/queries';
import { getTeamForUser } from '@/lib/db/queries';
import { SubmitButton } from './submit-button';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath, hreflangFor } from '@/lib/i18n';
import { buildLocalizedAlternates } from '@/lib/i18n-seo';
import { localizePlans } from '@/lib/i18n-plan';
import { CountPill, PageTitle } from '@/components/ui-workbench/primitives';

// Current plan is user-specific; always render per request.
export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('pricing.title'),
    description: t('pricing.subtitle'),
    metadataBase: new URL(baseUrl),
    alternates: await buildLocalizedAlternates('/pricing')
  };
}

export default async function PricingPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const [plans, team] = await Promise.all([getActivePlans(), getTeamForUser()]);
  const localizedPlans = await localizePlans(plans, locale);
  const hasActiveSubscription =
    team?.subscriptionStatus === 'active' || team?.subscriptionStatus === 'trialing';
  const currentPlan = hasActiveSubscription
    ? plans.find((p) => p.id === team.planId) ?? plans.find((p) => p.name === team.planName) ?? null
    : null;
  const currentPlanName =
    (currentPlan
      ? localizedPlans.find((p) => p.id === currentPlan.id)?.name ?? currentPlan.name
      : null);
  const statusLabel =
    team?.subscriptionStatus === 'trialing'
      ? t('dashboard.trialPeriod')
      : t('dashboard.billedMonthly');

  const formatMoney = (cents: number, currency: string) =>
    new Intl.NumberFormat(hreflangFor(locale), {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
      maximumFractionDigits: cents % 100 === 0 ? 0 : 2
    }).format(cents / 100);
  const intervalLabels: Record<string, string> = {
    month: t('pricing.intervalMonth'),
    year: t('pricing.intervalYear'),
    week: t('pricing.intervalWeek'),
    day: t('pricing.intervalDay')
  };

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
          <span>{t('dashboard.currentPlan')} <b>{currentPlanName}</b></span>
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
          {localizedPlans.map((plan) => {
            const { name, description, features } = plan;
            const isCurrent = currentPlan?.id === plan.id;
            const isFree = plan.amountCents === 0 && !plan.stripePriceId;
            const isPopular = plan.name.trim().toLowerCase() === 'plus' && !isCurrent;
            return (
              <div
                key={plan.id}
                className={`plan-card${isCurrent ? ' is-current' : ''}${isPopular ? ' is-highlight' : ''}`}
              >
                <div className="plan-head">
                  <span className="plan-name">{name}</span>
                  {isCurrent && <span className="plan-badge is-current">{t('pricing.current')}</span>}
                  {isPopular && <span className="plan-badge">{t('pricing.mostPopular')}</span>}
                </div>
                {description && <p className="plan-desc">{description}</p>}
                <div className="plan-price">
                  <strong>{formatMoney(plan.amountCents, plan.currency)}</strong>
                  {isFree ? (
                    <span>{t('pricing.freeForever')}</span>
                  ) : (
                    <span>{t('pricing.perUser').replace('{interval}', intervalLabels[plan.interval] ?? plan.interval)}</span>
                  )}
                </div>
                {plan.trialDays > 0 && (
                  <p className="plan-trial">{t('pricing.withTrial').replace('{days}', String(plan.trialDays))}</p>
                )}
                <ul className="plan-features">
                  {features.map((feature) => (
                    <li key={feature}><Check size={15} /><span>{feature}</span></li>
                  ))}
                </ul>
                {isCurrent ? (
                  <button type="button" className="btn-secondary plan-current-btn" disabled>
                    <Check size={14} /> {t('pricing.current')}
                  </button>
                ) : isFree ? (
                  <Link href={localizedPath('/sign-up', locale)} className="btn-primary">
                    {t('pricing.startFree')}
                  </Link>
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
