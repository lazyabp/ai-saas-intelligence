import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/lib/db/drizzle';
import {
  aiModels,
  aiPriceConditions,
  aiPriceSources,
  aiPriceVersions
} from '@/lib/db/intelligence-schema';
import { IntelligenceError } from '@/lib/intelligence/service';
import { dispatchPriceAlerts } from '@/lib/billing/alerts';
import { conditionsDigest, type PricingCondition } from './conditions';
import { Decimal } from './decimal';
import { getPriceById } from './queries';
import { priceInputSchema, publishPriceChangeSchema } from './validation';

function mapPriceDbError(err: unknown): never {
  if (err instanceof IntelligenceError) throw err;
  const code = (err as { code?: string })?.code;
  const message = err instanceof Error ? err.message : String(err);
  if (code === '23505') {
    throw new IntelligenceError(409, 'DUPLICATE', 'A conflicting price version already exists.');
  }
  if (code === '23503') {
    throw new IntelligenceError(400, 'INVALID_REFERENCE', 'Referenced model or source does not exist.');
  }
  if (code === '23514') {
    throw new IntelligenceError(400, 'INVALID_VALUE', 'Price violates a database constraint.');
  }
  if (message.includes('ai_price_versions is immutable') || message.includes('append-only')) {
    throw new IntelligenceError(409, 'IMMUTABLE_PRICE', message);
  }
  throw err;
}

function revalidatePricing() {
  revalidatePath('/admin/prices');
  revalidatePath('/calculator');
  revalidatePath('/compare');
  revalidatePath('/providers');
  revalidatePath('/models');
}

async function requirePriceById(id: number) {
  const price = await getPriceById(id);
  if (!price) {
    throw new IntelligenceError(500, 'PRICE_READBACK_FAILED', `Price ${id} could not be read back.`);
  }
  return price;
}

async function assertModelAndSource(modelId: number, sourceId: number) {
  const [model] = await db
    .select()
    .from(aiModels)
    .where(eq(aiModels.id, modelId))
    .limit(1);
  if (!model) {
    throw new IntelligenceError(400, 'INVALID_MODEL', `Model ${modelId} does not exist.`);
  }
  const [source] = await db
    .select()
    .from(aiPriceSources)
    .where(eq(aiPriceSources.id, sourceId))
    .limit(1);
  if (!source) {
    throw new IntelligenceError(400, 'INVALID_SOURCE', `Official source ${sourceId} does not exist.`);
  }
  if (source.supplierId !== model.supplierId) {
    throw new IntelligenceError(
      400,
      'SOURCE_SUPPLIER_MISMATCH',
      'The official source must belong to the same supplier as the model.'
    );
  }
  if (!source.isActive) {
    throw new IntelligenceError(400, 'SOURCE_INACTIVE', 'The official source is inactive.');
  }
  return { model, source };
}

function insertConditions(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  priceId: number,
  conditions: PricingCondition[]
) {
  if (conditions.length === 0) return Promise.resolve();
  return tx.insert(aiPriceConditions).values(
    conditions.map((c) => ({
      priceId,
      conditionKey: c.key,
      conditionValue: c.value,
      valueType: c.valueType,
      comparison: c.comparison,
      conditionGroup: c.group
    }))
  );
}

export async function createPrice(raw: unknown, adminUserId: number) {
  const data = priceInputSchema.parse(raw);
  const { model, source } = await assertModelAndSource(data.modelId, data.sourceId);
  const digest = conditionsDigest(data.conditions);
  const effectiveFrom = data.effectiveFrom ? new Date(data.effectiveFrom) : new Date();
  const verifiedAt = data.verifiedAt ? new Date(data.verifiedAt) : null;

  if (data.publicationStatus === 'published') {
    const [current] = await db
      .select({ id: aiPriceVersions.id })
      .from(aiPriceVersions)
      .where(
        and(
          eq(aiPriceVersions.modelId, data.modelId),
          eq(aiPriceVersions.rateType, data.rateType),
          eq(aiPriceVersions.conditionsDigest, digest),
          eq(aiPriceVersions.publicationStatus, 'published'),
          isNull(aiPriceVersions.effectiveTo)
        )
      )
      .limit(1);
    if (current) {
      throw new IntelligenceError(
        409,
        'DUPLICATE_CURRENT_PRICE',
        'A current published price already exists for this model/rate/conditions; use publish-change to create a new version.'
      );
    }
  }

  try {
    const createdId = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(aiPriceVersions)
        .values({
          modelId: model.id,
          supplierId: model.supplierId,
          sourceId: source.id,
          rateType: data.rateType,
          amount: data.amount,
          currency: data.currency,
          billingUnit: data.billingUnit,
          unitQuantity: data.unitQuantity,
          conditionsDigest: digest,
          effectiveFrom,
          effectiveTo: null,
          verifiedAt: verifiedAt ?? new Date(),
          verificationStatus: data.verificationStatus,
          confidence: data.confidence ?? null,
          sourceUrl: source.url,
          publicationStatus: data.publicationStatus,
          reviewerUserId: data.publicationStatus === 'published' ? adminUserId : null,
          createdByUserId: adminUserId,
          changeReason: data.changeReason ?? null
        })
        .returning({ id: aiPriceVersions.id });
      await insertConditions(tx, row.id, data.conditions);
      return row.id;
    });
    revalidatePricing();
    const saved = await requirePriceById(createdId);
    if (saved.publicationStatus === 'published' && saved.verificationStatus === 'verified') {
      await dispatchPriceAlerts({ priceVersionId: saved.priceVersionId });
    }
    return saved;
  } catch (err) {
    mapPriceDbError(err);
  }
}

// Atomic history-preserving version publication:
// 1. close current version (only effective_to changes; DB trigger enforced)
// 2. insert successor with parent_version_id and version_number + 1
// 3. insert successor conditions
// Any failure rolls back the entire transaction, leaving current price intact.
export async function publishPriceChange(
  currentPriceId: number,
  raw: unknown,
  adminUserId: number
) {
  const data = publishPriceChangeSchema.parse(raw);
  const [current] = await db
    .select()
    .from(aiPriceVersions)
    .where(eq(aiPriceVersions.id, currentPriceId))
    .limit(1);
  if (!current) {
    throw new IntelligenceError(404, 'NOT_FOUND', `Price version ${currentPriceId} not found.`);
  }
  if (current.publicationStatus !== 'published' || current.effectiveTo !== null) {
    throw new IntelligenceError(
      409,
      'NOT_CURRENT_PRICE',
      'Only an open published price version can be superseded.'
    );
  }
  if (data.rateType !== current.rateType) {
    throw new IntelligenceError(
      400,
      'RATE_TYPE_MISMATCH',
      'A version change must keep the same rateType.'
    );
  }
  const digest = conditionsDigest(data.conditions);
  if (digest !== current.conditionsDigest) {
    throw new IntelligenceError(
      400,
      'CONDITIONS_MISMATCH',
      'A version change must keep identical pricing conditions; create a new price for different conditions.'
    );
  }
  const { source } = await assertModelAndSource(current.modelId, data.sourceId);
  const effectiveFrom = new Date(data.effectiveFrom);
  if (effectiveFrom <= current.effectiveFrom) {
    throw new IntelligenceError(
      400,
      'INVALID_EFFECTIVE_FROM',
      'New effectiveFrom must be after the current version effectiveFrom.'
    );
  }

  try {
    const newId = await db.transaction(async (tx) => {
      await tx
        .update(aiPriceVersions)
        .set({ effectiveTo: effectiveFrom })
        .where(eq(aiPriceVersions.id, current.id));
      const [row] = await tx
        .insert(aiPriceVersions)
        .values({
          modelId: current.modelId,
          supplierId: current.supplierId,
          sourceId: source.id,
          snapshotId: current.snapshotId,
          collectionRunId: current.collectionRunId,
          parentVersionId: current.id,
          versionNumber: current.versionNumber + 1,
          rateType: data.rateType,
          amount: data.amount,
          currency: data.currency,
          billingUnit: data.billingUnit,
          unitQuantity: data.unitQuantity,
          conditionsDigest: digest,
          effectiveFrom,
          effectiveTo: null,
          verifiedAt: data.verifiedAt ? new Date(data.verifiedAt) : new Date(),
          verificationStatus: 'verified',
          confidence: data.confidence ?? null,
          sourceUrl: source.url,
          publicationStatus: 'published',
          reviewerUserId: adminUserId,
          createdByUserId: adminUserId,
          changeReason: data.changeReason ?? null
        })
        .returning({ id: aiPriceVersions.id });
      await insertConditions(tx, row.id, data.conditions);
      return row.id;
    });
    revalidatePricing();
    const saved = await requirePriceById(newId);
    await dispatchPriceAlerts({
      priceVersionId: saved.priceVersionId,
      previousAmount: Decimal.from(current.amount).toString()
    });
    return saved;
  } catch (err) {
    mapPriceDbError(err);
  }
}
