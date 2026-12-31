// 可翻译实体注册表：读取 helper、后台编辑器、覆盖率统计与导入导出共用。
// 新增可翻译实体只需在这里登记字段及值形态（text | list | html），无需改表结构。
export const TRANSLATABLE = {
  setting: { fields: { value: 'text' } },
  plan: { fields: { name: 'text', description: 'text', features: 'list' } },
  email_template: { fields: { subject: 'text', body: 'html' } }
} as const;

export type TranslatableEntityType = keyof typeof TRANSLATABLE;
export type TranslationFieldKind = 'text' | 'list' | 'html';

// settings 表中需要按语言展示的 key（英文值保留在 settings 表，其余语言存 translations）
export const TRANSLATABLE_SETTING_KEYS = [
  'siteName',
  'announcement',
  'homeTitle',
  'homeKeywords',
  'homeDescription'
] as const;

export type TranslatableSettingKey = (typeof TRANSLATABLE_SETTING_KEYS)[number];

export function translationFields(
  entityType: TranslatableEntityType
): Record<string, TranslationFieldKind> {
  return TRANSLATABLE[entityType].fields as Record<string, TranslationFieldKind>;
}

export function isTranslatableField(
  entityType: TranslatableEntityType,
  field: string
): boolean {
  return Object.prototype.hasOwnProperty.call(TRANSLATABLE[entityType].fields, field);
}

export function entityIdOf(id: string | number): string {
  return String(id);
}
