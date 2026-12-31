'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getUser } from '@/lib/db/queries';
import { createLocale, updateLocale } from '@/lib/i18n-locale-admin';

export type LanguageActionState = { error?: string; success?: string };

function checkboxValue(value: unknown): boolean {
  return value === 'on' || value === 'true' || value === '1' || value === true;
}

const localeSchema = z.object({
  mode: z.enum(['create', 'edit']).default('create'),
  code: z.string().trim().min(2, 'Language code is required.').max(16),
  label: z.string().trim().min(1, 'Display name is required.').max(64),
  nativeLabel: z.string().trim().min(1, 'Native name is required.').max(64),
  direction: z.enum(['ltr', 'rtl']).default('ltr'),
  enabled: z.preprocess(checkboxValue, z.boolean()),
  isDefault: z.preprocess(checkboxValue, z.boolean()),
  fallbackCode: z.string().trim().max(16).optional().default(''),
  sortOrder: z.coerce.number().int().default(0)
});

export async function saveLocaleAction(
  _prevState: LanguageActionState,
  formData: FormData
): Promise<LanguageActionState> {
  const admin = await getUser();
  if (!admin || admin.platformRole !== 'admin') {
    return { error: 'Forbidden: administrator access required' };
  }
  const parsed = localeSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.errors[0].message };
  }
  const data = parsed.data;
  const payload = {
    label: data.label,
    nativeLabel: data.nativeLabel,
    direction: data.direction,
    enabled: data.enabled,
    isDefault: data.isDefault,
    fallbackCode: data.fallbackCode || null,
    sortOrder: data.sortOrder
  };
  const result =
    data.mode === 'edit'
      ? await updateLocale(data.code, payload)
      : await createLocale({ code: data.code, ...payload });
  if (result.error) return { error: result.error };

  revalidatePath('/admin/languages');
  revalidatePath('/admin/translations');
  revalidatePath('/admin/plans');
  revalidatePath('/admin/settings');
  revalidatePath('/admin/emails');
  revalidatePath('/', 'layout');
  return { success: 'Language saved.' };
}
