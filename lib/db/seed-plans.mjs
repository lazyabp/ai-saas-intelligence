import 'dotenv/config';
import postgres from 'postgres';
import Stripe from 'stripe';

/**
 * Aligns the plans table, plan translations and Stripe test prices with the
 * published Free / Plus / Pro packaging. Idempotent. Legacy Base subscribers
 * are migrated to Plus and the Base plan is removed.
 * Run: node lib/db/seed-plans.mjs
 */

const sql = postgres(process.env.POSTGRES_URL, { max: 1 });

const PLANS = [
  {
    name: 'Free',
    amountCents: 0,
    sortOrder: 0,
    description: 'Free experience · Free forever · For everyday developers and anyone looking for AI models',
    descriptionZh: '免费体验 · 永久免费 · 适合普通开发者、正在寻找 AI 模型的用户',
    nameZh: '免费版',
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
    featuresZh: [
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
  {
    name: 'Plus',
    amountCents: 1900,
    sortOrder: 1,
    description: 'Recommended · For indie developers, AI app developers and small personal projects',
    descriptionZh: '推荐套餐 · 适合独立开发者、AI 应用开发者、小型个人项目',
    nameZh: '进阶版',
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
    featuresZh: [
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
  {
    name: 'Pro',
    amountCents: 5900,
    sortOrder: 2,
    description: 'Team edition · For AI SaaS startups, development teams and small businesses',
    descriptionZh: '团队版 · 适合 AI SaaS 创业团队、开发团队、小型企业',
    nameZh: '团队版',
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
    featuresZh: [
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

async function retireBasePlan(stripe, plusId) {
  const [base] = await sql`select * from plans where name = 'Base' limit 1`;
  if (!base) return;
  await sql`
    update teams set plan_id = ${plusId}, plan_name = 'Plus'
    where plan_id = ${base.id}
  `;
  await sql`
    update teams set plan_name = 'Plus'
    where plan_id is null and lower(coalesce(plan_name, '')) = 'base'
  `;
  await sql`
    delete from translations
    where entity_type = 'plan' and entity_id = ${String(base.id)}
  `;
  if (stripe) {
    try {
      if (base.stripe_price_id) {
        await stripe.prices.update(base.stripe_price_id, { active: false });
      }
      if (base.stripe_product_id) {
        await stripe.products.update(base.stripe_product_id, { active: false });
      }
    } catch (err) {
      console.warn(`stripe archive for Base failed: ${err.message}`);
    }
  }
  await sql`delete from plans where id = ${base.id}`;
  console.log(`legacy Base plan retired; teams migrated to Plus`);
}

async function main() {
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  const stripe = stripeKey ? new Stripe(stripeKey, { apiVersion: '2025-04-30.basil' }) : null;

  const synced = {};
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
    synced[plan.name] = row.id;
    console.log(`plan synced: ${plan.name} $${(plan.amountCents / 100).toFixed(0)} price=${row.stripe_price_id ?? 'none'}`);
  }

  await retireBasePlan(stripe, synced.Plus);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await sql.end();
  });
