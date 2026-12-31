import type { TranslatableEntityType, TranslationFieldKind } from '@/lib/i18n-entities';

export type AdminTranslationField = {
  field: string;
  labelKey: string;
  kind: TranslationFieldKind;
  source: string | string[];
  max?: number;
};

export type AdminTranslationEntity = {
  entityType: TranslatableEntityType;
  entityId: string;
  label: string;
  secondary?: string;
  fields: AdminTranslationField[];
};

/** key = `${entityType}|${entityId}|${field}|${locale}` -> 原始 jsonb 值 */
export type AdminTranslationValues = Record<string, unknown>;

export function translationValueKey(
  entityType: string,
  entityId: string,
  field: string,
  locale: string
): string {
  return `${entityType}|${entityId}|${field}|${locale}`;
}

export function entitySourceMap(entity: AdminTranslationEntity): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  for (const field of entity.fields) {
    map[field.field] = field.source;
  }
  return map;
}
