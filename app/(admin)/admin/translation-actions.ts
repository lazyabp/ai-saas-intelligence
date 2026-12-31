'use server';

import { revalidatePath } from 'next/cache';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { emailTemplates, plans } from '@/lib/db/schema';
import { getUser } from '@/lib/db/queries';
import { getEnabledLocales } from '@/lib/i18n-registry';
import {
  TRANSLATABLE,
  TRANSLATABLE_SETTING_KEYS,
  isTranslatableField,
  translationFields,
  type TranslatableEntityType
} from '@/lib/i18n-entities';
import {
  isBlankTranslationValue,
  loadTranslationRows,
  writeTranslationValue
} from '@/lib/i18n-translations';
import {
  fieldMaxLength,
  isTranslatableEntityType,
  parseTranslationFormData,
  translationFormFieldsFor,
  validateTranslationEntity,
  writeEntityLocaleTranslations
} from '@/lib/i18n-admin';
import { parseTranslationImport, type TranslationRecord } from '@/lib/i18n-csv';

export type ActionState = {
  error?: string;
  success?: string;
  [key: string]: unknown;
};

async function requireAdminUser() {
  const admin = await getUser();
  if (!admin || admin.platformRole !== 'admin') return null;
  return admin;
}

function revalidateTranslationPaths() {
  revalidatePath('/admin/translations');
  revalidatePath('/admin/plans');
  revalidatePath('/admin/settings');
  revalidatePath('/admin/emails');
  revalidatePath('/');
  revalidatePath('/pricing');
}

/** 保存翻译中心弹框里单个实体的多语言字段（一次提交所有启用语言）。 */
export async function saveTranslationEntityAction(
  _prevState: ActionState,
  formData: FormData
): Promise<ActionState> {
  const admin = await requireAdminUser();
  if (!admin) return { error: 'Forbidden: administrator access required' };

  const entityTypeRaw = String(formData.get('entityType') ?? '').trim();
  const entityId = String(formData.get('entityId') ?? '').trim();
  if (!isTranslatableEntityType(entityTypeRaw)) {
    return { error: 'Unsupported entity type.' };
  }
  if (!entityId) return { error: 'Missing entity id.' };

  const existsError = await validateTranslationEntity(entityTypeRaw, entityId);
  if (existsError) return { error: existsError };

  const enabled = await getEnabledLocales();
  const defaultLocale = enabled.find((item) => item.isDefault)?.code ?? 'en';
  const translationLocales = enabled
    .map((item) => item.code)
    .filter((code) => code !== defaultLocale);
  const fields = translationFormFieldsFor(entityTypeRaw, entityId);
  const parsed = parseTranslationFormData(formData, fields, translationLocales);
  if (parsed.error) return { error: parsed.error };

  await db.transaction(async (tx) => {
    for (const locale of parsed.locales) {
      const values = parsed.values[locale] ?? {};
      const mapped: Record<string, unknown> = {};
      for (const spec of fields) {
        mapped[spec.field] = values[spec.name] ?? '';
      }
      await writeEntityLocaleTranslations({
        entityType: entityTypeRaw,
        entityId,
        locale,
        values: mapped,
        updatedBy: admin.id,
        executor: tx
      });
    }
  });

  revalidateTranslationPaths();
  return { success: 'Translations saved.' };
}

export type TranslationImportPreview = {
  total: number;
  inserts: number;
  updates: number;
  deletes: number;
  unchanged: number;
  errors: Array<{ row: string; message: string }>;
  sample: Array<{
    entityType: string;
    entityId: string;
    field: string;
    locale: string;
    action: string;
  }>;
};

export type TranslationImportState = ActionState & {
  preview?: TranslationImportPreview;
};

type EvaluatedRow = {
  entityType: TranslatableEntityType;
  entityId: string;
  field: string;
  locale: string;
  value: unknown;
  action: 'insert' | 'update' | 'delete' | 'unchanged';
};

function coerceListValue(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean);
      }
    } catch {
      // fall through to line splitting
    }
  }
  return trimmed
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

async function evaluateTranslationImport(text: string): Promise<{
  rows: EvaluatedRow[];
  errors: Array<{ row: string; message: string }>;
}> {
  const parsed = parseTranslationImport(text);
  const errors: Array<{ row: string; message: string }> = parsed.errors.map(
    (message) => ({ row: 'parse', message })
  );
  if (parsed.rows.length === 0) return { rows: [], errors };

  const enabled = await getEnabledLocales();
  const enabledCodes = new Set(enabled.map((item) => item.code));
  const [planRows, templateRows] = await Promise.all([
    db.select({ id: plans.id }).from(plans),
    db.select({ id: emailTemplates.id }).from(emailTemplates)
  ]);
  const entityIds: Record<'plan' | 'email_template', Set<string>> = {
    plan: new Set(planRows.map((row) => String(row.id))),
    email_template: new Set(templateRows.map((row) => String(row.id)))
  };
  const settingKeys = new Set<string>(TRANSLATABLE_SETTING_KEYS);

  // 现有翻译，用于区分新增/更新/删除/未变化
  const existing = new Map<string, unknown>();
  const entityTypes = Object.keys(TRANSLATABLE) as TranslatableEntityType[];
  for (const entityType of entityTypes) {
    const rows = await loadTranslationRows({ entityType });
    for (const row of rows) {
      existing.set(
        `${entityType}|${row.entityId}|${row.field}|${row.locale}`,
        row.value
      );
    }
  }

  const rows: EvaluatedRow[] = [];
  parsed.rows.forEach((record: TranslationRecord, index) => {
    const rowLabel = `row ${index + 1}`;
    if (!isTranslatableEntityType(record.entity_type)) {
      errors.push({
        row: rowLabel,
        message: `Unknown entity_type "${record.entity_type}".`
      });
      return;
    }
    const entityType = record.entity_type;
    const entityId = record.entity_id.trim();
    if (entityType === 'setting') {
      if (!settingKeys.has(entityId)) {
        errors.push({ row: rowLabel, message: `Unknown setting key: ${entityId}` });
        return;
      }
    } else if (!entityIds[entityType].has(entityId)) {
      errors.push({
        row: rowLabel,
        message: `${entityType} not found: ${entityId}`
      });
      return;
    }
    const field = record.field.trim();
    if (!isTranslatableField(entityType, field)) {
      errors.push({
        row: rowLabel,
        message: `Field "${field}" is not translatable for ${entityType}.`
      });
      return;
    }
    if (!enabledCodes.has(record.locale)) {
      errors.push({
        row: rowLabel,
        message: `Language "${record.locale}" is not enabled.`
      });
      return;
    }

    const kind = translationFields(entityType)[field];
    let value: unknown;
    if (kind === 'list') {
      value = coerceListValue(record.value);
    } else {
      if (Array.isArray(record.value)) {
        errors.push({
          row: rowLabel,
          message: `Field "${field}" expects a text value.`
        });
        return;
      }
      value =
        typeof record.value === 'string'
          ? record.value.trim()
          : String(record.value ?? '').trim();
      const max = fieldMaxLength(entityType, entityId, field);
      if (max !== undefined && typeof value === 'string' && value.length > max) {
        errors.push({
          row: rowLabel,
          message: `Value for "${field}" (${record.locale}) exceeds ${max} characters.`
        });
        return;
      }
    }

    const key = `${entityType}|${entityId}|${field}|${record.locale}`;
    const previous = existing.get(key);
    let action: EvaluatedRow['action'];
    if (isBlankTranslationValue(value)) {
      action = previous !== undefined ? 'delete' : 'unchanged';
    } else if (previous === undefined) {
      action = 'insert';
    } else if (JSON.stringify(previous) === JSON.stringify(value)) {
      action = 'unchanged';
    } else {
      action = 'update';
    }
    rows.push({
      entityType,
      entityId,
      field,
      locale: record.locale,
      value,
      action
    });
  });

  return { rows, errors };
}

function summarize(
  rows: EvaluatedRow[],
  errors: Array<{ row: string; message: string }>,
  total: number
): TranslationImportPreview {
  const counts = { insert: 0, update: 0, delete: 0, unchanged: 0 };
  for (const row of rows) counts[row.action] += 1;
  return {
    total,
    inserts: counts.insert,
    updates: counts.update,
    deletes: counts.delete,
    unchanged: counts.unchanged,
    errors,
    sample: rows.slice(0, 12).map((row) => ({
      entityType: row.entityType,
      entityId: row.entityId,
      field: row.field,
      locale: row.locale,
      action: row.action
    }))
  };
}

/** 解析并校验导入内容，返回按实体/动作的预览统计，不写库。 */
export async function previewTranslationImportAction(
  _prevState: TranslationImportState,
  formData: FormData
): Promise<TranslationImportState> {
  const admin = await requireAdminUser();
  if (!admin) return { error: 'Forbidden: administrator access required' };
  const text = String(formData.get('text') ?? '');
  if (!text.trim()) return { error: 'Import payload is empty.' };
  if (text.length > 2_000_000) return { error: 'Import payload is too large.' };

  const parsed = parseTranslationImport(text);
  const evaluated = await evaluateTranslationImport(text);
  return {
    preview: summarize(evaluated.rows, evaluated.errors, parsed.rows.length)
  };
}

/** 事务内写入导入的翻译（空值按删除处理），跳过未变化的行。 */
export async function applyTranslationImportAction(
  _prevState: TranslationImportState,
  formData: FormData
): Promise<TranslationImportState> {
  const admin = await requireAdminUser();
  if (!admin) return { error: 'Forbidden: administrator access required' };
  const text = String(formData.get('text') ?? '');
  if (!text.trim()) return { error: 'Import payload is empty.' };
  if (text.length > 2_000_000) return { error: 'Import payload is too large.' };

  const parsed = parseTranslationImport(text);
  const evaluated = await evaluateTranslationImport(text);
  const preview = summarize(evaluated.rows, evaluated.errors, parsed.rows.length);
  if (evaluated.rows.length === 0) {
    return { preview, error: 'No valid rows to import.' };
  }

  await db.transaction(async (tx) => {
    for (const row of evaluated.rows) {
      if (row.action === 'unchanged') continue;
      await writeTranslationValue({
        entityType: row.entityType,
        entityId: row.entityId,
        field: row.field,
        locale: row.locale,
        value: row.value,
        updatedBy: admin.id,
        executor: tx
      });
    }
  });

  revalidateTranslationPaths();
  return {
    preview,
    success: `Imported: ${preview.inserts} new, ${preview.updates} updated, ${preview.deletes} cleared.`
  };
}
