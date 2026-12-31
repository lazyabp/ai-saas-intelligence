import Stripe from 'stripe';
import { redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { Team, plans, teams, teamMembers } from '@/lib/db/schema';
import { db } from '@/lib/db/drizzle';
import {
  getTeamByStripeCustomerId,
  getUser,
  updateTeamSubscription
} from '@/lib/db/queries';
import { getServerLocale } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { notifyTeamOwners } from '@/lib/email/service';

let stripeClient: Stripe | null = null;

export function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;

  if (!key) {
    throw new Error('STRIPE_SECRET_KEY environment variable is not set');
  }

  stripeClient ??= new Stripe(key, {
    apiVersion: '2025-04-30.basil'
  });

  return stripeClient;
}

export function hasStripeKey() {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

export async function createCheckoutSession({
  team,
  priceId
}: {
  team: Team | null;
  priceId: string;
}) {
  const user = await getUser();

  if (!team || !user) {
    const locale = await getServerLocale();
    redirect(localizedPath(`/sign-up?redirect=checkout&priceId=${priceId}`, locale));
  }

  // 查 Plan 获取 trialDays — admin 在 /admin/plans 里设置的值
  const planRow = await db.query.plans.findFirst({
    where: eq(plans.stripePriceId, priceId)
  });

  const session = await getStripe().checkout.sessions.create({
    payment_method_types: ['card'],
    line_items: [
      {
        price: priceId,
        quantity: 1
      }
    ],
    mode: 'subscription',
    success_url: `${process.env.BASE_URL}/api/stripe/checkout?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${process.env.BASE_URL}${localizedPath('/pricing', await getServerLocale())}`,
    customer: team.stripeCustomerId || undefined,
    client_reference_id: user.id.toString(),
    allow_promotion_codes: true,
    // Webhook 兜底需要知道这笔 Checkout 属于哪个团队：
    // session.metadata 用于 checkout.session.completed，
    // subscription_data.metadata 用于 customer.subscription.* 事件。
    metadata: { teamId: team.id.toString() },
    subscription_data: {
      ...(planRow?.trialDays ? { trial_period_days: planRow.trialDays } : {}),
      metadata: { teamId: team.id.toString() }
    }
  });

  redirect(session.url!);
}

export async function createCustomerPortalSession(team: Team) {
  if (!team.stripeCustomerId || !team.stripeProductId) {
    redirect(localizedPath('/pricing', await getServerLocale()));
  }

  const stripe = getStripe();
  let configuration: Stripe.BillingPortal.Configuration;
  const configurations = await stripe.billingPortal.configurations.list();

  if (configurations.data.length > 0) {
    configuration = configurations.data[0];
  } else {
    const product = await stripe.products.retrieve(team.stripeProductId);
    if (!product.active) {
      throw new Error("Team's product is not active in Stripe");
    }

    const prices = await stripe.prices.list({
      product: product.id,
      active: true,
      limit: 100
    });
    // Customer Portal 要求同一 product + currency + billing interval 只能有一个 price，
    // 否则 configurations.create 会报 "Prices for the same product and currency must have unique billing intervals"。
    // 后台改价会创建新的 Price 并留下旧的 active Price，这里按 (currency, interval) 去重：
    // 优先使用 plans 表当前绑定的 price，其余取创建时间最新的。
    const [plan] = await db
      .select({ stripePriceId: plans.stripePriceId })
      .from(plans)
      .where(eq(plans.stripeProductId, product.id))
      .limit(1);

    const priceKey = (price: Stripe.Price) =>
      `${price.currency}:${price.recurring?.interval ?? 'one_time'}`;

    const selectedPrices = new Map<string, Stripe.Price>();
    for (const price of [...prices.data].sort((a, b) => b.created - a.created)) {
      if (!selectedPrices.has(priceKey(price))) {
        selectedPrices.set(priceKey(price), price);
      }
    }
    const currentPrice = plan?.stripePriceId
      ? prices.data.find((price) => price.id === plan.stripePriceId)
      : undefined;
    if (currentPrice) {
      selectedPrices.set(priceKey(currentPrice), currentPrice);
    }

    const portalPriceIds = [...selectedPrices.values()].map((price) => price.id);
    if (portalPriceIds.length === 0) {
      throw new Error("No active prices found for the team's product");
    }

    configuration = await stripe.billingPortal.configurations.create({
      business_profile: {
        headline: 'Manage your subscription'
      },
      features: {
        subscription_update: {
          enabled: true,
          default_allowed_updates: ['price', 'quantity', 'promotion_code'],
          proration_behavior: 'create_prorations',
          products: [
            {
              product: product.id,
              prices: portalPriceIds
            }
          ]
        },
        subscription_cancel: {
          enabled: true,
          mode: 'at_period_end',
          cancellation_reason: {
            enabled: true,
            options: [
              'too_expensive',
              'missing_features',
              'switched_service',
              'unused',
              'other'
            ]
          }
        },
        payment_method_update: {
          enabled: true
        }
      }
    });
  }

  return stripe.billingPortal.sessions.create({
    customer: team.stripeCustomerId,
    return_url: `${process.env.BASE_URL}/dashboard`,
    configuration: configuration.id
  });
}

// ---------- 支付事件公共逻辑 ----------

function readCustomerId(
  value: Stripe.Customer | Stripe.DeletedCustomer | string | null | undefined
): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value : value.id;
}

// Stripe 事件里的 price.product 通常是字符串 ID，不是展开后的对象。
async function resolveProductInfo(
  product: Stripe.Product | Stripe.DeletedProduct | string | null | undefined
): Promise<{ id: string | null; name: string | null }> {
  if (!product) return { id: null, name: null };

  if (typeof product === 'string') {
    try {
      const fetched = await getStripe().products.retrieve(product);
      return { id: fetched.id, name: fetched.name };
    } catch (err) {
      console.error(`Failed to retrieve Stripe product ${product}:`, err);
      return { id: product, name: null };
    }
  }

  if (product.deleted) return { id: null, name: null };
  return { id: product.id, name: product.name };
}

// 优先用不可变的 Stripe ID 定位套餐；名称匹配仅用于兼容历史数据。
async function resolvePlanId(
  priceId: string | null,
  productId: string | null,
  productName: string | null
): Promise<number | null> {
  if (priceId) {
    const [plan] = await db
      .select({ id: plans.id })
      .from(plans)
      .where(eq(plans.stripePriceId, priceId))
      .limit(1);
    if (plan) return plan.id;
  }
  if (productId) {
    const [plan] = await db
      .select({ id: plans.id })
      .from(plans)
      .where(eq(plans.stripeProductId, productId))
      .limit(1);
    if (plan) return plan.id;
  }
  if (productName) {
    const [plan] = await db
      .select({ id: plans.id })
      .from(plans)
      .where(eq(plans.name, productName))
      .limit(1);
    if (plan) return plan.id;
  }
  return null;
}

async function findTeamForStripeEvent(
  customerId: string | null,
  teamIdFromMetadata: string | number | null | undefined,
  userIdFromSession: string | null
): Promise<{ id: number } | null> {
  if (teamIdFromMetadata) {
    const teamId = Number(teamIdFromMetadata);
    if (Number.isInteger(teamId)) {
      const [team] = await db
        .select({ id: teams.id })
        .from(teams)
        .where(eq(teams.id, teamId))
        .limit(1);
      if (team) return team;
    }
  }
  if (customerId) {
    const team = await getTeamByStripeCustomerId(customerId);
    if (team) return team;
  }
  if (userIdFromSession) {
    const userId = Number(userIdFromSession);
    if (Number.isInteger(userId)) {
      const [membership] = await db
        .select({ teamId: teamMembers.teamId })
        .from(teamMembers)
        .where(eq(teamMembers.userId, userId))
        .limit(1);
      if (membership) return { id: membership.teamId };
    }
  }
  return null;
}

async function notifySubscriptionEvent(
  teamId: number,
  code: 'subscription_activated' | 'subscription_canceled' | 'subscription_past_due',
  planName: string | null
) {
  const [team] = await db
    .select({ name: teams.name })
    .from(teams)
    .where(eq(teams.id, teamId))
    .limit(1);
  const locale = await getServerLocale().catch(() => 'en' as const);
  await notifyTeamOwners(
    teamId,
    code,
    { teamName: team?.name ?? '', planName: planName ?? '' },
    locale
  );
}

async function applySubscriptionToTeam(
  teamId: number,
  subscription: Stripe.Subscription,
  customerId: string | null,
  notify = true
) {
  const status = subscription.status;

  if (status === 'active' || status === 'trialing') {
    const price = subscription.items.data[0]?.price ?? null;
    const product = await resolveProductInfo(price?.product);
    const planId = await resolvePlanId(
      price?.id ?? null,
      product.id,
      product.name
    );

    await updateTeamSubscription(teamId, {
      stripeCustomerId: customerId ?? undefined,
      stripeSubscriptionId: subscription.id,
      stripeProductId: product.id,
      planId,
      planName: product.name,
      subscriptionStatus: status
    });
    if (notify) {
      await notifySubscriptionEvent(teamId, 'subscription_activated', product.name);
    }
    return;
  }

  if (
    status === 'canceled' ||
    status === 'unpaid' ||
    status === 'incomplete_expired'
  ) {
    const [current] = await db
      .select({ planName: teams.planName })
      .from(teams)
      .where(eq(teams.id, teamId))
      .limit(1);
    await updateTeamSubscription(teamId, {
      stripeSubscriptionId: null,
      stripeProductId: null,
      planId: null,
      planName: null,
      subscriptionStatus: status
    });
    if (notify) {
      await notifySubscriptionEvent(teamId, 'subscription_canceled', current?.planName ?? null);
    }
    return;
  }

  // past_due / incomplete 等状态保留订阅信息，只更新状态本身。
  await db
    .update(teams)
    .set({ subscriptionStatus: status, updatedAt: new Date() })
    .where(eq(teams.id, teamId));
  if (notify && status === 'past_due') {
    await notifySubscriptionEvent(teamId, 'subscription_past_due', null);
  }
}

export async function handleSubscriptionChange(
  subscription: Stripe.Subscription
) {
  const customerId = readCustomerId(subscription.customer);
  const team = await findTeamForStripeEvent(
    customerId,
    subscription.metadata?.teamId,
    null
  );

  if (!team) {
    console.error(
      'Team not found for Stripe subscription:',
      subscription.id,
      customerId
    );
    return;
  }

  await applySubscriptionToTeam(team.id, subscription, customerId);
}

/**
 * checkout.session.completed 的兜底同步。
 * 成功回调 GET 路由也复用这里，避免两条路径逻辑分叉。
 */
export async function syncCheckoutSessionToTeam(
  session: Stripe.Checkout.Session
): Promise<{ userId: number | null; teamId: number } | null> {
  if (session.mode !== 'subscription') return null;

  const customerId = readCustomerId(session.customer);
  const subscriptionId =
    typeof session.subscription === 'string'
      ? session.subscription
      : session.subscription?.id ?? null;

  if (!subscriptionId) {
    console.error('Checkout session has no subscription:', session.id);
    return null;
  }

  const team = await findTeamForStripeEvent(
    customerId,
    session.metadata?.teamId,
    session.client_reference_id
  );

  if (!team) {
    console.error(
      'Team not found for checkout session:',
      session.id,
      customerId
    );
    return null;
  }

  const subscription = await getStripe().subscriptions.retrieve(subscriptionId, {
    expand: ['items.data.price.product']
  });
  await applySubscriptionToTeam(team.id, subscription, customerId);

  const rawUserId = session.client_reference_id
    ? Number(session.client_reference_id)
    : null;

  return {
    userId: rawUserId !== null && Number.isInteger(rawUserId) ? rawUserId : null,
    teamId: team.id
  };
}

export async function getStripePrices() {
  if (!hasStripeKey()) return [];

  const prices = await getStripe().prices.list({
    expand: ['data.product'],
    active: true,
    type: 'recurring'
  });

  return prices.data.map((price) => ({
    id: price.id,
    productId:
      typeof price.product === 'string' ? price.product : price.product.id,
    unitAmount: price.unit_amount,
    currency: price.currency,
    interval: price.recurring?.interval,
    trialPeriodDays: price.recurring?.trial_period_days
  }));
}

export async function getStripeProducts() {
  if (!hasStripeKey()) return [];

  const products = await getStripe().products.list({
    active: true,
    expand: ['data.default_price']
  });

  return products.data.map((product) => ({
    id: product.id,
    name: product.name,
    description: product.description,
    defaultPriceId:
      typeof product.default_price === 'string'
        ? product.default_price
        : product.default_price?.id
  }));
}

function toDate(value: number | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;

  if (typeof value === 'number') {
    return new Date(value * 1000);
  }

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

export type AdminSubscriptionRow = {
  id: string;
  customerId: string;
  customerEmail: string | null;
  status: string;
  planName: string | null;
  amountCents: number | null;
  currency: string | null;
  interval: string | null;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date | null;
};

export type AdminInvoiceRow = {
  id: string;
  number: string;
  customerEmail: string | null;
  status: string;
  amountPaidCents: number;
  totalCents: number;
  currency: string;
  billingReason: string | null;
  created: Date | null;
};

function readCustomerEmail(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;

  const email = (value as { email?: unknown }).email;
  return typeof email === 'string' ? email : null;
}

export type StripeCursor = { startingAfter?: string; endingBefore?: string };

export type StripeListPage<T> = {
  rows: T[];
  hasMore: boolean;
  nextStartingAfter: string | null;
  prevEndingBefore: string | null;
};

function emptyPage<T>(): StripeListPage<T> {
  return {
    rows: [],
    hasMore: false,
    nextStartingAfter: null,
    prevEndingBefore: null
  };
}

function cursorParams(cursor?: StripeCursor) {
  return {
    ...(cursor?.startingAfter ? { starting_after: cursor.startingAfter } : {}),
    ...(cursor?.endingBefore ? { ending_before: cursor.endingBefore } : {})
  };
}

export async function listSubscriptionsForAdmin(
  limit = 25,
  cursor?: StripeCursor
): Promise<StripeListPage<AdminSubscriptionRow>> {
  if (!hasStripeKey()) return emptyPage<AdminSubscriptionRow>();

  try {
    // Stripe 限制 expand ≤ 4 层。data.items.data.price.product 是 5 层 → 会 400。
    // 只 expand 到 price（4 层内），然后批量 products.list 拿 product name。
    // 多取一条用于判断 hasMore，返回时去掉。
    const result = await getStripe().subscriptions.list({
      limit: limit + 1,
      status: 'all',
      expand: ['data.customer', 'data.items.data.price'],
      ...cursorParams(cursor)
    });

    const hasMore = result.data.length > limit;
    const pageRows = hasMore ? result.data.slice(0, limit) : result.data;

    // 收集所有 product ID（price.product 在 price 上是字符串 ID，不是展开对象）
    const productIds = new Set<string>();
    for (const sub of pageRows) {
      const p = sub.items.data[0]?.price;
      if (p && typeof p.product === 'string') productIds.add(p.product);
    }

    // 批量查 product names
    const productsMap = new Map<string, string>();
    if (productIds.size > 0) {
      const products = await getStripe().products.list({
        ids: [...productIds]
      });
      for (const product of products.data) {
        productsMap.set(product.id, product.name);
      }
    }

    const rows = pageRows.map((subscription): AdminSubscriptionRow => {
      const price = subscription.items.data[0]?.price;
      const productId =
        price && typeof price.product === 'string' ? price.product : null;

      return {
        id: subscription.id,
        customerId:
          typeof subscription.customer === 'string'
            ? subscription.customer
            : subscription.customer.id,
        customerEmail: readCustomerEmail(subscription.customer),
        status: subscription.status,
        planName: productId ? productsMap.get(productId) ?? null : null,
        amountCents: price?.unit_amount ?? null,
        currency: price?.currency ?? null,
        interval: price?.recurring?.interval ?? null,
        cancelAtPeriodEnd: subscription.cancel_at_period_end,
        currentPeriodEnd: toDate(
          subscription.items.data[0]?.current_period_end
        )
      };
    });

    return {
      rows,
      hasMore,
      nextStartingAfter: hasMore ? rows[rows.length - 1]?.id ?? null : null,
      prevEndingBefore:
        cursor && rows.length > 0 ? rows[0].id : null
    };
  } catch (err) {
    console.error('Failed to list subscriptions from Stripe:', err);
    return emptyPage<AdminSubscriptionRow>();
  }
}

export async function listInvoicesForAdmin(
  limit = 25,
  cursor?: StripeCursor
): Promise<StripeListPage<AdminInvoiceRow>> {
  if (!hasStripeKey()) return emptyPage<AdminInvoiceRow>();

  try {
    const result = await getStripe().invoices.list({
      limit: limit + 1,
      expand: ['data.customer'],
      ...cursorParams(cursor)
    });

    const hasMore = result.data.length > limit;
    const pageRows = hasMore ? result.data.slice(0, limit) : result.data;

    const rows = pageRows.map((invoice): AdminInvoiceRow => ({
      id: invoice.id ?? '',
      number: invoice.number ?? invoice.id ?? '',
      customerEmail: readCustomerEmail(invoice.customer),
      status: invoice.status ?? 'unknown',
      amountPaidCents: invoice.amount_paid,
      totalCents: invoice.total,
      currency: invoice.currency,
      billingReason: invoice.billing_reason ?? null,
      created: toDate(invoice.created)
    }));

    return {
      rows,
      hasMore,
      nextStartingAfter: hasMore ? rows[rows.length - 1]?.id ?? null : null,
      prevEndingBefore: cursor && rows.length > 0 ? rows[0].id : null
    };
  } catch (err) {
    console.error('Failed to list invoices from Stripe:', err);
    return emptyPage<AdminInvoiceRow>();
  }
}

export async function syncSubscriptionsFromStripe() {
  if (!hasStripeKey()) {
    throw new Error('STRIPE_SECRET_KEY environment variable is not set');
  }

  const stripe = getStripe();
  let synced = 0;
  let startingAfter: string | undefined;

  // 遍历全部订阅，不再只取第一页 25 条。
  while (true) {
    const page = await stripe.subscriptions.list({
      limit: 100,
      status: 'all',
      expand: ['data.customer'],
      ...(startingAfter ? { starting_after: startingAfter } : {})
    });

    if (page.data.length === 0) break;

    for (const summary of page.data) {
      const customerId = readCustomerId(summary.customer);
      const team = await findTeamForStripeEvent(
        customerId,
        summary.metadata?.teamId,
        null
      );
      if (!team) continue;

      const subscription = await stripe.subscriptions.retrieve(summary.id, {
        expand: ['items.data.price.product']
      });
      // Manual bulk resync must not send a notification per subscription.
      await applySubscriptionToTeam(team.id, subscription, customerId, false);
      synced += 1;
    }

    if (!page.has_more) break;
    startingAfter = page.data[page.data.length - 1].id;
  }

  return synced;
}

/**
 * 删除团队时取消 Stripe 订阅，避免留下孤儿订阅。
 * 已取消 / 不存在的订阅视为成功，方便重试。
 */
export async function cancelStripeSubscription(
  subscriptionId: string | null | undefined
) {
  if (!hasStripeKey() || !subscriptionId) return;

  try {
    await getStripe().subscriptions.cancel(subscriptionId);
  } catch (err) {
    const error = err as { code?: string; message?: string };
    if (
      error.code === 'resource_missing' ||
      /already (been )?canceled/i.test(error.message ?? '')
    ) {
      return;
    }
    throw err;
  }
}

export async function createPlanInStripe(plan: {
  name: string;
  description: string | null;
  amountCents: number;
  currency: string;
  interval: string;
  trialDays: number;
}) {
  const stripe = getStripe();

  const product = await stripe.products.create({
    name: plan.name,
    description: plan.description ?? undefined
  });

  const price = await stripe.prices.create({
    product: product.id,
    unit_amount: plan.amountCents,
    currency: plan.currency,
    recurring: {
      interval: plan.interval as 'day' | 'week' | 'month' | 'year',
      trial_period_days: plan.trialDays
    }
  });

  return { productId: product.id, priceId: price.id };
}

/**
 * 更新 Stripe 侧的 Product + Price。
 *
 * Stripe Product 的 name/description 可直接 update；
 * 但 Stripe Price 不可变 — 一旦创建，unit_amount / currency / recurring.interval / trial_period_days
 * 都无法修改。只能 create 一个新 Price 并替换 plan 上的 stripePriceId。
 *
 * 所以这个函数做：
 *   1. Product: 如果 name / description 变了 → products.update()
 *   2. Price:    如果价格相关字段变了 → prices.create() 新建一个，返回新 priceId
 *                否则返回原 priceId（不浪费一次 API 调用）
 */
export async function syncPlanInStripe(plan: {
  productId: string | null;
  stripePriceId: string | null;
  name: string;
  description: string | null;
  amountCents: number;
  currency: string;
  interval: string;
  trialDays: number;
}) {
  const stripe = getStripe();

  let productId = plan.productId;
  let priceId = plan.stripePriceId;

  // Step 1 — Product（可更新 name/description）
  if (productId) {
    await stripe.products.update(productId, {
      name: plan.name,
      description: plan.description ?? ''
    });
  } else {
    const product = await stripe.products.create({
      name: plan.name,
      description: plan.description ?? undefined
    });
    productId = product.id;
  }

  // Step 2 — Price（不可变，需要检测是否要重建）
  // 把「影响价格」的字段和「纯展示」的字段分开对比
  if (priceId) {
    // 取出现有 Price 的不可变字段来做对比
    const existing = await stripe.prices.retrieve(priceId, {
      expand: ['product']
    });

    const hasPriceChanges =
      existing.unit_amount !== plan.amountCents ||
      existing.currency !== plan.currency ||
      existing.recurring?.interval !== plan.interval ||
      existing.recurring?.trial_period_days !== plan.trialDays;

    if (hasPriceChanges) {
      const created = await stripe.prices.create({
        product: productId!,
        unit_amount: plan.amountCents,
        currency: plan.currency,
        recurring: {
          interval: plan.interval as 'day' | 'week' | 'month' | 'year',
          trial_period_days: plan.trialDays
        }
      });
      // 停用旧 Price，避免同一 product/currency/interval 出现多个 active Price，
      // 导致 Customer Portal 配置创建失败；已有订阅仍会继续沿用旧 Price。
      await stripe.prices.update(priceId, { active: false });
      priceId = created.id;
    }
  } else {
    // 没有 Price，创建一个新的
    const created = await stripe.prices.create({
      product: productId!,
      unit_amount: plan.amountCents,
      currency: plan.currency,
      recurring: {
        interval: plan.interval as 'day' | 'week' | 'month' | 'year',
        trial_period_days: plan.trialDays
      }
    });
    priceId = created.id;
  }

  return { productId, priceId };
}
