import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/drizzle';
import {
  aiCollectionRuns,
  aiPriceSnapshots,
  aiPriceSources,
  aiSuppliers
} from '@/lib/db/intelligence-schema';
import { IntelligenceError } from '@/lib/intelligence/service';
import { CollectionFetchError, assertAllowedOfficialUrl, fetchOfficialSource } from './fetcher';
import { getParser } from './parsers';
import { persistParsedCandidates, safeRevalidate } from './persistence';
import { COLLECTION_SUPPLIER_SLUGS, type CollectionRunResult } from './types';

export const collectionRunInputSchema = z.object({
  supplierSlug: z.enum(COLLECTION_SUPPLIER_SLUGS),
  sourceId: z.number().int().positive().optional(),
  triggerType: z.enum(['manual', 'scheduled', 'api', 'test']).default('manual'),
  // Direct fixture path is only accepted by server-side callers; HTTP routes
  // never forward user-supplied paths and rely on COLLECTION_FIXTURE_DIR.
  fixtureDir: z.string().min(1).max(500).optional()
});

export type CollectionRunInput = z.infer<typeof collectionRunInputSchema>;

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

  const { candidatesCreated, skippedDuplicates, warnings } = await persistParsedCandidates(db, {
    supplierId: supplier.id,
    sourceId: source.id,
    snapshotId: snapshot.id,
    collectionRunId: run.id,
    candidates: parsed.candidates,
    initialWarnings: parsed.warnings
  });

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
