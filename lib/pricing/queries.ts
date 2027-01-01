import 'server-only';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, isNull, gt, lte, or, type SQL } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import {
  aiModels,
  aiPriceConditions,
  aiPriceVersions,
  aiSuppliers
} from '@/lib/db/intelligence-schema';
import type { AiPriceVersion } from '@/lib/db/intelligence-schema';
import { PUBLIC_VERIFICATION_STATUSES } from '@/lib/intelligence/validation';
import type { Page } from '@/lib/intelligence/queries';
import { Decimal } from './decimal';
import type { PricingCondition } from './conditions';
import type { PriceRate, RateType } from './domain';
import type { z } from 'zod';
import type { priceQuerySchema } from './validation';

export type PriceQuery = z.infer<typeof priceQuerySchema>;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

export function mapPriceRate(
  row: AiPriceVersion,
  conditions: PricingCondition[]
): PriceRate {
  return {
    priceVersionId: row.id,
    parentVersionId: row.parentVersionId,
    versionNumber: row.versionNumber,
    modelId: row.modelId,
    supplierId: row.supplierId,
    rateType: row.rateType as RateType,
    amount: Decimal.from(row.amount).toString(),
    currency: row.currency,
    billingUnit: row.billingUnit,
    unitQuantity: Decimal.from(row.unitQuantity).toString(),
    conditions,
    conditionsDigest: row.conditionsDigest,
    effectiveFrom: row.effectiveFrom.toISOString(),
    effectiveTo: row.effectiveTo ? row.effectiveTo.toISOString() : null,
    verifiedAt: row.verifiedAt.toISOString(),
    verificationStatus: row.verificationStatus,
    publicationStatus: row.publicationStatus,
    confidence: row.confidence,
    sourceId: row.sourceId,
    sourceUrl: row.sourceUrl,
    reviewerUserId: row.reviewerUserId,
    changeReason: row.changeReason
  };
}

export async function attachConditions(rows: AiPriceVersion[]): Promise<PriceRate[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const condRows = await db
    .select()
    .from(aiPriceConditions)
    .where(inArray(aiPriceConditions.priceId, ids))
    .orderBy(asc(aiPriceConditions.id));
  const byPrice = new Map<number, PricingCondition[]>();
  for (const c of condRows) {
    const list = byPrice.get(c.priceId) ?? [];
    list.push({
      key: c.conditionKey,
      value: c.conditionValue as PricingCondition['value'],
      valueType: c.valueType as PricingCondition['valueType'],
      comparison: c.comparison as PricingCondition['comparison'],
      group: c.conditionGroup
    });
    byPrice.set(c.priceId, list);
  }
  return rows.map((r) => mapPriceRate(r, byPrice.get(r.id) ?? []));
}

export async function getConditionsForPrice(priceId: number): Promise<PricingCondition[]> {
  const rows = await db
    .select()
    .from(aiPriceConditions)
    .where(eq(aiPriceConditions.priceId, priceId))
    .orderBy(asc(aiPriceConditions.id));
  return rows.map((c) => ({
    key: c.conditionKey,
    value: c.conditionValue as PricingCondition['value'],
    valueType: c.valueType as PricingCondition['valueType'],
    comparison: c.comparison as PricingCondition['comparison'],
    group: c.conditionGroup
  }));
}

function buildFilters(query: PriceQuery, publicOnly: boolean, since?: Date | null): SQL[] {
  const filters: SQL[] = [];
  if (since) filters.push(gte(aiPriceVersions.effectiveFrom, since));
  if (publicOnly) {
    filters.push(
      eq(aiPriceVersions.publicationStatus, 'published'),
      eq(aiPriceVersions.verificationStatus, 'verified'),
      inArray(aiModels.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES]),
      inArray(aiSuppliers.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES])
    );
  } else {
    if (query.publicationStatus) {
      filters.push(eq(aiPriceVersions.publicationStatus, query.publicationStatus));
    }
    if (query.verificationStatus) {
      filters.push(eq(aiPriceVersions.verificationStatus, query.verificationStatus));
    }
  }
  if (query.modelSlug) filters.push(eq(aiModels.slug, query.modelSlug));
  if (query.rateType) filters.push(eq(aiPriceVersions.rateType, query.rateType));
  if (query.currency) filters.push(eq(aiPriceVersions.currency, query.currency));
  if (query.q) {
    const pattern = `%${escapeLike(query.q)}%`;
    const search = or(
      ilike(aiModels.modelName, pattern),
      ilike(aiModels.modelId, pattern),
      ilike(aiModels.slug, pattern),
      ilike(aiPriceVersions.sourceUrl, pattern)
    );
    if (search) filters.push(search);
  }
  if (query.at) {
    const at = new Date(query.at);
    filters.push(lte(aiPriceVersions.effectiveFrom, at));
    filters.push(
      or(
        isNull(aiPriceVersions.effectiveTo),
        gt(aiPriceVersions.effectiveTo, at)
      )!
    );
  } else if (!query.includeHistory) {
    filters.push(isNull(aiPriceVersions.effectiveTo));
  }
  return filters;
}

export async function listPrices(
  query: PriceQuery,
  options: { publicOnly: boolean; since?: Date | null }
): Promise<Page<PriceRate>> {
  const filters = buildFilters(query, options.publicOnly, options.since);
  const where = filters.length > 0 ? and(...filters) : undefined;
  const offset = (query.page - 1) * query.pageSize;

  const [rows, totalRow] = await Promise.all([
    db
      .select({ price: aiPriceVersions })
      .from(aiPriceVersions)
      .innerJoin(aiModels, eq(aiModels.id, aiPriceVersions.modelId))
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceVersions.supplierId))
      .where(where)
      .orderBy(desc(aiPriceVersions.effectiveFrom), desc(aiPriceVersions.id))
      .limit(query.pageSize)
      .offset(offset),
    db
      .select({ value: count() })
      .from(aiPriceVersions)
      .innerJoin(aiModels, eq(aiModels.id, aiPriceVersions.modelId))
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceVersions.supplierId))
      .where(where)
  ]);

  const prices = await attachConditions(rows.map((r) => r.price));
  const total = totalRow[0].value;
  return {
    rows: prices,
    total,
    page: query.page,
    pageSize: query.pageSize,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize))
  };
}

export async function getPriceById(id: number): Promise<PriceRate | null> {
  const [row] = await db
    .select()
    .from(aiPriceVersions)
    .where(eq(aiPriceVersions.id, id))
    .limit(1);
  if (!row) return null;
  const conditions = await getConditionsForPrice(row.id);
  return mapPriceRate(row, conditions);
}

export async function listPriceHistory(
  modelId: number,
  options: { rateType?: RateType; conditionsDigest?: string } = {}
): Promise<{ current: PriceRate[]; history: PriceRate[]; all: PriceRate[] }> {
  const filters: SQL[] = [eq(aiPriceVersions.modelId, modelId)];
  if (options.rateType) filters.push(eq(aiPriceVersions.rateType, options.rateType));
  if (options.conditionsDigest !== undefined) {
    filters.push(eq(aiPriceVersions.conditionsDigest, options.conditionsDigest));
  }
  const rows = await db
    .select()
    .from(aiPriceVersions)
    .where(and(...filters))
    .orderBy(desc(aiPriceVersions.versionNumber), desc(aiPriceVersions.id));
  const all = await attachConditions(rows);
  return {
    current: all.filter((r) => r.effectiveTo === null),
    history: all.filter((r) => r.effectiveTo !== null),
    all
  };
}

// Public price rows enriched with model/supplier labels for dense data tables.
export async function getPublicPriceRows(options: {
  modelId?: number;
  supplierId?: number;
  limit?: number;
  since?: Date | null;
} = {}): Promise<
  (PriceRate & { modelSlug: string; modelName: string; supplierName: string })[]
> {
  const filters: SQL[] = [
    eq(aiPriceVersions.publicationStatus, 'published'),
    eq(aiPriceVersions.verificationStatus, 'verified'),
    inArray(aiModels.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES]),
    inArray(aiSuppliers.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES])
  ];
  if (options.since) {
    filters.push(
      or(isNull(aiPriceVersions.effectiveTo), gte(aiPriceVersions.effectiveFrom, options.since))!
    );
  }
  if (options.modelId) filters.push(eq(aiPriceVersions.modelId, options.modelId));
  if (options.supplierId) filters.push(eq(aiPriceVersions.supplierId, options.supplierId));

  const rows = await db
    .select({
      price: aiPriceVersions,
      modelSlug: aiModels.slug,
      modelName: aiModels.modelName,
      supplierName: aiSuppliers.name
    })
    .from(aiPriceVersions)
    .innerJoin(aiModels, eq(aiModels.id, aiPriceVersions.modelId))
    .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceVersions.supplierId))
    .where(and(...filters))
    .orderBy(desc(aiPriceVersions.effectiveFrom), desc(aiPriceVersions.id))
    .limit(options.limit ?? 50);

  const prices = await attachConditions(rows.map((r) => r.price));
  return rows.map((r, idx) => ({
    ...prices[idx],
    modelSlug: r.modelSlug,
    modelName: r.modelName,
    supplierName: r.supplierName
  }));
}

export async function getModelRateSetsForCalculation(
  modelSlugs: readonly string[],
  options: { at?: string } = {}
): Promise<
  {
    modelSlug: string;
    modelName: string;
    providerSlug: string;
    providerName: string;
    rates: PriceRate[];
  }[]
> {
  if (modelSlugs.length === 0) return [];
  const filters: SQL[] = [
    inArray(aiModels.slug, [...modelSlugs]),
    eq(aiPriceVersions.publicationStatus, 'published'),
    eq(aiPriceVersions.verificationStatus, 'verified'),
    inArray(aiModels.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES]),
    inArray(aiSuppliers.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES])
  ];
  if (options.at) {
    const at = new Date(options.at);
    filters.push(lte(aiPriceVersions.effectiveFrom, at));
    filters.push(
      or(isNull(aiPriceVersions.effectiveTo), gt(aiPriceVersions.effectiveTo, at))!
    );
  } else {
    filters.push(isNull(aiPriceVersions.effectiveTo));
  }

  const rows = await db
    .select({
      price: aiPriceVersions,
      modelSlug: aiModels.slug,
      modelName: aiModels.modelName,
      providerSlug: aiSuppliers.slug,
      providerName: aiSuppliers.name
    })
    .from(aiPriceVersions)
    .innerJoin(aiModels, eq(aiModels.id, aiPriceVersions.modelId))
    .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceVersions.supplierId))
    .where(and(...filters))
    .orderBy(asc(aiPriceVersions.id));

  const prices = await attachConditions(rows.map((r) => r.price));
  const bySlug = new Map<string, ReturnType<typeof mapPriceRate>[]>();
  const meta = new Map<string, { modelName: string; providerSlug: string; providerName: string }>();
  rows.forEach((row, idx) => {
    const list = bySlug.get(row.modelSlug) ?? [];
    list.push(prices[idx]);
    bySlug.set(row.modelSlug, list);
    meta.set(row.modelSlug, {
      modelName: row.modelName,
      providerSlug: row.providerSlug,
      providerName: row.providerName
    });
  });

  // Include public models with zero matching prices so calculator can report MISSING_PRICE.
  const publicModels = await db
    .select({
      modelSlug: aiModels.slug,
      modelName: aiModels.modelName,
      providerSlug: aiSuppliers.slug,
      providerName: aiSuppliers.name
    })
    .from(aiModels)
    .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiModels.supplierId))
    .where(
      and(
        inArray(aiModels.slug, [...modelSlugs]),
        inArray(aiModels.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES]),
        inArray(aiSuppliers.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES])
      )
    );

  const result = new Map<string, {
    modelSlug: string;
    modelName: string;
    providerSlug: string;
    providerName: string;
    rates: PriceRate[];
  }>();
  for (const m of publicModels) {
    result.set(m.modelSlug, {
      modelSlug: m.modelSlug,
      modelName: m.modelName,
      providerSlug: m.providerSlug,
      providerName: m.providerName,
      rates: bySlug.get(m.modelSlug) ?? []
    });
  }
  for (const [slug, info] of meta) {
    if (!result.has(slug)) {
      result.set(slug, { modelSlug: slug, ...info, rates: bySlug.get(slug) ?? [] });
    }
  }
  return modelSlugs
    .map((slug) => result.get(slug))
    .filter((x): x is NonNullable<typeof x> => x !== undefined);
}

export type ChangeRow = {
  priceVersionId: number;
  modelId: number;
  modelSlug: string | null;
  modelName: string | null;
  rateType: string;
  versionNumber: number;
  amount: string;
  currency: string;
  unitQuantity: string;
  billingUnit: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  verifiedAt: string;
  conditions: PricingCondition[];
  sourceUrl: string;
  parentAmount: string | null;
  parentCurrency: string | null;
  delta: string | null;
};

export async function listChangeRows(
  query: PriceQuery,
  options: { publicOnly: boolean; since?: Date | null }
): Promise<{
  rows: ChangeRow[];
  total: number;
  currentTotal: number;
  closedTotal: number;
  page: number;
  pageSize: number;
  totalPages: number;
}> {
  const normalizedQuery = { ...query, includeHistory: true };
  const page = await listPrices(normalizedQuery, options);
  const filters = buildFilters(normalizedQuery, options.publicOnly, options.since);
  const baseWhere = filters.length > 0 ? and(...filters) : undefined;
  const [currentRow, closedRow] = await Promise.all([
    db
      .select({ value: count() })
      .from(aiPriceVersions)
      .innerJoin(aiModels, eq(aiModels.id, aiPriceVersions.modelId))
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceVersions.supplierId))
      .where(and(baseWhere, isNull(aiPriceVersions.effectiveTo))),
    db
      .select({ value: count() })
      .from(aiPriceVersions)
      .innerJoin(aiModels, eq(aiModels.id, aiPriceVersions.modelId))
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceVersions.supplierId))
      .where(and(baseWhere, isNotNull(aiPriceVersions.effectiveTo)))
  ]);
  const modelIds = [...new Set(page.rows.map((p) => p.modelId))];
  const modelMap = new Map<number, { slug: string; name: string }>();
  if (modelIds.length > 0) {
    const modelRows = await db
      .select({ id: aiModels.id, slug: aiModels.slug, name: aiModels.modelName })
      .from(aiModels)
      .where(inArray(aiModels.id, modelIds));
    for (const m of modelRows) modelMap.set(m.id, { slug: m.slug, name: m.name });
  }

  const parentIds = [...new Set(page.rows.map((p) => p.parentVersionId).filter((id): id is number => id !== null))];
  const parentMap = new Map<number, { amount: string; currency: string }>();
  if (parentIds.length > 0) {
    const parentRows = await db
      .select({ id: aiPriceVersions.id, amount: aiPriceVersions.amount, currency: aiPriceVersions.currency })
      .from(aiPriceVersions)
      .where(inArray(aiPriceVersions.id, parentIds));
    for (const p of parentRows) {
      parentMap.set(p.id, { amount: Decimal.from(p.amount).toString(), currency: p.currency });
    }
  }

  const rows: ChangeRow[] = page.rows.map((p) => {
    const parent = p.parentVersionId !== null ? parentMap.get(p.parentVersionId) : undefined;
    const delta = parent && parent.currency === p.currency
      ? Decimal.from(p.amount).sub(Decimal.from(parent.amount)).toString()
      : null;
    const model = modelMap.get(p.modelId);
    return {
      priceVersionId: p.priceVersionId,
      modelId: p.modelId,
      modelSlug: model?.slug ?? null,
      modelName: model?.name ?? null,
      rateType: p.rateType,
      versionNumber: p.versionNumber,
      amount: p.amount,
      currency: p.currency,
      unitQuantity: p.unitQuantity,
      billingUnit: p.billingUnit,
      effectiveFrom: p.effectiveFrom,
      effectiveTo: p.effectiveTo,
      verifiedAt: p.verifiedAt,
      conditions: p.conditions,
      sourceUrl: p.sourceUrl,
      parentAmount: parent?.amount ?? null,
      parentCurrency: parent?.currency ?? null,
      delta
    };
  });

  return {
    rows,
    total: page.total,
    currentTotal: currentRow[0].value,
    closedTotal: closedRow[0].value,
    page: page.page,
    pageSize: page.pageSize,
    totalPages: page.totalPages
  };
}
