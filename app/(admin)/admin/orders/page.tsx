import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { hasStripeKey, listInvoicesForAdmin, listSubscriptionsForAdmin } from '@/lib/payments/stripe';
import { SyncButton } from '../row-actions';
import { getServerT } from '@/lib/i18n-server';

function formatMoney(cents: number, currency: string) {
  return `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`;
}

function daysUntil(
  date: Date | null,
  t: (key: string, fallback?: string) => string
): string {
  if (!date) return '';
  const diff = date.getTime() - Date.now();
  const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
  if (days <= 0) return t('adminOrders.today');
  return t('adminOrders.inDays').replace('{days}', String(days));
}

// Stripe billing_reason → i18n key suffix
const BILLING_REASON_KEY: Record<string, string> = {
  subscription_create: 'billingSubCreate',
  subscription_cycle: 'billingSubCycle',
  subscription_update: 'billingSubUpdate',
  subscription_threshold: 'billingThreshold',
  manual: 'billingManual',
  upcoming: 'billingUpcoming'
};

type OrdersSearchParams = {
  subAfter?: string;
  subBefore?: string;
  invAfter?: string;
  invBefore?: string;
};

function pageHref(
  params: OrdersSearchParams,
  patch: Partial<OrdersSearchParams>
) {
  const next = { ...params, ...patch };
  const search = new URLSearchParams();
  if (next.subAfter) search.set('subAfter', next.subAfter);
  if (next.subBefore) search.set('subBefore', next.subBefore);
  if (next.invAfter) search.set('invAfter', next.invAfter);
  if (next.invBefore) search.set('invBefore', next.invBefore);
  const query = search.toString();
  return query ? `/admin/orders?${query}` : '/admin/orders';
}

function Pager({
  prevCursor,
  nextCursor,
  prevHref,
  nextHref,
  t
}: {
  prevCursor: string | null;
  nextCursor: string | null;
  prevHref: string;
  nextHref: string;
  t: (key: string, fallback?: string) => string;
}) {
  const buttonClass =
    'rounded-md border border-gray-200 px-3 py-1.5 hover:bg-gray-50';
  const disabledClass =
    'rounded-md border border-gray-100 px-3 py-1.5 text-gray-300';

  return (
    <div className="flex items-center justify-between gap-3 border-t border-gray-100 px-4 py-3 text-sm">
      <span className="text-gray-500">{t('pagination.perPage')}: 25</span>
      <div className="flex gap-2">
        {prevCursor ? (
          <Link className={buttonClass} href={prevHref}>
            {t('pagination.prev')}
          </Link>
        ) : (
          <span className={disabledClass}>{t('pagination.prev')}</span>
        )}
        {nextCursor ? (
          <Link className={buttonClass} href={nextHref}>
            {t('pagination.next')}
          </Link>
        ) : (
          <span className={disabledClass}>{t('pagination.next')}</span>
        )}
      </div>
    </div>
  );
}

export default async function AdminOrdersPage({
  searchParams
}: {
  searchParams: Promise<OrdersSearchParams>;
}) {
  const t = await getServerT();
  const params = await searchParams;
  const enabled = hasStripeKey();
  const [subscriptions, invoices] = await Promise.all([
    listSubscriptionsForAdmin(25, {
      startingAfter: params.subAfter,
      endingBefore: params.subBefore
    }),
    listInvoicesForAdmin(25, {
      startingAfter: params.invAfter,
      endingBefore: params.invBefore
    })
  ]);

  return (
    <section className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-medium mb-1">{t('adminOrders.title')}</h1>
          <p className="text-sm text-gray-600">
            {t('adminOrders.subtitle')}
          </p>
        </div>
        {enabled && <SyncButton />}
      </div>

      {!enabled && (
        <Card>
          <CardContent className="text-sm text-gray-600">
          {t('adminOrders.noStripeKey')}
        </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('adminOrders.subscriptions')}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-gray-600">
              <tr>
                <th className="px-4 py-2 font-medium">{t('adminOrders.customer')}</th>
                <th className="px-4 py-2 font-medium">{t('adminOrders.plan')}</th>
                <th className="px-4 py-2 font-medium">{t('adminOrders.amount')}</th>
                <th className="px-4 py-2 font-medium">{t('shared.status')}</th>
                <th className="px-4 py-2 font-medium">{t('adminOrders.renewsOrEnds')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {subscriptions.rows.map((sub) => {
                const isTrialing = sub.status === 'trialing';
                const periodLabel = isTrialing
                  ? t('adminOrders.trialEnds').replace('{when}', daysUntil(sub.currentPeriodEnd, t))
                  : sub.currentPeriodEnd
                    ? t('adminOrders.renewsAt').replace('{when}', daysUntil(sub.currentPeriodEnd, t))
                    : '—';

                return (
                  <tr key={sub.id}>
                    <td className="px-4 py-2">
                      {sub.customerEmail ?? (
                        <span className="font-mono text-xs">{sub.customerId}</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-gray-600">
                      {sub.planName ?? '—'}
                    </td>
                    <td className="px-4 py-2 text-gray-600">
                      {sub.amountCents === null
                        ? '—'
                        : formatMoney(sub.amountCents, sub.currency ?? 'usd')}
                      {sub.interval ? ` / ${sub.interval}` : ''}
                    </td>
                    <td className="px-4 py-2">
                      <span
                        className={
                          sub.status === 'active'
                            ? 'text-green-600'
                            : sub.status === 'trialing'
                              ? 'text-blue-600'
                              : 'text-gray-500'
                        }
                      >
                        {sub.status}
                      </span>
                      {sub.cancelAtPeriodEnd && (
                        <span className="ml-2 text-xs text-orange-600 dark:text-orange-300">
                          {t('adminOrders.canceledAtEnd')}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2">
                      <div className="text-gray-600">{periodLabel}</div>
                      <div className="font-mono text-xs text-gray-400">
                        {sub.id}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {subscriptions.rows.length === 0 && enabled && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-gray-500">
                    {t('adminOrders.noSubs')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
        <Pager
          t={t}
          prevCursor={subscriptions.prevEndingBefore}
          nextCursor={
            subscriptions.hasMore ? subscriptions.nextStartingAfter : null
          }
          prevHref={pageHref(params, {
            subBefore: subscriptions.prevEndingBefore ?? undefined,
            subAfter: undefined
          })}
          nextHref={pageHref(params, {
            subAfter: subscriptions.nextStartingAfter ?? undefined,
            subBefore: undefined
          })}
        />
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('adminOrders.invoices')}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-gray-600">
              <tr>
                <th className="px-4 py-2 font-medium">{t('adminOrders.invoiceNumber')}</th>
                <th className="px-4 py-2 font-medium">{t('adminOrders.customer')}</th>
                <th className="px-4 py-2 font-medium">{t('adminOrders.total')}</th>
                <th className="px-4 py-2 font-medium">{t('adminOrders.paid')}</th>
                <th className="px-4 py-2 font-medium">{t('shared.status')}</th>
                <th className="px-4 py-2 font-medium">{t('shared.created')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {invoices.rows.map((invoice) => {
                const isZeroAmount = invoice.totalCents === 0;
                const isTrialInvoice =
                  invoice.billingReason === 'subscription_create' && isZeroAmount;

                return (
                  <tr key={invoice.id}>
                    <td className="px-4 py-2 font-mono text-xs">
                      {invoice.number}
                    </td>
                    <td className="px-4 py-2">
                      {invoice.customerEmail ?? (
                        <span className="text-gray-400">{t('shared.unknown')}</span>
                      )}
                    </td>
                    <td className="px-4 py-2">
                      {isTrialInvoice ? (
                        <span className="text-xs text-blue-600 bg-blue-50 rounded px-2 py-0.5">
                          {t('adminOrders.trialNoCharge')}
                        </span>
                      ) : (
                        <span className="text-gray-600">
                          {formatMoney(invoice.totalCents, invoice.currency)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-gray-600">
                      {formatMoney(invoice.amountPaidCents, invoice.currency)}
                    </td>
                    <td className="px-4 py-2">
                      <div
                        className={
                          invoice.status === 'paid'
                            ? 'text-green-600'
                            : invoice.status === 'open'
                              ? 'text-orange-600 dark:text-orange-300'
                              : 'text-gray-500'
                        }
                      >
                        {invoice.status}
                      </div>
                      {invoice.billingReason && (
                        <div className="text-[11px] text-gray-400">
                          {BILLING_REASON_KEY[invoice.billingReason]
                            ? t(`adminOrders.${BILLING_REASON_KEY[invoice.billingReason]}`)
                            : invoice.billingReason.replace(/_/g, ' ')}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2 text-gray-600">
                      {invoice.created
                        ? invoice.created.toISOString().slice(0, 10)
                        : '—'}
                    </td>
                  </tr>
                );
              })}
              {invoices.rows.length === 0 && enabled && (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-gray-500">
                    {t('adminOrders.noInvoices')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
        <Pager
          t={t}
          prevCursor={invoices.prevEndingBefore}
          nextCursor={invoices.hasMore ? invoices.nextStartingAfter : null}
          prevHref={pageHref(params, {
            invBefore: invoices.prevEndingBefore ?? undefined,
            invAfter: undefined
          })}
          nextHref={pageHref(params, {
            invAfter: invoices.nextStartingAfter ?? undefined,
            invBefore: undefined
          })}
        />
      </Card>
    </section>
  );
}
