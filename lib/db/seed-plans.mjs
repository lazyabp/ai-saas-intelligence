import 'dotenv/config';
import postgres from 'postgres';
import Stripe from 'stripe';

/**
 * Aligns the plans table, plan translations and Stripe test prices with the
 * published Free / Base / Plus / Pro packaging. Idempotent.
 * Run: node lib/db/seed-plans.mjs
 */

const sql = postgres(process.env.POSTGRES_URL, { max: 1 });

const PLANS = [
  {
    name: 'Free',
    amountCents: 0,
    sortOrder: 0,
    description: 'For all developers · No credit card required',
    descriptionZh: '适合所有开发者 · 无需信用卡',
    nameZh: '免费版',
    features: [
      'Browse public provider and model database',
      'View currently verified prices',
      'Basic model price comparison',
      'Basic cost calculator',
      'Save up to 2 calculation scenarios',
      'View price changes from the last 30 days',
      'Show official price sources and verification times'
    ],
    featuresZh: [
      '浏览公开供应商和模型数据库',
      '查看当前已核实价格',
      '基础模型价格比较',
      '基础成本计算器',
      '每月最多保存 2 个计算方案',
      '查看最近 30 天价格变化',
      '显示官方价格来源和核实时间'
    ]
  },
  {
    name: 'Base',
    amountCents: 900,
    sortOrder: 1,
    description: 'For indie developers and personal projects',
    descriptionZh: '适合独立开发者和个人项目',
    nameZh: '基础版',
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
    featuresZh: [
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
  {
    name: 'Plus',
    amountCents: 2900,
    sortOrder: 2,
    description: 'For heavy developers and small AI SaaS',
    descriptionZh: '适合重度开发者和小型 AI SaaS',
    nameZh: '进阶版',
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
    featuresZh: [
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
  {
    name: 'Pro',
    amountCents: 7900,
    sortOrder: 3,
    description: 'For AI startup teams and small businesses',
    descriptionZh: '适合 AI 创业团队和小型企业',
    nameZh: '专业版',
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
    featuresZh: [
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
];

async function upsertPlanTranslation(entityId, field, value) {
  await sql`
    insert into translations (entity_type, entity_id, field, locale, value)
    values ('plan', ${String(entityId)}, ${field}, 'zh', ${sql.json(value)})
    on conflict (entity_type, entity_id, field, locale)
    do update set value = excluded.value, updated_at = now()
  `;
}

async function syncStripePlan(stripe, row, plan) {
  if (!stripe || plan.amountCents === 0) return row;
  let productId = row.stripe_product_id;
  if (!productId) {
    const product = await stripe.products.create({
      name: plan.name,
      description: plan.description
    });
    productId = product.id;
  } else {
    await stripe.products.update(productId, {
      name: plan.name,
      description: plan.description
    });
  }

  let priceId = row.stripe_price_id;
  let needsNewPrice = !priceId;
  if (priceId) {
    const existing = await stripe.prices.retrieve(priceId);
    needsNewPrice =
      existing.unit_amount !== plan.amountCents ||
      existing.currency !== 'usd' ||
      existing.recurring?.interval !== 'month';
    if (!needsNewPrice && existing.active === false) {
      await stripe.prices.update(priceId, { active: true });
    }
  }
  if (needsNewPrice) {
    const created = await stripe.prices.create({
      product: productId,
      unit_amount: plan.amountCents,
      currency: 'usd',
      recurring: { interval: 'month', trial_period_days: row.trial_days ?? 7 }
    });
    if (priceId && priceId !== created.id) {
      await stripe.prices.update(priceId, { active: false });
    }
    priceId = created.id;
  }
  return { ...row, stripe_product_id: productId, stripe_price_id: priceId };
}

async function main() {
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  const stripe = stripeKey ? new Stripe(stripeKey, { apiVersion: '2025-04-30.basil' }) : null;

  for (const plan of PLANS) {
    const [existing] = await sql`select * from plans where name = ${plan.name} limit 1`;
    let row = existing;
    if (!row) {
      const [created] = await sql`
        insert into plans (name, description, amount_cents, currency, interval, trial_days, features, sort_order, active)
        values (${plan.name}, ${plan.description}, ${plan.amountCents}, 'usd', 'month', 0, ${sql.json(plan.features)}, ${plan.sortOrder}, true)
        returning *
      `;
      row = created;
    }
    row = await syncStripePlan(stripe, row, plan);
    await sql`
      update plans set
        description = ${plan.description},
        amount_cents = ${plan.amountCents},
        currency = 'usd',
        interval = 'month',
        trial_days = ${plan.name === 'Free' ? 0 : row.trial_days ?? 7},
        features = ${sql.json(plan.features)},
        sort_order = ${plan.sortOrder},
        active = true,
        stripe_product_id = ${row.stripe_product_id},
        stripe_price_id = ${row.stripe_price_id},
        updated_at = now()
      where id = ${row.id}
    `;
    await upsertPlanTranslation(row.id, 'name', plan.nameZh);
    await upsertPlanTranslation(row.id, 'description', plan.descriptionZh);
    await upsertPlanTranslation(row.id, 'features', plan.featuresZh);
    console.log(`plan synced: ${plan.name} $${(plan.amountCents / 100).toFixed(0)} price=${row.stripe_price_id ?? 'none'}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await sql.end();
  });
