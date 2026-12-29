import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import {
  aiChangeCandidates,
  aiCollectionRuns,
  aiPriceSnapshots,
  aiPriceSources,
  aiReviewLogs,
  aiSuppliers
} from '@/lib/db/intelligence-schema';

export async function listCollectionRuns(options: {
  supplierId?: number;
  status?: string;
  limit?: number;
  offset?: number;
} = {}) {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);
  const conditions = [];
  if (options.supplierId) conditions.push(eq(aiCollectionRuns.supplierId, options.supplierId));
  if (options.status) conditions.push(eq(aiCollectionRuns.status, options.status));
  const rows = await db
    .select({
      id: aiCollectionRuns.id,
      supplierId: aiCollectionRuns.supplierId,
      supplierSlug: aiSuppliers.slug,
      sourceId: aiCollectionRuns.sourceId,
      triggerType: aiCollectionRuns.triggerType,
      status: aiCollectionRuns.status,
      contentHash: aiCollectionRuns.contentHash,
      contentChanged: aiCollectionRuns.contentChanged,
      candidatesCreated: aiCollectionRuns.candidatesCreated,
      errorMessage: aiCollectionRuns.errorMessage,
      startedAt: aiCollectionRuns.startedAt,
      finishedAt: aiCollectionRuns.finishedAt
    })
    .from(aiCollectionRuns)
    .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiCollectionRuns.supplierId))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(aiCollectionRuns.startedAt), desc(aiCollectionRuns.id))
    .limit(limit)
    .offset(offset);
  return rows;
}

export async function listSnapshots(options: {
  sourceId?: number;
  contentHash?: string;
  limit?: number;
  offset?: number;
} = {}) {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);
  const conditions = [];
  if (options.sourceId) conditions.push(eq(aiPriceSnapshots.sourceId, options.sourceId));
  if (options.contentHash) conditions.push(eq(aiPriceSnapshots.contentHash, options.contentHash));
  const rows = await db
    .select({
      id: aiPriceSnapshots.id,
      sourceId: aiPriceSnapshots.sourceId,
      sourceUrl: aiPriceSources.url,
      collectionRunId: aiPriceSnapshots.collectionRunId,
      contentHash: aiPriceSnapshots.contentHash,
      contentType: aiPriceSnapshots.contentType,
      httpStatus: aiPriceSnapshots.httpStatus,
      byteSize: aiPriceSnapshots.byteSize,
      fetchedAt: aiPriceSnapshots.fetchedAt,
      parserName: aiPriceSnapshots.parserName,
      parserVersion: aiPriceSnapshots.parserVersion,
      parseStatus: aiPriceSnapshots.parseStatus,
      parseError: aiPriceSnapshots.parseError
    })
    .from(aiPriceSnapshots)
    .innerJoin(aiPriceSources, eq(aiPriceSources.id, aiPriceSnapshots.sourceId))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(aiPriceSnapshots.fetchedAt), desc(aiPriceSnapshots.id))
    .limit(limit)
    .offset(offset);
  return rows;
}

export async function getSnapshotById(id: number) {
  const [row] = await db
    .select()
    .from(aiPriceSnapshots)
    .where(eq(aiPriceSnapshots.id, id))
    .limit(1);
  return row ?? null;
}

export async function listReviewLogs(options: { candidateId?: number; limit?: number } = {}) {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const rows = await db
    .select({
      id: aiReviewLogs.id,
      candidateId: aiReviewLogs.candidateId,
      reviewerUserId: aiReviewLogs.reviewerUserId,
      decision: aiReviewLogs.decision,
      reason: aiReviewLogs.reason,
      resultingPriceVersionId: aiReviewLogs.resultingPriceVersionId,
      createdAt: aiReviewLogs.createdAt
    })
    .from(aiReviewLogs)
    .where(options.candidateId ? eq(aiReviewLogs.candidateId, options.candidateId) : undefined)
    .orderBy(desc(aiReviewLogs.createdAt), desc(aiReviewLogs.id))
    .limit(limit);
  return rows;
}

export async function getCollectionOverview() {
  const [counts] = await db
    .select({
      pendingCandidates: sql<number>`count(*) filter (where ${aiChangeCandidates.status} = 'pending')::int`,
      totalSnapshots: sql<number>`(select count(*) from ai_price_snapshots)::int`,
      totalRuns: sql<number>`(select count(*) from ai_collection_runs)::int`
    })
    .from(aiChangeCandidates);
  return counts ?? { pendingCandidates: 0, totalSnapshots: 0, totalRuns: 0 };
}
