import 'server-only';
import { eq, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/lib/db/drizzle';
import {
  aiModels,
  aiPriceSources,
  aiPriceVersions,
  aiSuppliers
} from '@/lib/db/intelligence-schema';
import {
  modelInputSchema,
  sourceInputSchema,
  sourcePatchSchema,
  supplierInputSchema,
  statusUpdateSchema,
  type VerificationStatus
} from './validation';

export class IntelligenceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'IntelligenceError';
  }
}

function mapDbError(err: unknown): never {
  const code = (err as { code?: string })?.code;
  if (code === '23505') {
    throw new IntelligenceError(409, 'DUPLICATE', 'A record with this unique value already exists.');
  }
  if (code === '23503') {
    throw new IntelligenceError(400, 'INVALID_REFERENCE', 'Referenced record does not exist.');
  }
  if (code === '23514') {
    throw new IntelligenceError(400, 'INVALID_VALUE', 'Value violates a database constraint.');
  }
  throw err;
}

function revalidateIntelligence() {
  revalidatePath('/admin/providers');
  revalidatePath('/admin/models');
  revalidatePath('/admin/sources');
  revalidatePath('/providers');
  revalidatePath('/models');
}

function verifiedTimestamp(status: VerificationStatus, provided?: Date | null): Date | null {
  return status === 'verified' ? provided ?? new Date() : provided ?? null;
}

async function assertSupplierExists(supplierId: number) {
  const [row] = await db
    .select({ id: aiSuppliers.id })
    .from(aiSuppliers)
    .where(eq(aiSuppliers.id, supplierId))
    .limit(1);
  if (!row) {
    throw new IntelligenceError(400, 'INVALID_SUPPLIER', `Supplier ${supplierId} does not exist.`);
  }
}

// ---------- Suppliers ----------

export async function createSupplier(raw: unknown) {
  const data = supplierInputSchema.parse(raw);
  if (data.verificationStatus === 'verified' && !data.pricingUrl) {
    throw new IntelligenceError(400, 'SOURCE_REQUIRED', 'A verified supplier requires an official pricing URL.');
  }
  try {
    const [created] = await db
      .insert(aiSuppliers)
      .values({
        slug: data.slug,
        name: data.name,
        website: data.website,
        pricingUrl: data.pricingUrl,
        logoUrl: data.logoUrl ?? null,
        documentationUrl: data.documentationUrl ?? null,
        providerCategory: data.providerCategory ?? null,
        supportedModalities: data.supportedModalities,
        verificationStatus: data.verificationStatus,
        lastVerifiedAt: verifiedTimestamp(data.verificationStatus, data.lastVerifiedAt)
      })
      .returning();
    revalidateIntelligence();
    return created;
  } catch (err) {
    mapDbError(err);
  }
}

export async function updateSupplier(id: number, raw: unknown) {
  const data = supplierInputSchema.parse({ ...(raw as object), id });
  if (data.verificationStatus === 'verified' && !data.pricingUrl) {
    throw new IntelligenceError(400, 'SOURCE_REQUIRED', 'A verified supplier requires an official pricing URL.');
  }
  try {
    const [updated] = await db
      .update(aiSuppliers)
      .set({
        slug: data.slug,
        name: data.name,
        website: data.website,
        pricingUrl: data.pricingUrl,
        logoUrl: data.logoUrl ?? null,
        documentationUrl: data.documentationUrl ?? null,
        providerCategory: data.providerCategory ?? null,
        supportedModalities: data.supportedModalities,
        verificationStatus: data.verificationStatus,
        lastVerifiedAt: verifiedTimestamp(data.verificationStatus, data.lastVerifiedAt),
        updatedAt: new Date()
      })
      .where(eq(aiSuppliers.id, id))
      .returning();
    if (!updated) {
      throw new IntelligenceError(404, 'NOT_FOUND', `Supplier ${id} not found.`);
    }
    revalidateIntelligence();
    return updated;
  } catch (err) {
    if (err instanceof IntelligenceError) throw err;
    mapDbError(err);
  }
}

export async function setSupplierVerificationStatus(id: number, raw: unknown) {
  const { verificationStatus } = statusUpdateSchema.parse(raw);
  const [row] = await db
    .select()
    .from(aiSuppliers)
    .where(eq(aiSuppliers.id, id))
    .limit(1);
  if (!row) {
    throw new IntelligenceError(404, 'NOT_FOUND', `Supplier ${id} not found.`);
  }
  if (verificationStatus === 'verified' && !row.pricingUrl) {
    throw new IntelligenceError(400, 'SOURCE_REQUIRED', 'A verified supplier requires an official pricing URL.');
  }
  try {
    const [updated] = await db
      .update(aiSuppliers)
      .set({
        verificationStatus,
        lastVerifiedAt: verifiedTimestamp(verificationStatus),
        updatedAt: new Date()
      })
      .where(eq(aiSuppliers.id, id))
      .returning();
    revalidateIntelligence();
    return updated;
  } catch (err) {
    mapDbError(err);
  }
}

export async function deleteSupplier(id: number) {
  const [models] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(aiModels)
    .where(eq(aiModels.supplierId, id));
  const [sources] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(aiPriceSources)
    .where(eq(aiPriceSources.supplierId, id));
  if ((models?.count ?? 0) > 0 || (sources?.count ?? 0) > 0) {
    throw new IntelligenceError(
      409,
      'DEPENDENCIES_EXIST',
      'Cannot delete a supplier with models or sources. Remove them first.'
    );
  }
  try {
    const [deleted] = await db
      .delete(aiSuppliers)
      .where(eq(aiSuppliers.id, id))
      .returning();
    if (!deleted) {
      throw new IntelligenceError(404, 'NOT_FOUND', `Supplier ${id} not found.`);
    }
    revalidateIntelligence();
    return deleted;
  } catch (err) {
    if (err instanceof IntelligenceError) throw err;
    mapDbError(err);
  }
}

// ---------- Models ----------

export async function createModel(raw: unknown) {
  const data = modelInputSchema.parse(raw);
  await assertSupplierExists(data.supplierId);
  if (data.verificationStatus === 'verified' && !data.sourceUrl) {
    throw new IntelligenceError(400, 'SOURCE_REQUIRED', 'A verified model requires an official source URL.');
  }
  try {
    const [created] = await db
      .insert(aiModels)
      .values({
        supplierId: data.supplierId,
        modelId: data.modelId,
        slug: data.slug,
        modelName: data.modelName,
        modality: data.modality ?? null,
        inputModalities: data.inputModalities,
        outputModalities: data.outputModalities,
        modelStatus: data.modelStatus,
        contextWindow: data.contextWindow ?? null,
        sourceUrl: data.sourceUrl ?? null,
        verificationStatus: data.verificationStatus,
        lastVerifiedAt: verifiedTimestamp(data.verificationStatus, data.lastVerifiedAt)
      })
      .returning();
    revalidateIntelligence();
    return created;
  } catch (err) {
    mapDbError(err);
  }
}

export async function updateModel(id: number, raw: unknown) {
  const data = modelInputSchema.parse({ ...(raw as object), id });
  await assertSupplierExists(data.supplierId);
  if (data.verificationStatus === 'verified' && !data.sourceUrl) {
    throw new IntelligenceError(400, 'SOURCE_REQUIRED', 'A verified model requires an official source URL.');
  }
  try {
    const [updated] = await db
      .update(aiModels)
      .set({
        supplierId: data.supplierId,
        modelId: data.modelId,
        slug: data.slug,
        modelName: data.modelName,
        modality: data.modality ?? null,
        inputModalities: data.inputModalities,
        outputModalities: data.outputModalities,
        modelStatus: data.modelStatus,
        contextWindow: data.contextWindow ?? null,
        sourceUrl: data.sourceUrl ?? null,
        verificationStatus: data.verificationStatus,
        lastVerifiedAt: verifiedTimestamp(data.verificationStatus, data.lastVerifiedAt),
        updatedAt: new Date()
      })
      .where(eq(aiModels.id, id))
      .returning();
    if (!updated) {
      throw new IntelligenceError(404, 'NOT_FOUND', `Model ${id} not found.`);
    }
    revalidateIntelligence();
    return updated;
  } catch (err) {
    if (err instanceof IntelligenceError) throw err;
    mapDbError(err);
  }
}

export async function setModelVerificationStatus(id: number, raw: unknown) {
  const { verificationStatus } = statusUpdateSchema.parse(raw);
  const [row] = await db
    .select()
    .from(aiModels)
    .where(eq(aiModels.id, id))
    .limit(1);
  if (!row) {
    throw new IntelligenceError(404, 'NOT_FOUND', `Model ${id} not found.`);
  }
  if (verificationStatus === 'verified' && !row.sourceUrl) {
    throw new IntelligenceError(400, 'SOURCE_REQUIRED', 'A verified model requires an official source URL.');
  }
  try {
    const [updated] = await db
      .update(aiModels)
      .set({
        verificationStatus,
        lastVerifiedAt: verifiedTimestamp(verificationStatus),
        updatedAt: new Date()
      })
      .where(eq(aiModels.id, id))
      .returning();
    revalidateIntelligence();
    return updated;
  } catch (err) {
    mapDbError(err);
  }
}

export async function deleteModel(id: number) {
  const [prices] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(aiPriceVersions)
    .where(eq(aiPriceVersions.modelId, id));
  if ((prices?.count ?? 0) > 0) {
    throw new IntelligenceError(
      409,
      'DEPENDENCIES_EXIST',
      'Cannot delete a model with price versions.'
    );
  }
  try {
    const [deleted] = await db
      .delete(aiModels)
      .where(eq(aiModels.id, id))
      .returning();
    if (!deleted) {
      throw new IntelligenceError(404, 'NOT_FOUND', `Model ${id} not found.`);
    }
    revalidateIntelligence();
    return deleted;
  } catch (err) {
    if (err instanceof IntelligenceError) throw err;
    mapDbError(err);
  }
}

// ---------- Official sources ----------

export async function createSource(raw: unknown) {
  const data = sourceInputSchema.parse(raw);
  await assertSupplierExists(data.supplierId);
  try {
    const [created] = await db
      .insert(aiPriceSources)
      .values({
        supplierId: data.supplierId,
        url: data.url,
        urlHash: await sha256Hex(data.url),
        title: data.title ?? null,
        sourceType: data.sourceType,
        isActive: data.isActive,
        fetchIntervalSeconds: data.fetchIntervalSeconds
      })
      .returning();
    revalidateIntelligence();
    return created;
  } catch (err) {
    mapDbError(err);
  }
}

export async function updateSource(id: number, raw: unknown) {
  const data = sourcePatchSchema.parse(raw);
  const [existing] = await db
    .select()
    .from(aiPriceSources)
    .where(eq(aiPriceSources.id, id))
    .limit(1);
  if (!existing) {
    throw new IntelligenceError(404, 'NOT_FOUND', `Source ${id} not found.`);
  }
  const nextUrl = data.url ?? existing.url;
  await assertSupplierExists(data.supplierId ?? existing.supplierId);
  try {
    const [updated] = await db
      .update(aiPriceSources)
      .set({
        supplierId: data.supplierId ?? existing.supplierId,
        url: nextUrl,
        urlHash: data.url ? await sha256Hex(nextUrl) : existing.urlHash,
        title: data.title === undefined ? existing.title : data.title ?? null,
        sourceType: data.sourceType ?? existing.sourceType,
        isActive: data.isActive ?? existing.isActive,
        fetchIntervalSeconds: data.fetchIntervalSeconds ?? existing.fetchIntervalSeconds,
        updatedAt: new Date()
      })
      .where(eq(aiPriceSources.id, id))
      .returning();
    if (!updated) {
      throw new IntelligenceError(404, 'NOT_FOUND', `Source ${id} not found.`);
    }
    revalidateIntelligence();
    return updated;
  } catch (err) {
    if (err instanceof IntelligenceError) throw err;
    mapDbError(err);
  }
}

export async function deleteSource(id: number) {
  const [prices] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(aiPriceVersions)
    .where(eq(aiPriceVersions.sourceId, id));
  if ((prices?.count ?? 0) > 0) {
    throw new IntelligenceError(
      409,
      'DEPENDENCIES_EXIST',
      'Cannot delete a source referenced by price versions.'
    );
  }
  try {
    const [deleted] = await db
      .delete(aiPriceSources)
      .where(eq(aiPriceSources.id, id))
      .returning();
    if (!deleted) {
      throw new IntelligenceError(404, 'NOT_FOUND', `Source ${id} not found.`);
    }
    revalidateIntelligence();
    return deleted;
  } catch (err) {
    if (err instanceof IntelligenceError) throw err;
    mapDbError(err);
  }
}

async function sha256Hex(value: string): Promise<string> {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(value).digest('hex');
}
