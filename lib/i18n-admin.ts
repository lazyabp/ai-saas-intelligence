import 'server-only';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { emailTemplates, plans } from '@/lib/db/schema';
import {
  TRANSLATABLE,
  TRANSLATABLE_SETTING_KEYS,
  isTranslatableField,
  translationFields,
  type TranslatableEntityType,
  type TranslatableSettingKey,
  type TranslationFieldKind
} from '@/lib/i18n-entities';
import {
  loadTranslationRows,
  writeTranslationValue,
  type TranslationExecutor
} from '@/lib/i18n-translations';
import {
  translationValueKey,
  type AdminTranslationValues
} from '@/lib/i18n-admin-types';

export type TranslationFormField = {
  /** FormData 字段名后缀：tr.<locale>.<name> */
  name: string;
  /** translations.field */
  field: string;
  kind: TranslationFieldKind;
  max?: number;
};

export const SETTING_MAX_LENGTHS: Record<TranslatableSettingKey, number> = {
  siteName: 60,
  announcement: 280,
  homeTitle: 120,
  homeKeywords: 280,
  homeDescription: 280
};

export const SETTING_TRANSLATION_FIELDS: TranslationFormField[] = [
  { name: 'siteName', field: 'value', kind: 'text', max: 60 },
  { name: 'announcement', field: 'value', kind: 'text', max: 280 },
  { name: 'homeTitle', field: 'value', kind: 'text', max: 120 },
  { name: 'homeKeywords', field: 'value', kind: 'text', max: 280 },
  { name: 'homeDescription', field: 'value', kind: 'text', max: 280 }
];

export const PLAN_TRANSLATION_FIELDS: TranslationFormField[] = [
  { name: 'name', field: 'name', kind: 'text', max: 50 },
  { name: 'description', field: 'description', kind: 'text', max: 500 },
  { name: 'features', field: 'features', kind: 'list' }
];

export const EMAIL_TEMPLATE_TRANSLATION_FIELDS: TranslationFormField[] = [
  { name: 'subject', field: 'subject', kind: 'text', max: 255 },
  { name: 'body', field: 'body', kind: 'html' }
];

export function isTranslatableEntityType(value: string): value is TranslatableEntityType {
  return Object.prototype.hasOwnProperty.call(TRANSLATABLE, value);
}

export function fieldMaxLength(
  entityType: TranslatableEntityType,
  entityId: string,
  field: string
): number | undefined {
  if (entityType === 'setting' && field === 'value') {
    return SETTING_MAX_LENGTHS[entityId as TranslatableSettingKey] ?? 280;
  }
  if (entityType === 'plan') {
    if (field === 'name') return 50;
    if (field === 'description') return 500;
    return undefined;
  }
  if (entityType === 'email_template') {
    if (field === 'subject') return 255;
    return undefined;
  }
  return undefined;
}

export type ParsedTranslations = {
  locales: string[];
  values: Record<string, Record<string, string | string[]>>;
  error?: string;
};

/**
 * 从 FormData 动态读取所有启用语言的翻译字段（tr.<locale>.<name>）。
 * 只接受 allowedLocales 中的语言，空白文本按"缺失"处理（写入时删除记录）。
 */
export function parseTranslationFormData(
  formData: FormData,
  fields: TranslationFormField[],
  allowedLocales: string[]
): ParsedTranslations {
  const seen = new Set<string>();
  for (const key of formData.keys()) {
    if (!key.startsWith('tr.')) continue;
    const parts = key.split('.');
    if (parts.length < 3) continue;
    const locale = parts[1];
    if (allowedLocales.includes(locale)) seen.add(locale);
  }
  const locales = allowedLocales.filter((code) => seen.has(code));
  const values: Record<string, Record<string, string | string[]>> = {};
  for (const locale of locales) {
    const localeValues: Record<string, string | string[]> = {};
    for (const field of fields) {
      const raw = formData.get(`tr.${locale}.${field.name}`);
      const text = typeof raw === 'string' ? raw : '';
      if (field.kind === 'list') {
        localeValues[field.name] = text
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean);
        continue;
      }
      const trimmed = text.trim();
      if (field.max !== undefined && trimmed.length > field.max) {
        return {
          locales,
          values,
          error: `${field.name} (${locale}) exceeds ${field.max} characters.`
        };
      }
      localeValues[field.name] = trimmed;
    }
    values[locale] = localeValues;
  }
  return { locales, values };
}

/** 写入某实体在某语言下的多个字段翻译（空值由 writeTranslationValue 删除）。 */
export async function writeEntityLocaleTranslations(input: {
  entityType: TranslatableEntityType;
  entityId: string | number;
  locale: string;
  values: Record<string, unknown>;
  updatedBy?: number | null;
  executor?: TranslationExecutor;
}): Promise<void> {
  for (const [field, value] of Object.entries(input.values)) {
    if (!isTranslatableField(input.entityType, field)) continue;
    await writeTranslationValue({
      entityType: input.entityType,
      entityId: input.entityId,
      field,
      locale: input.locale,
      value,
      updatedBy: input.updatedBy ?? null,
      executor: input.executor
    });
  }
}

/** 批量校验实体是否存在，返回错误文案或 null。 */
export async function validateTranslationEntity(
  entityType: TranslatableEntityType,
  entityId: string
): Promise<string | null> {
  switch (entityType) {
    case 'setting':
      return (TRANSLATABLE_SETTING_KEYS as readonly string[]).includes(entityId)
        ? null
        : `Unknown setting key: ${entityId}`;
    case 'plan': {
      const id = Number(entityId);
      if (!Number.isInteger(id) || id <= 0) return `Invalid plan id: ${entityId}`;
      const [row] = await db
        .select({ id: plans.id })
        .from(plans)
        .where(eq(plans.id, id))
        .limit(1);
      return row ? null : `Plan not found: ${entityId}`;
    }
    case 'email_template': {
      const id = Number(entityId);
      if (!Number.isInteger(id) || id <= 0) {
        return `Invalid email template id: ${entityId}`;
      }
      const [row] = await db
        .select({ id: emailTemplates.id })
        .from(emailTemplates)
        .where(eq(emailTemplates.id, id))
        .limit(1);
      return row ? null : `Email template not found: ${entityId}`;
    }
    default:
      return `Unknown entity type: ${String(entityType)}`;
  }
}

/** 后台翻译表单动态字段规格（用于翻译中心实体弹框）。 */
export function translationFormFieldsFor(
  entityType: TranslatableEntityType,
  entityId: string
): TranslationFormField[] {
  return Object.entries(translationFields(entityType)).map(([field, kind]) => ({
    name: field,
    field,
    kind,
    max: fieldMaxLength(entityType, entityId, field)
  }));
}

/** 读取指定实体类型 + 语言集合的原始翻译值，key 见 translationValueKey。 */
export async function loadAdminTranslationValues(
  entityTypes: TranslatableEntityType[],
  locales: string[]
): Promise<AdminTranslationValues> {
  const values: AdminTranslationValues = {};
  if (locales.length === 0) return values;
  for (const entityType of entityTypes) {
    const rows = await loadTranslationRows({ entityType, locales });
    for (const row of rows) {
      values[translationValueKey(entityType, row.entityId, row.field, row.locale)] =
        row.value;
    }
  }
  return values;
}
