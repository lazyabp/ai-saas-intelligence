import { eq } from 'drizzle-orm';
import {
  getStripe,
  getStripePrices,
  getStripeProducts,
  hasStripeKey
} from '../payments/stripe';
import { db } from './drizzle';
import { plans, translations, teamMembers, teams, users } from './schema';
import { hashPassword } from '@/lib/auth/session';

const defaultPlans = [
  {
    name: 'Base',
    description: 'Base subscription plan',
    amountCents: 800,
    features: ['Unlimited Usage', 'Unlimited Workspace Members', 'Email Support'],
    sortOrder: 1
  },
  {
    name: 'Plus',
    description: 'Plus subscription plan',
    amountCents: 1200,
    features: [
      'Everything in Base, and:',
      'Early Access to New Features',
      '24/7 Support + Slack Access'
    ],
    sortOrder: 2
  }
];

async function createStripeProducts() {
  if (!hasStripeKey()) {
    console.log('Skipping Stripe products: STRIPE_SECRET_KEY is not set.');
    return;
  }

  console.log('Creating Stripe products and prices...');

  const stripe = getStripe();

  for (const plan of defaultPlans) {
    const product = await stripe.products.create({
      name: plan.name,
      description: plan.description
    });

    await stripe.prices.create({
      product: product.id,
      unit_amount: plan.amountCents,
      currency: 'usd',
      recurring: {
        interval: 'month',
        trial_period_days: 7
      }
    });
  }

  console.log('Stripe products and prices created successfully.');
}

// 内置套餐的中文翻译（seed 时写入 translations 表，读取走统一翻译链路）
const planTranslationsZh: Record<
  string,
  { name: string; description: string; features: string[] }
> = {
  Base: {
    name: '基础版',
    description: '基础订阅套餐',
    features: ['无限用量', '无限工作区成员', '邮件支持']
  },
  Plus: {
    name: '进阶版',
    description: '进阶订阅套餐',
    features: [
      '包含基础版全部功能，以及：',
      '抢先体验新功能',
      '7×24 小时支持 + Slack 通道'
    ]
  }
};

async function seedPlanTranslations(planId: number, planName: string) {
  const zh = planTranslationsZh[planName];
  if (!zh) return;
  await db
    .insert(translations)
    .values([
      {
        entityType: 'plan',
        entityId: String(planId),
        field: 'name',
        locale: 'zh',
        value: zh.name
      },
      {
        entityType: 'plan',
        entityId: String(planId),
        field: 'description',
        locale: 'zh',
        value: zh.description
      },
      {
        entityType: 'plan',
        entityId: String(planId),
        field: 'features',
        locale: 'zh',
        value: zh.features
      }
    ])
    .onConflictDoNothing();
}

async function seedPlans() {
  const products = hasStripeKey() ? await getStripeProducts() : [];
  const prices = hasStripeKey() ? await getStripePrices() : [];

  for (const plan of defaultPlans) {
    const [existing] = await db
      .select({ id: plans.id })
      .from(plans)
      .where(eq(plans.name, plan.name))
      .limit(1);

    if (existing) {
      await seedPlanTranslations(existing.id, plan.name);
      continue;
    }

    const product = products.find((item) => item.name === plan.name);
    const price = product
      ? prices.find((item) => item.productId === product.id)
      : undefined;

    const [created] = await db
      .insert(plans)
      .values({
        name: plan.name,
        description: plan.description,
        stripeProductId: product?.id ?? null,
        stripePriceId: price?.id ?? null,
        amountCents: price?.unitAmount ?? plan.amountCents,
        currency: price?.currency ?? 'usd',
        interval: price?.interval ?? 'month',
        trialDays: price?.trialPeriodDays ?? 7,
        features: plan.features,
        sortOrder: plan.sortOrder
      })
      .returning({ id: plans.id });

    await seedPlanTranslations(created.id, plan.name);
  }

  console.log('Plans seeded.');
}

async function seed() {
  const email = 'test@test.com';
  const password = 'admin123';
  const passwordHash = await hashPassword(password);

  const [user] = await db
    .insert(users)
    .values([
      {
        email: email,
        passwordHash: passwordHash,
        role: 'owner',
        platformRole: 'admin'
      },
    ])
    .returning();

  console.log('Initial user created.');

  const [team] = await db
    .insert(teams)
    .values({
      name: 'Test Team',
    })
    .returning();

  await db.insert(teamMembers).values({
    teamId: team.id,
    userId: user.id,
    role: 'owner',
  });

  await createStripeProducts();
  await seedPlans();
}

seed()
  .catch((error) => {
    console.error('Seed process failed:', error);
    process.exit(1);
  })
  .finally(() => {
    console.log('Seed process finished. Exiting...');
    process.exit(0);
  });
