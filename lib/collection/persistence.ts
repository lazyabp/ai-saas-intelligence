import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/lib/db/drizzle';
import {
  aiChangeCandidates,
  aiCollectionRuns,
  aiModels,
  aiPriceVersions
} from '@/lib/db/intelligence-schema';
import { conditionsDigest } from '@/lib/pricing/conditions';
import { Decimal } from '@/lib/pricing/decimal';
import type { ParsedPriceCandidate } from './types';
import { candidateHashOf } from './validation';

// Shared collection persistence helpers reused by inline runCollection and
// queue-worker result ingestion. This module NEVER writes ai_price_versions;
// candidates are always created with status = 'pending'.

export type CollectionDbClient = Pick<typeof db, 'select' | 'insert' | 'update'>;

export function safeRevalidate() {
  try {
    revalidatePath('/admin/monitoring');
    revalidatePath('/admin/reviews');
  } catch {
    // Outside Next.js request context.
  }
}

export const RUN_TRACKED_JOB_TYPES = new Set<string>([
  'provider_page_collection',
  'provider_price_collection',
  'model_metadata_collection',
  'price_change_detection',
  'source_snapshot_creation',
  'candidate_validation',
  'manual_collection',
  'scheduled_collection'
]);

export const CANDIDATE_PERSISTING_JOB_TYPES = new Set<string>([
  'provider_page_collection',
  'provider_price_collection',
  'candidate_validation',
  'manual_collection',
  'scheduled_collection'
]);

export type CollectionTriggerType = 'manual' | 'scheduled' | 'api' | 'test';

export function triggerTypeForJob(jobType: string): CollectionTriggerType {
  if (jobType === 'scheduled_collection') return 'scheduled';
  if (jobType === 'manual_collection') return 'manual';
  return 'api';
}

// Creates a new running collection run for a job, closing any stale running
// run for the same supplier/source so the partial unique index
// (ai_collection_runs_active_unique) can never deadlock a source. Callers must
// hold a row lock on the ai_price_sources row inside a transaction.
export async function startCollectionRunForJob(
  client: CollectionDbClient,
  params: { jobType: string; supplierId: number; sourceId: number }
): Promise<number> {
  const now = new Date();
  const [running] = await client
    .select({ id: aiCollectionRuns.id })
    .from(aiCollectionRuns)
    .where(
      and(
        eq(aiCollectionRuns.supplierId, params.supplierId),
        eq(aiCollectionRuns.sourceId, params.sourceId),
        eq(aiCollectionRuns.status, 'running')
      )
    )
    .limit(1);
  if (running) {
    await client
      .update(aiCollectionRuns)
      .set({
        status: 'failed',
        errorMessage:
          'SUPERSEDED: previous running collection was closed when a new attempt started',
        finishedAt: now
      })
      .where(eq(aiCollectionRuns.id, running.id));
  }
  const [created] = await client
    .insert(aiCollectionRuns)
    .values({
      supplierId: params.supplierId,
      sourceId: params.sourceId,
      triggerType: triggerTypeForJob(params.jobType),
      triggeredByUserId: null,
      status: 'running'
    })
    .returning({ id: aiCollectionRuns.id });
  return created.id;
}

// Persists parsed price candidates as pending change candidates using the same
// business rules as the inline collector: pending-hash dedup, model linking,
// current published price comparison and database-level 23505 dedup.
export async function persistParsedCandidates(
  client: CollectionDbClient,
  params: {
    supplierId: number;
    sourceId: number;
    snapshotId: number;
    collectionRunId: number;
    candidates: ParsedPriceCandidate[];
    initialWarnings?: string[];
  }
): Promise<{ candidatesCreated: number; skippedDuplicates: number; warnings: string[] }> {
  const models = await client
    .select({
      id: aiModels.id,
      modelId: aiModels.modelId,
      slug: aiModels.slug
    })
    .from(aiModels)
    .where(eq(aiModels.supplierId, params.supplierId));
  const modelByKey = new Map<string, (typeof models)[number]>();
  for (const model of models) {
    modelByKey.set(model.modelId.toLowerCase(), model);
    modelByKey.set(model.slug.toLowerCase(), model);
  }

  const pendingCandidates = await client
    .select({ candidateHash: aiChangeCandidates.candidateHash })
    .from(aiChangeCandidates)
    .where(
      and(
        eq(aiChangeCandidates.sourceId, params.sourceId),
        eq(aiChangeCandidates.status, 'pending')
      )
    );
  const pendingHashes = new Set(pendingCandidates.map((candidate) => candidate.candidateHash));
  const warnings = [...(params.initialWarnings ?? [])];
  let candidatesCreated = 0;
  let skippedDuplicates = 0;

  for (const candidate of params.candidates) {
    const hash = candidateHashOf(candidate);
    if (pendingHashes.has(hash)) {
      skippedDuplicates += 1;
      continue;
    }
    const model = modelByKey.get(candidate.rawModelId.toLowerCase());
    if (!model) {
      warnings.push(
        `Unlinked raw model ${candidate.rawModelId}; administrator must map before approval`
      );
    }
    const digest = conditionsDigest(candidate.conditions);
    let changeType: 'new' | 'price_changed' = 'new';

    if (model) {
      const [current] = await client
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
      await client.insert(aiChangeCandidates).values({
        supplierId: params.supplierId,
        modelId: model?.id ?? null,
        sourceId: params.sourceId,
        snapshotId: params.snapshotId,
        collectionRunId: params.collectionRunId,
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

  return { candidatesCreated, skippedDuplicates, warnings };
}
