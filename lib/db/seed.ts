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
    description: 'Free experience · Free forever · For everyday developers and anyone looking for AI models',
    amountCents: 0,
    features: [
      'Browse all public providers and model directory',
      'View verified current prices',
      'Basic model price comparison (up to 3)',
      'Basic cost calculator',
      'Save 2 cost calculation scenarios',
      'View price changes from the last 30 days',
      'View official price sources',
      'View public price change records'
    ],
    sortOrder: 0
  },
  {
    name: 'Plus',
    description: 'Recommended · For indie developers, AI app developers and small personal projects',
    amountCents: 1900,
    features: [
      'Includes all features from the Free plan',
      'Save up to 50 cost calculation scenarios',
      'Compare up to 10 models simultaneously',
      'View complete price history',
      'Up to 10 model price monitors',
      'Email alerts for verified price changes',
      '10 CSV exports per month',
      'Customize token usage and cache hit rates',
      'Multi-scenario cost simulation',
      'Monthly cost forecasting',
      'Monitor list management'
    ],
    sortOrder: 1
  },
  {
    name: 'Pro',
    description: 'Team edition · For AI SaaS startups, development teams and small businesses',
    amountCents: 5900,
    features: [
      'Includes all features from the Plus plan',
      'Unlimited saved cost calculation scenarios',
      'Compare up to 20 models simultaneously',
      'Up to 100 model price monitors',
      'Timely email alerts (after verification completes)',
      '100 CSV exports per month',
      'Bulk CSV import and export',
      'Multi-project cost budget management',
      'Advanced cost forecasting and analysis',
      'Up to 5 team members',
      'Shared team monitor lists',
      'Data API, 10,000 requests per month',
      'Team activity logs',
      'Priority email support'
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
    if (plan.amountCents === 0) continue;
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
    description: '免费体验 · 永久免费 · 适合普通开发者、正在寻找 AI 模型的用户',
    features: [
      '浏览全部公开供应商和模型目录',
      '查看已核实的当前价格',
      '基础模型价格比较（最多 3 个）',
      '基础成本计算器',
      '保存 2 个成本计算方案',
      '查看最近 30 天价格变化',
      '查看官方价格来源',
      '查看公开价格变化记录'
    ]
  },
  Plus: {
    name: '进阶版',
    description: '推荐套餐 · 适合独立开发者、AI 应用开发者、小型个人项目',
    features: [
      '包含 Free 全部功能',
      '保存最多 50 个成本计算方案',
      '同时比较最多 10 个模型',
      '查看完整价格历史',
      '最多 10 个模型价格监控',
      '已核实价格变化的邮件提醒',
      '每月 10 次 CSV 导出',
      '自定义 Token 用量和缓存命中率',
      '多场景成本模拟',
      '月度成本预测',
      '监控列表管理'
    ]
  },
  Pro: {
    name: '团队版',
    description: '团队版 · 适合 AI SaaS 创业团队、开发团队、小型企业',
    features: [
      '包含 Plus 全部功能',
      '保存无限成本计算方案',
      '同时比较最多 20 个模型',
      '最多 100 个模型价格监控',
      '及时邮件提醒（以核实完成为准）',
      '每月 100 次 CSV 导出',
      '批量 CSV 导入和导出',
      '多项目成本预算管理',
      '高级成本预测和分析',
      '最多 5 个团队成员',
      '团队共享监控列表',
      '数据 API，每月 10,000 次请求',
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

    const product = plan.amountCents === 0 ? undefined : products.find((item) => item.name === plan.name);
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
        trialDays: plan.amountCents === 0 ? 0 : price?.trialPeriodDays ?? 7,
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
