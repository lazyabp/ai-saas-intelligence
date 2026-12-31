import 'server-only';
import { eq, ne, asc } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { locales as localesTable } from '@/lib/db/schema';
import { isLocaleCode } from '@/lib/i18n';
import { invalidateLocaleCache } from '@/lib/i18n-registry';

export type LocaleDirectionInput = 'ltr' | 'rtl';

export type LocaleAdminInput = {
  code: string;
  label: string;
  nativeLabel: string;
  direction: LocaleDirectionInput;
  enabled: boolean;
  isDefault: boolean;
  fallbackCode: string | null;
  sortOrder: number;
};

export type LocaleMutationResult = { error?: string; code?: string };

type LocaleFields = Omit<LocaleAdminInput, 'code'>;

function normalizeInput(
  input: LocaleFields
): { error?: string; fallbackCode: string | null } {
  if (!input.label.trim()) return { error: 'Display name is required.', fallbackCode: null };
  if (!input.nativeLabel.trim()) {
    return { error: 'Native name is required.', fallbackCode: null };
  }
  if (input.label.trim().length > 64 || input.nativeLabel.trim().length > 64) {
    return { error: 'Names must be at most 64 characters.', fallbackCode: null };
  }
  if (input.direction !== 'ltr' && input.direction !== 'rtl') {
    return { error: 'Invalid text direction.', fallbackCode: null };
  }
  if (!input.enabled && input.isDefault) {
    return { error: 'The default language must stay enabled.', fallbackCode: null };
  }
  const fallback = input.fallbackCode?.trim() || null;
  return { fallbackCode: fallback };
}

async function assertFallback(
  code: string,
  fallbackCode: string | null
): Promise<string | null> {
  if (!fallbackCode) return null;
  if (fallbackCode === code) {
    return 'Fallback language cannot be the language itself.';
  }
  const rows = await db
    .select({ code: localesTable.code })
    .from(localesTable)
    .where(eq(localesTable.code, fallbackCode))
    .limit(1);
  if (!rows[0]) return `Fallback language not found: ${fallbackCode}`;
  return null;
}

/** Create a locale registration (no DDL needed; takes effect after cache invalidation). */
export async function createLocale(input: LocaleAdminInput): Promise<LocaleMutationResult> {
  const code = input.code.trim();
  if (!isLocaleCode(code)) {
    return { error: 'Invalid language code. Use lowercase like ja or pt-BR without reserved prefixes.' };
  }
  const normalized = normalizeInput(input);
  if (normalized.error) return { error: normalized.error };

  const existing = await db
    .select({ code: localesTable.code })
    .from(localesTable)
    .where(eq(localesTable.code, code))
    .limit(1);
  if (existing[0]) return { error: `Language code already exists: ${code}` };

  const fallbackError = await assertFallback(code, normalized.fallbackCode);
  if (fallbackError) return { error: fallbackError };

  const now = new Date();
  await db.transaction(async (tx) => {
    if (input.isDefault) {
      await tx
        .update(localesTable)
        .set({ isDefault: false, updatedAt: now })
        .where(eq(localesTable.isDefault, true));
    }
    await tx.insert(localesTable).values({
      code,
      label: input.label.trim(),
      nativeLabel: input.nativeLabel.trim(),
      direction: input.direction,
      enabled: input.enabled,
      isDefault: input.isDefault,
      fallbackCode: normalized.fallbackCode,
      sortOrder: input.sortOrder,
      updatedAt: now
    });
  });
  invalidateLocaleCache();
  return { code };
}

/** Update an existing locale registration. The code (primary key) is immutable. */
export async function updateLocale(
  code: string,
  input: LocaleFields
): Promise<LocaleMutationResult> {
  const normalized = normalizeInput(input);
  if (normalized.error) return { error: normalized.error };

  const [existing] = await db
    .select()
    .from(localesTable)
    .where(eq(localesTable.code, code))
    .limit(1);
  if (!existing) return { error: `Language not found: ${code}` };
  if (existing.isDefault && !input.isDefault) {
    return { error: 'Set another language as default before clearing this one.' };
  }

  const fallbackError = await assertFallback(code, normalized.fallbackCode);
  if (fallbackError) return { error: fallbackError };

  const now = new Date();
  await db.transaction(async (tx) => {
    if (input.isDefault) {
      await tx
        .update(localesTable)
        .set({ isDefault: false, updatedAt: now })
        .where(ne(localesTable.code, code));
    }
    await tx
      .update(localesTable)
      .set({
        label: input.label.trim(),
        nativeLabel: input.nativeLabel.trim(),
        direction: input.direction,
        enabled: input.enabled,
        isDefault: input.isDefault,
        fallbackCode: normalized.fallbackCode,
        sortOrder: input.sortOrder,
        updatedAt: now
      })
      .where(eq(localesTable.code, code));
  });
  invalidateLocaleCache();
  return { code };
}

/** Ordered list of every registered locale (enabled or disabled) for admin pages. */
export async function listLocaleRows() {
  return db
    .select()
    .from(localesTable)
    .orderBy(asc(localesTable.sortOrder), asc(localesTable.code));
}
