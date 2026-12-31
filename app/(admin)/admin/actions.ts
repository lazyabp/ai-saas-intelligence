'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { plans, settings, teams, teamMembers, users } from '@/lib/db/schema';
import {
  deleteEntityTranslations,
  writeTranslationValue
} from '@/lib/i18n-translations';
import { TRANSLATABLE_SETTING_KEYS } from '@/lib/i18n-entities';
import { getEnabledLocales } from '@/lib/i18n-registry';
import {
  PLAN_TRANSLATION_FIELDS,
  SETTING_TRANSLATION_FIELDS,
  parseTranslationFormData,
  writeEntityLocaleTranslations
} from '@/lib/i18n-admin';
import { validatedActionWithAdmin } from '@/lib/auth/middleware';
import { getUser } from '@/lib/db/queries';
import { cancelStripeSubscription, createPlanInStripe, hasStripeKey, syncPlanInStripe, syncSubscriptionsFromStripe } from '@/lib/payments/stripe';

function revalidateAdmin() {
  revalidatePath('/admin');
  revalidatePath('/admin/plans');
  revalidatePath('/admin/users');
  revalidatePath('/admin/translations');
  revalidatePath('/pricing');
}

const planSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  name: z.string().min(1, 'Plan name is required').max(50),
  description: z.string().max(500).optional(),
  amountCents: z.coerce
    .number({ invalid_type_error: 'Price is required' })
    .int('Price must be a whole number of cents')
    .min(0),
  currency: z.string().length(3, 'Use a 3 letter currency code').default('usd'),
  interval: z.enum(['day', 'week', 'month', 'year']).default('month'),
  trialDays: z.coerce.number().int().min(0).max(365).default(7),
  features: z.string().default(''),
  sortOrder: z.coerce.number().int().default(0)
});

async function readPlanTranslations(formData: FormData) {
  const enabled = await getEnabledLocales();
  const defaultLocale = enabled.find((item) => item.isDefault)?.code ?? 'en';
  const translationLocales = enabled
    .map((item) => item.code)
    .filter((code) => code !== defaultLocale);
  const parsed = parseTranslationFormData(
    formData,
    PLAN_TRANSLATION_FIELDS,
    translationLocales
  );
  if (parsed.error) return { error: parsed.error as string };
  const byLocale: Record<
    string,
    { name: string; description: string; features: string[] }
  > = {};
  for (const locale of parsed.locales) {
    const values = parsed.values[locale] ?? {};
    byLocale[locale] = {
      name: typeof values.name === 'string' ? values.name : '',
      description: typeof values.description === 'string' ? values.description : '',
      features: Array.isArray(values.features) ? values.features : []
    };
  }
  return { byLocale, locales: parsed.locales };
}

async function writePlanTranslations(
  executor: Parameters<Parameters<typeof db.transaction>[0]>[0],
  planId: number,
  byLocale: Record<
    string,
    { name: string; description: string; features: string[] }
  >,
  locales: string[],
  updatedBy: number
) {
  for (const locale of locales) {
    const values = byLocale[locale];
    if (!values) continue;
    await writeEntityLocaleTranslations({
      entityType: 'plan',
      entityId: planId,
      locale,
      values: {
        name: values.name,
        description: values.description,
        features: values.features
      },
      updatedBy,
      executor
    });
  }
}

export const savePlan = validatedActionWithAdmin(
  planSchema,
  async (data, formData, admin) => {
    const splitLines = (value: string) =>
      value
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    const features = splitLines(data.features);

    const translationInput = await readPlanTranslations(formData);
    if ('error' in translationInput) {
      return { error: translationInput.error };
    }
    const { byLocale, locales } = translationInput;

    if (data.id) {
      const planId = data.id;
      // ─── UPDATE 模式 ───
      const [existing] = await db
        .select()
        .from(plans)
        .where(eq(plans.id, planId))
        .limit(1);

      if (!existing) {
        return { error: 'Plan not found.' };
      }

      let productId: string | null = existing.stripeProductId;
      let priceId: string | null = existing.stripePriceId;

      // 有 Stripe 配置就自动同步 Product + Price；否则只改 DB
      if (hasStripeKey()) {
        const synced = await syncPlanInStripe({
          productId: existing.stripeProductId,
          stripePriceId: existing.stripePriceId,
          name: data.name,
          description: data.description ?? null,
          amountCents: data.amountCents,
          currency: data.currency.toLowerCase(),
          interval: data.interval,
          trialDays: data.trialDays
        });
        productId = synced.productId;
        priceId = synced.priceId;
      }

      await db.transaction(async (tx) => {
        await tx
          .update(plans)
          .set({
            name: data.name,
            description: data.description ?? null,
            amountCents: data.amountCents,
            currency: data.currency.toLowerCase(),
            interval: data.interval,
            trialDays: data.trialDays,
            features,
            sortOrder: data.sortOrder,
            stripePriceId: priceId,
            stripeProductId: productId,
            updatedAt: new Date()
          })
          .where(eq(plans.id, planId));

        await writePlanTranslations(tx, planId, byLocale, locales, admin.id);
      });

      revalidateAdmin();
      return { success: `Plan "${data.name}" updated.` };
    }

    // ─── CREATE 模式 ───
    let productId: string | null = null;
    let priceId: string | null = null;

    if (hasStripeKey()) {
      const created = await createPlanInStripe({
        name: data.name,
        description: data.description ?? null,
        amountCents: data.amountCents,
        currency: data.currency.toLowerCase(),
        interval: data.interval,
        trialDays: data.trialDays
      });
      productId = created.productId;
      priceId = created.priceId;
    }

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(plans)
        .values({
          name: data.name,
          description: data.description ?? null,
          stripeProductId: productId,
          stripePriceId: priceId,
          amountCents: data.amountCents,
          currency: data.currency.toLowerCase(),
          interval: data.interval,
          trialDays: data.trialDays,
          features,
          sortOrder: data.sortOrder
        })
        .returning();

      await writePlanTranslations(tx, row.id, byLocale, locales, admin.id);
      return row;
    });

    revalidateAdmin();
    return { success: `Plan "${created.name}" created.` };
  }
);

const planIdSchema = z.object({
  id: z.coerce.number().int().positive('Plan id is required')
});

export const togglePlan = validatedActionWithAdmin(
  planIdSchema,
  async (data) => {
    const [plan] = await db
      .select({ id: plans.id, active: plans.active })
      .from(plans)
      .where(eq(plans.id, data.id))
      .limit(1);

    if (!plan) {
      return { error: 'Plan not found.' };
    }

    await db
      .update(plans)
      .set({ active: !plan.active, updatedAt: new Date() })
      .where(eq(plans.id, plan.id));

    revalidateAdmin();
    return { success: plan.active ? 'Plan disabled.' : 'Plan enabled.' };
  }
);

export const deletePlan = validatedActionWithAdmin(
  planIdSchema,
  async (data) => {
    // teams.plan_id 有外键，先解绑再删除，避免外键约束报错。
    await db.transaction(async (tx) => {
      await deleteEntityTranslations('plan', data.id, tx);
      await tx
        .update(teams)
        .set({ planId: null })
        .where(eq(teams.planId, data.id));
      await tx.delete(plans).where(eq(plans.id, data.id));
    });
    revalidateAdmin();
    return { success: 'Plan removed from this database. Stripe objects stay untouched.' };
  }
);

const userRoleSchema = z.object({
  userId: z.coerce.number().int().positive(),
  platformRole: z.enum(['user', 'admin'])
});

export const setUserPlatformRole = validatedActionWithAdmin(
  userRoleSchema,
  async (data, _formData, admin) => {
    if (data.userId === admin.id) {
      return { error: 'You cannot change your own platform role.' };
    }

    await db
      .update(users)
      .set({ platformRole: data.platformRole, updatedAt: new Date() })
      .where(eq(users.id, data.userId));

    revalidateAdmin();
    return { success: `Account updated to ${data.platformRole}.` };
  }
);

const userIdSchema = z.object({
  userId: z.coerce.number().int().positive()
});

export const deleteUser = validatedActionWithAdmin(
  userIdSchema,
  async (data, _formData, admin) => {
    if (data.userId === admin.id) {
      return { error: 'You cannot delete your own account from here.' };
    }

    // Soft delete, same shape as the self-service deleteAccount action.
    await db
      .update(users)
      .set({
        deletedAt: sql`CURRENT_TIMESTAMP`,
        email: sql`CONCAT(email, '-', id, '-deleted')`,
        updatedAt: new Date()
      })
      .where(eq(users.id, data.userId));

    revalidateAdmin();
    return { success: 'User deactivated.' };
  }
);

const settingsSchema = z.object({
  siteName: z.string().min(1, 'Site name is required').max(60),
  announcement: z.string().max(280).default(''),
  signupEnabled: z.enum(['true', 'false']).default('true'),
  homeTitle: z.string().min(1).max(120),
  homeKeywords: z.string().max(280).default(''),
  homeDescription: z.string().max(280).default('')
});

export const saveSettings = validatedActionWithAdmin(
  settingsSchema,
  async (data, formData, admin) => {
    const enabled = await getEnabledLocales();
    const defaultLocale = enabled.find((item) => item.isDefault)?.code ?? 'en';
    const translationLocales = enabled
      .map((item) => item.code)
      .filter((code) => code !== defaultLocale);
    const parsed = parseTranslationFormData(
      formData,
      SETTING_TRANSLATION_FIELDS,
      translationLocales
    );
    if (parsed.error) {
      return { error: parsed.error };
    }

    const baseValues: Record<string, unknown> = {
      siteName: data.siteName.trim(),
      announcement: data.announcement.trim(),
      signupEnabled: data.signupEnabled === 'true',
      homeTitle: data.homeTitle.trim(),
      homeKeywords: data.homeKeywords.trim(),
      homeDescription: data.homeDescription.trim()
    };

    await db.transaction(async (tx) => {
      for (const [key, value] of Object.entries(baseValues)) {
        await tx
          .insert(settings)
          .values({ key, value })
          .onConflictDoUpdate({
            target: settings.key,
            set: { value, updatedAt: new Date() }
          });
      }
      for (const locale of parsed.locales) {
        const localeValues = parsed.values[locale] ?? {};
        for (const key of TRANSLATABLE_SETTING_KEYS) {
          const raw = localeValues[key];
          await writeTranslationValue({
            entityType: 'setting',
            entityId: key,
            field: 'value',
            locale,
            value: typeof raw === 'string' ? raw : '',
            updatedBy: admin.id,
            executor: tx
          });
        }
      }
    });

    revalidatePath('/');
    revalidatePath('/admin/settings');
    revalidatePath('/admin/translations');
    return { success: 'Settings saved.' };
  }
);

export async function syncOrders(
  _prevState: { error?: string; success?: string },
  _formData: FormData
) {
  const admin = await getUser();
  if (!admin || admin.platformRole !== 'admin') {
    return { error: 'Forbidden: administrator access required' };
  }

  try {
    const synced = await syncSubscriptionsFromStripe();
    revalidatePath('/admin/orders');
    revalidatePath('/admin');
    return { success: `Synced ${synced} subscription(s) into team records.` };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : 'Sync failed.'
    };
  }
}

const teamIdSchema = z.object({
  teamId: z.coerce.number().int().positive('Team id is required')
});

export const deleteTeam = validatedActionWithAdmin(
  teamIdSchema,
  async (data) => {
    const [team] = await db
      .select({
        id: teams.id,
        stripeSubscriptionId: teams.stripeSubscriptionId
      })
      .from(teams)
      .where(eq(teams.id, data.teamId))
      .limit(1);

    if (!team) {
      return { error: 'Team not found.' };
    }

    // 先取消 Stripe 订阅，避免删除本地记录后留下孤儿订阅。
    // 取消失败时保留本地数据，方便管理员重试。
    try {
      await cancelStripeSubscription(team.stripeSubscriptionId);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { error: `Failed to cancel Stripe subscription: ${message}` };
    }

    await db.delete(teamMembers).where(eq(teamMembers.teamId, data.teamId));
    await db.delete(teams).where(eq(teams.id, data.teamId));

    revalidatePath('/admin/teams');
    revalidatePath('/admin');
    return { success: 'Team deleted.' };
  }
);
