import { and, desc, eq, isNull } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db } from '@/lib/db/drizzle';
import {
  aiChangeCandidates,
  aiCollectionRuns,
  aiModels,
  aiPriceSnapshots,
  aiPriceSources,
  aiPriceVersions,
  aiSuppliers
} from '@/lib/db/intelligence-schema';
import { IntelligenceError } from '@/lib/intelligence/service';
import { conditionsDigest } from '@/lib/pricing/conditions';
import { Decimal } from '@/lib/pricing/decimal';
import { CollectionFetchError, assertAllowedOfficialUrl, fetchOfficialSource } from './fetcher';
import { getParser } from './parsers';
import { COLLECTION_SUPPLIER_SLUGS, type CollectionRunResult } from './types';
import { candidateHashOf } from './validation';

export const collectionRunInputSchema = z.object({
  supplierSlug: z.enum(COLLECTION_SUPPLIER_SLUGS),
  sourceId: z.number().int().positive().optional(),
  triggerType: z.enum(['manual', 'scheduled', 'api', 'test']).default('manual'),
  // Direct fixture path is only accepted by server-side callers; HTTP routes
  // never forward user-supplied paths and rely on COLLECTION_FIXTURE_DIR.
  fixtureDir: z.string().min(1).max(500).optional()
});

export type CollectionRunInput = z.infer<typeof collectionRunInputSchema>;

function safeRevalidate() {
  try {
    revalidatePath('/admin/monitoring');
    revalidatePath('/admin/reviews');
  } catch {
    // Outside Next.js request context.
  }
}

async function resolveSupplierAndSource(input: CollectionRunInput) {
  const [supplier] = await db
    .select()
    .from(aiSuppliers)
    .where(eq(aiSuppliers.slug, input.supplierSlug))
    .limit(1);
  if (!supplier) {
    throw new IntelligenceError(
      404,
      'SUPPLIER_NOT_FOUND',
      `Supplier ${input.supplierSlug} must be created before collection.`
    );
  }

  const [source] = input.sourceId
    ? await db
        .select()
        .from(aiPriceSources)
        .where(
          and(
            eq(aiPriceSources.id, input.sourceId),
            eq(aiPriceSources.supplierId, supplier.id)
          )
        )
        .limit(1)
    : await db
        .select()
        .from(aiPriceSources)
        .where(
          and(
            eq(aiPriceSources.supplierId, supplier.id),
            eq(aiPriceSources.isActive, true),
            eq(aiPriceSources.sourceType, 'pricing_page')
          )
        )
        .orderBy(aiPriceSources.id)
        .limit(1);

  if (!source) {
    throw new IntelligenceError(
      400,
      'SOURCE_NOT_FOUND',
      `No active official pricing source configured for ${input.supplierSlug}.`
    );
  }
  if (!source.isActive) {
    throw new IntelligenceError(400, 'SOURCE_INACTIVE', 'The official source is inactive.');
  }
  return { supplier, source };
}

// Orchestrates one collection run. Failures are recorded in ai_collection_runs
// (and in the snapshot when a fetch succeeded) and NEVER modify ai_price_versions.
export async function runCollection(
  raw: unknown,
  triggeredByUserId?: number | null
): Promise<CollectionRunResult> {
  const input = collectionRunInputSchema.parse(raw);
  const { supplier, source } = await resolveSupplierAndSource(input);
  const parser = getParser(input.supplierSlug);

  const [run] = await db
    .insert(aiCollectionRuns)
    .values({
      supplierId: supplier.id,
      sourceId: source.id,
      triggerType: input.triggerType,
      triggeredByUserId: triggeredByUserId ?? null,
      status: 'running'
    })
    .returning({ id: aiCollectionRuns.id });

  const fail = (errorCode: string, errorMessage: string): CollectionRunResult => {
    return {
      runId: run.id,
      supplierSlug: input.supplierSlug,
      sourceId: source.id,
      status: 'failed',
      contentHash: null,
      contentChanged: false,
      candidatesCreated: 0,
      skippedDuplicates: 0,
      parserName: parser.name,
      parserVersion: parser.version,
      warnings: [],
      errorCode,
      errorMessage
    };
  };

  let fetched;
  try {
    assertAllowedOfficialUrl(source.url, input.supplierSlug);
    fetched = await fetchOfficialSource({
      url: source.url,
      supplierSlug: input.supplierSlug,
      fixtureDir: input.fixtureDir
    });
  } catch (err) {
    const code = err instanceof CollectionFetchError ? err.code : 'FETCH_UNEXPECTED_ERROR';
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(aiCollectionRuns)
      .set({ status: 'failed', errorMessage: `${code}: ${message}`, finishedAt: new Date() })
      .where(eq(aiCollectionRuns.id, run.id));
    safeRevalidate();
    return fail(code, message);
  }

  const [previousSnapshot] = await db
    .select({ contentHash: aiPriceSnapshots.contentHash })
    .from(aiPriceSnapshots)
    .where(eq(aiPriceSnapshots.sourceId, source.id))
    .orderBy(desc(aiPriceSnapshots.fetchedAt), desc(aiPriceSnapshots.id))
    .limit(1);
  const contentChanged = previousSnapshot?.contentHash !== fetched.contentHash;

  const [snapshot] = await db
    .insert(aiPriceSnapshots)
    .values({
      sourceId: source.id,
      collectionRunId: run.id,
      contentHash: fetched.contentHash,
      rawContent: fetched.rawContent,
      contentType: fetched.contentType,
      httpStatus: fetched.httpStatus,
      byteSize: Buffer.byteLength(fetched.rawContent, 'utf8'),
      fetchedAt: fetched.fetchedAt,
      parserName: parser.name,
      parserVersion: parser.version,
      parseStatus: 'pending'
    })
    .returning({ id: aiPriceSnapshots.id });

  let parsed;
  try {
    parsed = parser.parse(fetched.rawContent, {
      sourceUrl: fetched.finalUrl,
      contentType: fetched.contentType
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(aiPriceSnapshots)
      .set({ parseStatus: 'failed', parseError: message })
      .where(eq(aiPriceSnapshots.id, snapshot.id));
    await db
      .update(aiCollectionRuns)
      .set({
        status: 'failed',
        contentHash: fetched.contentHash,
        contentChanged,
        errorMessage: `PARSE_ERROR: ${message}`,
        finishedAt: new Date()
      })
      .where(eq(aiCollectionRuns.id, run.id));
    safeRevalidate();
    return fail('PARSE_ERROR', message);
  }

  // Snapshot trigger permits updating only parse_status and parse_error.
  await db
    .update(aiPriceSnapshots)
    .set({ parseStatus: 'parsed', parseError: null })
    .where(eq(aiPriceSnapshots.id, snapshot.id));

  const models = await db
    .select({
      id: aiModels.id,
      modelId: aiModels.modelId,
      slug: aiModels.slug
    })
    .from(aiModels)
    .where(eq(aiModels.supplierId, supplier.id));
  const modelByKey = new Map<string, (typeof models)[number]>();
  for (const model of models) {
    modelByKey.set(model.modelId.toLowerCase(), model);
    modelByKey.set(model.slug.toLowerCase(), model);
  }

  const pendingCandidates = await db
    .select({ candidateHash: aiChangeCandidates.candidateHash })
    .from(aiChangeCandidates)
    .where(
      and(
        eq(aiChangeCandidates.sourceId, source.id),
        eq(aiChangeCandidates.status, 'pending')
      )
    );
  const pendingHashes = new Set(pendingCandidates.map((c) => c.candidateHash));
  const warnings = [...parsed.warnings];
  let candidatesCreated = 0;
  let skippedDuplicates = 0;

  for (const candidate of parsed.candidates) {
    const hash = candidateHashOf(candidate);
    if (pendingHashes.has(hash)) {
      skippedDuplicates += 1;
      continue;
    }
    const model = modelByKey.get(candidate.rawModelId.toLowerCase());
    if (!model) {
      warnings.push(`Unlinked raw model ${candidate.rawModelId}; administrator must map before approval`);
    }
    const digest = conditionsDigest(candidate.conditions);
    let changeType: 'new' | 'price_changed' = 'new';

    if (model) {
      const [current] = await db
        .select()
        .from(aiPriceVersions)
        .where(
          and(
            eq(aiPriceVersions.modelId, model.id),
            eq(aiPriceVersions.rateType, candidate.rateType),
            eq(aiPriceVersions.conditionsDigest, digest),
            eq(aiPriceVersions.publicationStatus, 'published'),
            isNull(aiPriceVersions.effectiveTo)
          )
        )
        .limit(1);
      if (current) {
        const same =
          current.currency === candidate.currency &&
          current.billingUnit === candidate.billingUnit &&
          Decimal.from(current.amount).compare(Decimal.from(candidate.amount)) === 0 &&
          Decimal.from(current.unitQuantity).compare(Decimal.from(candidate.unitQuantity)) === 0;
        if (same) {
          // Page hash or surrounding text changed, but this price did not.
          skippedDuplicates += 1;
          continue;
        }
        changeType = 'price_changed';
      }
    }

    try {
      await db.insert(aiChangeCandidates).values({
        supplierId: supplier.id,
        modelId: model?.id ?? null,
        sourceId: source.id,
        snapshotId: snapshot.id,
        collectionRunId: run.id,
        proposedPrice: candidate,
        candidateHash: hash,
        changeType,
        status: 'pending'
      });
      pendingHashes.add(hash);
      candidatesCreated += 1;
    } catch (err) {
      // Database-level deduplication protects concurrent runs.
      if ((err as { code?: string })?.code === '23505') {
        skippedDuplicates += 1;
        continue;
      }
      throw err;
    }
  }

  await db
    .update(aiCollectionRuns)
    .set({
      status: 'completed',
      contentHash: fetched.contentHash,
      contentChanged,
      candidatesCreated,
      finishedAt: new Date()
    })
    .where(eq(aiCollectionRuns.id, run.id));
  await db
    .update(aiPriceSources)
    .set({ lastFetchedAt: fetched.fetchedAt })
    .where(eq(aiPriceSources.id, source.id));
  safeRevalidate();

  return {
    runId: run.id,
    supplierSlug: input.supplierSlug,
    sourceId: source.id,
    status: 'completed',
    contentHash: fetched.contentHash,
    contentChanged,
    candidatesCreated,
    skippedDuplicates,
    parserName: parsed.parserName,
    parserVersion: parsed.parserVersion,
    warnings
  };
}
