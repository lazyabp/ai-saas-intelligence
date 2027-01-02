import { and, count, eq, isNull, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db } from '@/lib/db/drizzle';
import {
  aiChangeCandidates,
  aiModels,
  aiPriceConditions,
  aiPriceVersions,
  aiReviewLogs
} from '@/lib/db/intelligence-schema';
import { IntelligenceError } from '@/lib/intelligence/service';
import { dispatchPriceAlerts } from '@/lib/billing/alerts';
import { conditionsDigest, type PricingCondition } from '@/lib/pricing/conditions';
import { Decimal } from '@/lib/pricing/decimal';
import { parsedCandidateSchema } from './validation';

export const reviewDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(1000).optional(),
  // Allows an administrator to link a newly discovered raw model ID to an
  // existing provider-model record before approving a candidate.
  modelId: z.number().int().positive().optional()
});

export const candidatePatchSchema = z.object({
  modelId: z.number().int().positive()
});

function safeRevalidate() {
  try {
    revalidatePath('/admin/monitoring');
    revalidatePath('/admin/reviews');
    revalidatePath('/admin/prices');
    revalidatePath('/');
    revalidatePath('/changes');
    revalidatePath('/providers');
    revalidatePath('/models');
  } catch {
    // Called outside a Next.js request context (e.g. direct test harness).
  }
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

function mapDbError(err: unknown): never {
  if (err instanceof IntelligenceError) throw err;
  const code = (err as { code?: string })?.code;
  const message = err instanceof Error ? err.message : String(err);
  if (code === '23505') {
    throw new IntelligenceError(409, 'DUPLICATE', `Conflicting record: ${message}`);
  }
  if (code === '23503') {
    throw new IntelligenceError(400, 'INVALID_REFERENCE', `Invalid reference: ${message}`);
  }
  if (code === '23514') {
    throw new IntelligenceError(400, 'INVALID_VALUE', `Database constraint: ${message}`);
  }
  if (message.includes('ai_price_versions is immutable')) {
    throw new IntelligenceError(409, 'IMMUTABLE_PRICE', message);
  }
  throw err;
}

// State machine: pending -> approved | rejected (terminal).
// Approval is the ONLY path that can publish a collected price, and it always
// requires an authenticated administrator. Rejection never touches prices.
export async function reviewChangeCandidate(
  candidateId: number,
  reviewerUserId: number,
  raw: unknown
) {
  const input = reviewDecisionSchema.parse(raw);
  try {
    const outcome = await db.transaction(async (tx) => {
      // Atomic compare-and-swap enforces the terminal-state transition.
      const [candidate] = await tx
        .update(aiChangeCandidates)
        .set({
          status: input.decision,
          reviewerUserId,
          reviewedAt: new Date(),
          reviewNote: input.reason ?? null
        })
        .where(
          and(
            eq(aiChangeCandidates.id, candidateId),
            eq(aiChangeCandidates.status, 'pending')
          )
        )
        .returning();
      if (!candidate) {
        throw new IntelligenceError(
          409,
          'INVALID_TRANSITION',
          `Candidate ${candidateId} is not pending review.`
        );
      }

      let resultingPriceVersionId: number | null = null;
      // Internal-only: when approval publishes a brand-new price version with
      // an actual price change, dispatch subscriber alerts after the commit.
      // Page-hash-only approvals (isSamePrice) never trigger notifications.
      let alertPriceVersionId: number | null = null;
      let alertPreviousAmount: string | null = null;

      if (input.decision === 'approved') {
        const proposed = parsedCandidateSchema.safeParse(candidate.proposedPrice);
        if (!proposed.success) {
          throw new IntelligenceError(
            400,
            'INVALID_CANDIDATE',
            `Stored candidate is not valid: ${proposed.error.errors[0]?.message ?? 'unknown'}`
          );
        }
        const data = proposed.data;
        const modelId = input.modelId ?? candidate.modelId;
        if (!modelId) {
          throw new IntelligenceError(
            422,
            'MODEL_NOT_LINKED',
            'Link the candidate to an existing model before approval.'
          );
        }
        const [model] = await tx
          .select()
          .from(aiModels)
          .where(eq(aiModels.id, modelId))
          .limit(1);
        if (!model || model.supplierId !== candidate.supplierId) {
          throw new IntelligenceError(
            400,
            'MODEL_SUPPLIER_MISMATCH',
            'Selected model does not belong to the candidate supplier.'
          );
        }

        const digest = conditionsDigest(data.conditions);
        const [current] = await tx
          .select()
          .from(aiPriceVersions)
          .where(
            and(
              eq(aiPriceVersions.modelId, modelId),
              eq(aiPriceVersions.rateType, data.rateType),
              eq(aiPriceVersions.conditionsDigest, digest),
              eq(aiPriceVersions.publicationStatus, 'published'),
              isNull(aiPriceVersions.effectiveTo)
            )
          )
          .limit(1);

        const isSamePrice =
          current !== undefined &&
          current.currency === data.currency &&
          current.billingUnit === data.billingUnit &&
          Decimal.from(current.amount).compare(Decimal.from(data.amount)) === 0 &&
          Decimal.from(current.unitQuantity).compare(Decimal.from(data.unitQuantity)) === 0;

        if (isSamePrice && current) {
          // Page hash may have changed without any pricing change: approve as
          // reviewed but do not create a duplicate price version.
          resultingPriceVersionId = current.id;
        } else {
          const now = new Date();
          if (current) {
            await tx
              .update(aiPriceVersions)
              .set({ effectiveTo: now })
              .where(eq(aiPriceVersions.id, current.id));
          }
          const [created] = await tx
            .insert(aiPriceVersions)
            .values({
              modelId,
              supplierId: candidate.supplierId,
              sourceId: candidate.sourceId,
              snapshotId: candidate.snapshotId,
              collectionRunId: candidate.collectionRunId,
              parentVersionId: current?.id ?? null,
              versionNumber: (current?.versionNumber ?? 0) + 1,
              rateType: data.rateType,
              amount: data.amount,
              currency: data.currency,
              billingUnit: data.billingUnit,
              unitQuantity: data.unitQuantity,
              conditionsDigest: digest,
              effectiveFrom: now,
              effectiveTo: null,
              verifiedAt: now,
              verificationStatus: 'verified',
              publicationStatus: 'published',
              sourceUrl: data.sourceUrl,
              reviewerUserId,
              createdByUserId: reviewerUserId,
              changeReason: input.reason ?? 'Approved from official collection review queue'
            })
            .returning({ id: aiPriceVersions.id });
          resultingPriceVersionId = created.id;
          alertPriceVersionId = created.id;
          alertPreviousAmount = current ? Decimal.from(current.amount).toString() : null;
          await insertConditions(tx, created.id, data.conditions);
        }

        await tx
          .update(aiChangeCandidates)
          .set({
            modelId,
            resultingPriceVersionId,
            reviewNote:
              input.reason ??
              (isSamePrice
                ? 'Approved; no pricing delta detected'
                : 'Approved from official collection review queue')
          })
          .where(eq(aiChangeCandidates.id, candidate.id));
      }

      await tx.insert(aiReviewLogs).values({
        candidateId: candidate.id,
        reviewerUserId,
        decision: input.decision,
        reason: input.reason ?? null,
        resultingPriceVersionId
      });

      return {
        candidateId: candidate.id,
        decision: input.decision,
        resultingPriceVersionId,
        alertPriceVersionId,
        alertPreviousAmount
      };
    });
    safeRevalidate();
    if (outcome.alertPriceVersionId !== null) {
      try {
        const dispatch = await dispatchPriceAlerts({
          priceVersionId: outcome.alertPriceVersionId,
          previousAmount: outcome.alertPreviousAmount
        });
        console.log(
          `[review] alert dispatch for price ${outcome.alertPriceVersionId}: ${dispatch.status}` +
            ` events=${dispatch.eventsCreated}/${dispatch.eventsExisting}` +
            ` deliveries=${dispatch.deliveriesCreated}/${dispatch.deliveriesExisting}`
        );
      } catch (err) {
        // dispatchPriceAlerts never throws, but keep approval safe regardless.
        console.error('[review] alert dispatch failed:', err);
      }
    }
    return {
      candidateId: outcome.candidateId,
      decision: outcome.decision,
      resultingPriceVersionId: outcome.resultingPriceVersionId
    };
  } catch (err) {
    mapDbError(err);
  }
}

export async function linkCandidateModel(candidateId: number, modelId: number) {
  try {
    const [candidate] = await db
      .select()
      .from(aiChangeCandidates)
      .where(eq(aiChangeCandidates.id, candidateId))
      .limit(1);
    if (!candidate) {
      throw new IntelligenceError(404, 'NOT_FOUND', `Candidate ${candidateId} not found.`);
    }
    if (candidate.status !== 'pending') {
      throw new IntelligenceError(409, 'INVALID_TRANSITION', 'Only pending candidates can be linked.');
    }
    const [model] = await db.select().from(aiModels).where(eq(aiModels.id, modelId)).limit(1);
    if (!model || model.supplierId !== candidate.supplierId) {
      throw new IntelligenceError(
        400,
        'MODEL_SUPPLIER_MISMATCH',
        'Selected model does not belong to the candidate supplier.'
      );
    }
    await db
      .update(aiChangeCandidates)
      .set({ modelId })
      .where(eq(aiChangeCandidates.id, candidateId));
    safeRevalidate();
    return { candidateId, modelId };
  } catch (err) {
    mapDbError(err);
  }
}

export async function listReviewQueue(options: {
  status?: string;
  supplierId?: number;
  limit?: number;
  offset?: number;
}) {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);
  const conditions = [];
  if (options.status) conditions.push(eq(aiChangeCandidates.status, options.status));
  if (options.supplierId) conditions.push(eq(aiChangeCandidates.supplierId, options.supplierId));
  const where = conditions.length ? and(...conditions) : undefined;
  const rows = await db
    .select()
    .from(aiChangeCandidates)
    .where(where)
    .orderBy(sql`${aiChangeCandidates.createdAt} DESC`, sql`${aiChangeCandidates.id} DESC`)
    .limit(limit)
    .offset(offset);
  return rows;
}

export async function listReviewQueuePage(options: {
  status?: string;
  supplierId?: number;
  page?: number;
  pageSize?: number;
}) {
  const pageSize = Math.min(Math.max(options.pageSize ?? 10, 1), 100);
  const page = Math.max(options.page ?? 1, 1);
  const conditions = [];
  if (options.status) conditions.push(eq(aiChangeCandidates.status, options.status));
  if (options.supplierId) conditions.push(eq(aiChangeCandidates.supplierId, options.supplierId));
  const where = conditions.length ? and(...conditions) : undefined;
  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(aiChangeCandidates).where(where),
    db
      .select()
      .from(aiChangeCandidates)
      .where(where)
      .orderBy(sql`${aiChangeCandidates.createdAt} DESC`, sql`${aiChangeCandidates.id} DESC`)
      .limit(pageSize)
      .offset((page - 1) * pageSize)
  ]);
  const total = totalRows[0]?.value ?? 0;
  return { rows, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}
