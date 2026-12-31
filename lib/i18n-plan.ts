import 'server-only';
import type { Plan } from '@/lib/db/schema';
import type { Locale } from '@/lib/i18n';
import {
  loadTranslations,
  translateEntityValue,
  type TranslationMap
} from '@/lib/i18n-translations';

export type LocalizedPlan = Omit<Plan, 'description' | 'features'> & {
  description: string | null;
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

/** Raw translations for a locale (no fallback), e.g. for admin forms. */
export async function loadPlanTranslations(locale: Locale): Promise<TranslationMap> {
  return loadTranslations({
    entityType: 'plan',
    fields: ['name', 'description', 'features'],
    locales: [locale]
  });
}

export function getPlanTranslationFields(
  translations: TranslationMap,
  planId: number
): { nameZh: string | null; descriptionZh: string | null; featuresZh: string[] } {
  const text = (field: string): string | null => {
    const value = translations.get(`${planId}.${field}`);
    return typeof value === 'string' && value.trim() ? value : null;
  };
  const featuresRaw = translations.get(`${planId}.features`);
  const features = Array.isArray(featuresRaw)
    ? featuresRaw.filter((item): item is string => typeof item === 'string')
    : [];
  return {
    nameZh: text('name'),
    descriptionZh: text('description'),
    featuresZh: features
  };
}
