import 'server-only';
import { and, eq, inArray, type SQL } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { translations } from '@/lib/db/schema';
import { getFallbackChain } from '@/lib/i18n-registry';
import {
  entityIdOf,
  isTranslatableField,
  translationFields,
  type TranslatableEntityType,
  type TranslationFieldKind
} from '@/lib/i18n-entities';

type DbClient = typeof db;
type DbTx = Parameters<Parameters<DbClient['transaction']>[0]>[0];
export type TranslationExecutor = DbClient | DbTx;
type Executor = TranslationExecutor;

/** 已按语言回退链解析的翻译表：key = `${entityId}.${field}` */
export type TranslationMap = Map<string, unknown>;

export type TranslationRow = {
  entityId: string;
  field: string;
  locale: string;
  value: unknown;
};

function exec(executor?: Executor): DbClient {
  return (executor ?? db) as DbClient;
}

/** 批量读取原始翻译行（不做回退），供读取 helper 与后台编辑使用。 */
export async function loadTranslationRows(input: {
  entityType: TranslatableEntityType;
  entityIds?: Array<string | number>;
  fields?: string[];
  locales?: string[];
  executor?: Executor;
}): Promise<TranslationRow[]> {
  const { entityType, entityIds, fields, locales, executor } = input;
  if (entityIds && entityIds.length === 0) return [];
  if (locales && locales.length === 0) return [];
  const conditions: SQL[] = [eq(translations.entityType, entityType)];
  if (entityIds) {
    conditions.push(inArray(translations.entityId, entityIds.map(entityIdOf)));
  }
  if (fields && fields.length > 0) {
    conditions.push(inArray(translations.field, fields));
  }
  if (locales && locales.length > 0) {
    conditions.push(inArray(translations.locale, locales));
  }
  return exec(executor)
    .select({
      entityId: translations.entityId,
      field: translations.field,
      locale: translations.locale,
      value: translations.value
    })
    .from(translations)
    .where(and(...conditions));
}

/**
 * 批量读取并解析回退链后的翻译值。
 * 传入 locale 时使用 locales 表定义的 fallback 链（当前语言 → fallback → 默认语言 → en）；
 * 也可显式传 locales 覆盖（按优先级从高到低）。
 */
export async function loadTranslations(input: {
  entityType: TranslatableEntityType;
  entityIds?: Array<string | number>;
  fields?: string[];
  locale?: string;
  locales?: string[];
  executor?: Executor;
}): Promise<TranslationMap> {
  const chain = input.locales ?? (input.locale ? await getFallbackChain(input.locale) : []);
  const rows = await loadTranslationRows({ ...input, locales: chain });
  const map: TranslationMap = new Map();
  // 低优先级先写入，高优先级覆盖
  for (const loc of [...chain].reverse()) {
    for (const row of rows) {
      if (row.locale === loc) {
        map.set(`${row.entityId}.${row.field}`, row.value);
      }
    }
  }
  return map;
}

function acceptsValue(kind: TranslationFieldKind, value: unknown): boolean {
  if (kind === 'list') {
    return (
      Array.isArray(value) &&
      value.some((item) => typeof item === 'string' && item.trim() !== '')
    );
  }
  return typeof value === 'string' && value.trim() !== '';
}

/** 单值回退：翻译值（非空）→ 源语言值。 */
export function resolveTranslationValue(
  map: TranslationMap,
  entityId: string | number,
  field: string,
  sourceValue: unknown,
  kind: TranslationFieldKind = 'text'
): unknown {
  const key = `${entityIdOf(entityId)}.${field}`;
  if (!map.has(key)) return sourceValue;
  const candidate = map.get(key);
  if (!acceptsValue(kind, candidate)) return sourceValue;
  if (kind === 'list') {
    return (candidate as unknown[]).filter(
      (item): item is string => typeof item === 'string'
    );
  }
  return candidate;
}

export function translateEntityValue(
  map: TranslationMap,
  entityType: TranslatableEntityType,
  entityId: string | number,
  field: string,
  sourceValue: unknown
): unknown {
  const kind = translationFields(entityType)[field] ?? 'text';
  return resolveTranslationValue(map, entityId, field, sourceValue, kind);
}

function assertField(entityType: TranslatableEntityType, field: string) {
  if (!isTranslatableField(entityType, field)) {
    throw new Error(`Field "${field}" is not translatable for entity "${entityType}"`);
  }
}

export async function upsertTranslation(input: {
  entityType: TranslatableEntityType;
  entityId: string | number;
  field: string;
  locale: string;
  value: unknown;
  updatedBy?: number | null;
  executor?: Executor;
}): Promise<void> {
  const { entityType, entityId, field, locale, value, updatedBy, executor } = input;
  assertField(entityType, field);
  const now = new Date();
  await exec(executor)
    .insert(translations)
    .values({
      entityType,
      entityId: entityIdOf(entityId),
      field,
      locale,
      value,
      updatedAt: now,
      updatedBy: updatedBy ?? null
    })
    .onConflictDoUpdate({
      target: [
        translations.entityType,
        translations.entityId,
        translations.field,
        translations.locale
      ],
      set: { value, updatedAt: now, updatedBy: updatedBy ?? null }
    });
}

export async function deleteTranslation(input: {
  entityType: TranslatableEntityType;
  entityId: string | number;
  field?: string;
  locale: string;
  executor?: Executor;
}): Promise<void> {
  const conditions: SQL[] = [
    eq(translations.entityType, input.entityType),
    eq(translations.entityId, entityIdOf(input.entityId)),
    eq(translations.locale, input.locale)
  ];
  if (input.field) conditions.push(eq(translations.field, input.field));
  await exec(input.executor).delete(translations).where(and(...conditions));
}

export async function deleteEntityTranslations(
  entityType: TranslatableEntityType,
  entityId: string | number,
  executor?: Executor
): Promise<void> {
  await exec(executor)
    .delete(translations)
    .where(
      and(
        eq(translations.entityType, entityType),
        eq(translations.entityId, entityIdOf(entityId))
      )
    );
}

export function isBlankTranslationValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) {
    return value.filter((item) => typeof item === 'string' && item.trim() !== '').length === 0;
  }
  return false;
}

/** 写入单个翻译值：空值删除记录（读取时回退源语言），否则 upsert。 */
export async function writeTranslationValue(input: {
  entityType: TranslatableEntityType;
  entityId: string | number;
  field: string;
  locale: string;
  value: unknown;
  updatedBy?: number | null;
  executor?: Executor;
}): Promise<void> {
  const { value, ...rest } = input;
  if (isBlankTranslationValue(value)) {
    await deleteTranslation(rest);
  } else {
    await upsertTranslation({ ...rest, value });
  }
}
