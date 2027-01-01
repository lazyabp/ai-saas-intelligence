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
    name: 'Free',
    description: 'For all developers · No credit card required',
    amountCents: 0,
    features: [
      'Browse public provider and model database',
      'View currently verified prices',
      'Basic model price comparison',
      'Basic cost calculator',
      'Save up to 2 calculation scenarios',
      'View price changes from the last 30 days',
      'Show official price sources and verification times'
    ],
    sortOrder: 0
  },
  {
    name: 'Base',
    description: 'For indie developers and personal projects',
    amountCents: 900,
    features: [
      'Includes all features from the Free plan',
      'Save up to 20 cost calculation scenarios',
      'Compare up to 5 models simultaneously',
      'View full 90-day price history',
      'Set up to 5 price monitors',
      '10 CSV exports per month',
      'Customize token usage and cache hit rates',
      'Personal cost budgeting plans'
    ],
    sortOrder: 1
  },
  {
    name: 'Plus',
    description: 'For heavy developers and small AI SaaS',
    amountCents: 2900,
    features: [
      'Includes all features from the Base plan',
      'Unlimited saved cost-calculation scenarios',
      'Compare up to 10 models simultaneously',
      'Complete pricing history',
      'Up to 50 price monitors',
      'Email alerts for price changes',
      'Bulk CSV import and export',
      'Simulation of various business usage scenarios',
      'Monthly cost forecasting',
      'Priority handling of data-related feedback'
    ],
    sortOrder: 2
  },
  {
    name: 'Pro',
    description: 'For AI startup teams and small businesses',
    amountCents: 7900,
    features: [
      'Includes all features from the Plus plan',
      'Up to 5 team members',
      'Shared cost plans and monitoring lists',
      'Up to 200 price monitors',
      'Advanced bulk analysis',
      'Multi-project budget management',
      'API access (10,000 requests per month)',
      'Bulk export of historical data',
      'Team activity logs',
      'Priority email support'
    ],
    sortOrder: 3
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
  Free: {
    name: '免费版',
    description: '适合所有开发者 · 无需信用卡',
    features: [
      '浏览公开供应商和模型数据库',
      '查看当前已核实价格',
      '基础模型价格比较',
      '基础成本计算器',
      '每月最多保存 2 个计算方案',
      '查看最近 30 天价格变化',
      '显示官方价格来源和核实时间'
    ]
  },
  Base: {
    name: '基础版',
    description: '适合独立开发者和个人项目',
    features: [
      '包含 Free 全部功能',
      '保存最多 20 个成本计算方案',
      '同时比较最多 5 个模型',
      '查看完整 90 天价格历史',
      '设置最多 5 个价格监控',
      '每月 10 次 CSV 导出',
      '自定义 Token 用量和缓存命中率',
      '个人成本预算方案'
    ]
  },
  Plus: {
    name: '进阶版',
    description: '适合重度开发者和小型 AI SaaS',
    features: [
      '包含 Base 全部功能',
      '无限保存成本计算方案',
      '同时比较最多 10 个模型',
      '完整价格历史',
      '最多 50 个价格监控',
      '价格变化邮件提醒',
      '批量 CSV 导入和导出',
      '多种业务用量场景模拟',
      '月度成本预测',
      '优先处理数据问题反馈'
    ]
  },
  Pro: {
    name: '专业版',
    description: '适合 AI 创业团队和小型企业',
    features: [
      '包含 Plus 全部功能',
      '最多 5 个团队成员',
      '共享成本方案和监控列表',
      '最多 200 个价格监控',
      '高级批量分析',
      '多项目预算管理',
      'API 访问，每月 10,000 次请求',
      '历史数据批量导出',
      '团队活动记录',
      '优先邮件支持'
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
