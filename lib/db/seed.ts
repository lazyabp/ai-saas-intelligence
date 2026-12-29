import { eq } from 'drizzle-orm';
import {
  getStripe,
  getStripePrices,
  getStripeProducts,
  hasStripeKey
} from '../payments/stripe';
import { db } from './drizzle';
import { plans, teamMembers, teams, users } from './schema';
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
      continue;
    }

    const product = products.find((item) => item.name === plan.name);
    const price = product
      ? prices.find((item) => item.productId === product.id)
      : undefined;

    await db.insert(plans).values({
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
    });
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
