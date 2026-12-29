import 'server-only';
import { and, asc, count, desc, eq, ilike, inArray, or, type SQL } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import {
  aiModels,
  aiPriceSources,
  aiPriceVersions,
  aiSuppliers
} from '@/lib/db/intelligence-schema';
import {
  PUBLIC_VERIFICATION_STATUSES,
  type supplierQuerySchema,
  type modelQuerySchema,
  type sourceQuerySchema
} from './validation';
import type { z } from 'zod';

export type SupplierQuery = z.infer<typeof supplierQuerySchema>;
export type ModelQuery = z.infer<typeof modelQuerySchema>;
export type SourceQuery = z.infer<typeof sourceQuerySchema>;

export type Page<T> = {
  rows: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function paginate<T>(rows: T[], total: number, page: number, pageSize: number): Page<T> {
  return {
    rows,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize))
  };
}

// ---------- Suppliers ----------

const supplierSortColumns = {
  name: aiSuppliers.name,
  slug: aiSuppliers.slug,
  createdAt: aiSuppliers.createdAt,
  updatedAt: aiSuppliers.updatedAt,
  lastVerifiedAt: aiSuppliers.lastVerifiedAt
};

export async function listSuppliers(
  query: SupplierQuery,
  options: { publicOnly?: boolean } = {}
): Promise<Page<typeof aiSuppliers.$inferSelect>> {
  const filters: SQL[] = [];
  if (query.q) {
    const pattern = `%${escapeLike(query.q)}%`;
    filters.push(
      or(
        ilike(aiSuppliers.name, pattern),
        ilike(aiSuppliers.slug, pattern),
        ilike(aiSuppliers.providerCategory, pattern)
      )!
    );
  }
  if (options.publicOnly) {
    if (query.verificationStatus && !PUBLIC_VERIFICATION_STATUSES.includes(query.verificationStatus as (typeof PUBLIC_VERIFICATION_STATUSES)[number])) {
      return paginate([], 0, query.page, query.pageSize);
    }
    filters.push(
      inArray(aiSuppliers.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES])
    );
  } else if (query.verificationStatus) {
    filters.push(eq(aiSuppliers.verificationStatus, query.verificationStatus));
  }
  if (query.category) {
    filters.push(eq(aiSuppliers.providerCategory, query.category));
  }

  const where = filters.length ? and(...filters) : undefined;
  const sortCol = supplierSortColumns[query.sort];
  const orderBy = query.order === 'desc' ? desc(sortCol) : asc(sortCol);
  const offset = (query.page - 1) * query.pageSize;

  const [rows, totalRows] = await Promise.all([
    db
      .select()
      .from(aiSuppliers)
      .where(where)
      .orderBy(orderBy, asc(aiSuppliers.id))
      .limit(query.pageSize)
      .offset(offset),
    db.select({ value: count() }).from(aiSuppliers).where(where)
  ]);

  return paginate(rows, totalRows[0].value, query.page, query.pageSize);
}

export async function getSupplierById(id: number) {
  const [row] = await db
    .select()
    .from(aiSuppliers)
    .where(eq(aiSuppliers.id, id))
    .limit(1);
  return row ?? null;
}

export async function getSupplierBySlug(slug: string, publicOnly = false) {
  const [row] = await db
    .select()
    .from(aiSuppliers)
    .where(eq(aiSuppliers.slug, slug))
    .limit(1);
  if (!row) return null;
  if (publicOnly && !PUBLIC_VERIFICATION_STATUSES.includes(row.verificationStatus as (typeof PUBLIC_VERIFICATION_STATUSES)[number])) {
    return null;
  }
  const [models, sources] = await Promise.all([
    db
      .select()
      .from(aiModels)
      .where(
        publicOnly
          ? and(
              eq(aiModels.supplierId, row.id),
              inArray(aiModels.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES])
            )
          : eq(aiModels.supplierId, row.id)
      )
      .orderBy(asc(aiModels.modelName)),
    publicOnly
      ? Promise.resolve([])
      : db
          .select()
          .from(aiPriceSources)
          .where(eq(aiPriceSources.supplierId, row.id))
          .orderBy(desc(aiPriceSources.createdAt))
  ]);
  return { ...row, models, sources };
}

// ---------- Models ----------

const modelSortColumns = {
  modelName: aiModels.modelName,
  modelId: aiModels.modelId,
  slug: aiModels.slug,
  createdAt: aiModels.createdAt,
  updatedAt: aiModels.updatedAt,
  lastVerifiedAt: aiModels.lastVerifiedAt
};

export type ModelListItem = typeof aiModels.$inferSelect & {
  supplierSlug: string;
  supplierName: string;
};

export async function listModels(
  query: ModelQuery,
  options: { publicOnly?: boolean } = {}
): Promise<Page<ModelListItem>> {
  const filters: SQL[] = [];
  if (query.q) {
    const pattern = `%${escapeLike(query.q)}%`;
    filters.push(
      or(
        ilike(aiModels.modelName, pattern),
        ilike(aiModels.modelId, pattern),
        ilike(aiModels.slug, pattern),
        ilike(aiSuppliers.name, pattern)
      )!
    );
  }
  if (options.publicOnly) {
    if (query.verificationStatus && !PUBLIC_VERIFICATION_STATUSES.includes(query.verificationStatus as (typeof PUBLIC_VERIFICATION_STATUSES)[number])) {
      return paginate([], 0, query.page, query.pageSize);
    }
    filters.push(
      inArray(aiModels.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES]),
      inArray(aiSuppliers.verificationStatus, [...PUBLIC_VERIFICATION_STATUSES])
    );
  } else if (query.verificationStatus) {
    filters.push(eq(aiModels.verificationStatus, query.verificationStatus));
  }
  if (query.supplierId) {
    filters.push(eq(aiModels.supplierId, query.supplierId));
  }
  if (query.modality) {
    filters.push(eq(aiModels.modality, query.modality));
  }

  const where = filters.length ? and(...filters) : undefined;
  const sortCol = modelSortColumns[query.sort];
  const orderBy = query.order === 'desc' ? desc(sortCol) : asc(sortCol);
  const offset = (query.page - 1) * query.pageSize;

  const [rows, totalRows] = await Promise.all([
    db
      .select({
        model: aiModels,
        supplierSlug: aiSuppliers.slug,
        supplierName: aiSuppliers.name
      })
      .from(aiModels)
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiModels.supplierId))
      .where(where)
      .orderBy(orderBy, asc(aiModels.id))
      .limit(query.pageSize)
      .offset(offset),
    db
      .select({ value: count() })
      .from(aiModels)
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiModels.supplierId))
      .where(where)
  ]);

  return paginate(
    rows.map((r) => ({ ...r.model, supplierSlug: r.supplierSlug, supplierName: r.supplierName })),
    totalRows[0].value,
    query.page,
    query.pageSize
  );
}

export async function getModelById(id: number) {
  const [row] = await db
    .select()
    .from(aiModels)
    .where(eq(aiModels.id, id))
    .limit(1);
  return row ?? null;
}

export async function getModelBySlug(slug: string, publicOnly = false) {
  const [row] = await db
    .select({
      model: aiModels,
      supplier: aiSuppliers
    })
    .from(aiModels)
    .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiModels.supplierId))
    .where(eq(aiModels.slug, slug))
    .limit(1);
  if (!row) return null;
  if (
    publicOnly &&
    (!PUBLIC_VERIFICATION_STATUSES.includes(row.model.verificationStatus as (typeof PUBLIC_VERIFICATION_STATUSES)[number]) ||
      !PUBLIC_VERIFICATION_STATUSES.includes(row.supplier.verificationStatus as (typeof PUBLIC_VERIFICATION_STATUSES)[number]))
  ) {
    return null;
  }
  const [priceRows] = await db
    .select({ value: count() })
    .from(aiPriceVersions)
    .where(
      and(
        eq(aiPriceVersions.modelId, row.model.id),
        eq(aiPriceVersions.publicationStatus, 'published')
      )
    );
  return {
    ...row.model,
    supplier: row.supplier,
    publishedPriceCount: priceRows.value
  };
}

// ---------- Official sources ----------

export async function listSources(
  query: SourceQuery
): Promise<Page<typeof aiPriceSources.$inferSelect & { supplierName: string }>> {
  const filters: SQL[] = [];
  if (query.q) {
    const pattern = `%${escapeLike(query.q)}%`;
    filters.push(ilike(aiPriceSources.url, pattern));
  }
  if (query.supplierId) {
    filters.push(eq(aiPriceSources.supplierId, query.supplierId));
  }
  if (query.sourceType) {
    filters.push(eq(aiPriceSources.sourceType, query.sourceType));
  }
  if (query.isActive !== undefined) {
    filters.push(eq(aiPriceSources.isActive, query.isActive));
  }
  const where = filters.length ? and(...filters) : undefined;
  const offset = (query.page - 1) * query.pageSize;

  const [rows, totalRows] = await Promise.all([
    db
      .select({ source: aiPriceSources, supplierName: aiSuppliers.name })
      .from(aiPriceSources)
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiPriceSources.supplierId))
      .where(where)
      .orderBy(desc(aiPriceSources.createdAt), asc(aiPriceSources.id))
      .limit(query.pageSize)
      .offset(offset),
    db.select({ value: count() }).from(aiPriceSources).where(where)
  ]);

  return paginate(
    rows.map((r) => ({ ...r.source, supplierName: r.supplierName })),
    totalRows[0].value,
    query.page,
    query.pageSize
  );
}

export async function getSourceById(id: number) {
  const [row] = await db
    .select()
    .from(aiPriceSources)
    .where(eq(aiPriceSources.id, id))
    .limit(1);
  return row ?? null;
}
