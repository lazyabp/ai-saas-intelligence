import 'server-only';
import type { Plan } from '@/lib/db/schema';
import type { Locale } from '@/lib/i18n';
import {
  loadTranslationRows,
  loadTranslations,
  translateEntityValue
} from '@/lib/i18n-translations';

export type LocalizedPlan = Omit<Plan, 'description' | 'features'> & {
  description: string | null;
  features: string[];
};

export type PlanTranslationFields = {
  name: string;
  description: string;
  features: string[];
};

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/**
 * Resolve plan copy from the translations table for a locale, falling back to
 * the English source columns (name/description/features) stored on `plans`.
 */
export async function localizePlans(
  plans: Plan[],
  locale: Locale
): Promise<LocalizedPlan[]> {
  if (plans.length === 0) return [];
  const translations = await loadTranslations({
    entityType: 'plan',
    entityIds: plans.map((plan) => plan.id),
    fields: ['name', 'description', 'features'],
    locale
  }).catch((error) => {
    console.error('[i18n] Failed to load plan translations:', error);
    return new Map<string, unknown>();
  });

  return plans.map((plan) => ({
    ...plan,
    name: translateEntityValue(
      translations,
      'plan',
      plan.id,
      'name',
      plan.name
    ) as string,
    description:
      plan.description === null
        ? (translateEntityValue(
            translations,
            'plan',
            plan.id,
            'description',
            null
          ) as string | null)
        : (translateEntityValue(
            translations,
            'plan',
            plan.id,
            'description',
            plan.description
          ) as string | null),
    features: translateEntityValue(
      translations,
      'plan',
      plan.id,
      'features',
      asStringArray(plan.features)
    ) as string[]
  }));
}

/**
 * Raw (non-fallback) plan translations per plan + locale for admin editing.
 * Key = `${planId}.${locale}`.
 */
export async function getPlanTranslationsByLocale(
  locales: string[]
): Promise<Record<string, PlanTranslationFields>> {
  const map: Record<string, PlanTranslationFields> = {};
  if (locales.length === 0) return map;
  const rows = await loadTranslationRows({
    entityType: 'plan',
    fields: ['name', 'description', 'features'],
    locales
  });
  for (const row of rows) {
    const key = `${row.entityId}.${row.locale}`;
    const entry =
      map[key] ?? (map[key] = { name: '', description: '', features: [] });
    if (row.field === 'features') {
      entry.features = asStringArray(row.value);
    } else if (row.field === 'name' && typeof row.value === 'string') {
      entry.name = row.value;
    } else if (row.field === 'description' && typeof row.value === 'string') {
      entry.description = row.value;
    }
  }
  return map;
}

export function getPlanTranslationFor(
  translations: Record<string, PlanTranslationFields>,
  planId: number,
  locale: string
): PlanTranslationFields {
  return (
    translations[`${planId}.${locale}`] ?? {
      name: '',
      description: '',
      features: []
    }
  );
}
