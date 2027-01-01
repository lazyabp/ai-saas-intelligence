'use server';

import { z, ZodError } from 'zod';
import { validatedActionWithAdmin } from '@/lib/auth/middleware';
import { IntelligenceError } from '@/lib/intelligence/service';
import { firstZodError } from '@/lib/intelligence/validation';
import { linkCandidateModel, reviewChangeCandidate } from '@/lib/collection/review-state';
import { runCollection } from '@/lib/collection/service';
import { collectionExecutionMode } from '@/lib/jobs/execution-mode';
import { createCollectionJob } from '@/lib/jobs/service';

function actionError(err: unknown): { error: string } {
  if (err instanceof ZodError) return { error: firstZodError(err) };
  if (err instanceof IntelligenceError) return { error: err.message };
  console.error('[collection action] Unhandled error:', err);
  return { error: 'Operation failed.' };
}

export const triggerCollectionAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData, admin) => {
    try {
      const supplierSlug = String(formData.get('supplierSlug') ?? '');
      const useFixture = formData.get('useFixture') === 'on';
      const fixtureDir = useFixture ? process.env.COLLECTION_FIXTURE_DIR : undefined;
      if (useFixture && !fixtureDir) {
        throw new IntelligenceError(
          400,
          'FIXTURE_NOT_CONFIGURED',
          'COLLECTION_FIXTURE_DIR is not configured on the server.'
        );
      }
      if (collectionExecutionMode() === 'queued') {
        const created = await createCollectionJob(
          {
            jobType: 'manual_collection',
            supplierSlug,
            payload: { supplierSlug }
          },
          { createdByUserId: admin.id }
        );
        return {
          success: `Collection job #${created.job.id} queued (${created.job.status})`
        };
      }
      const result = await runCollection(
        {
          supplierSlug,
          triggerType: 'manual',
          ...(fixtureDir ? { fixtureDir } : {})
        },
        admin.id
      );
      if (result.status === 'failed') {
        return { error: `${result.errorCode}: ${result.errorMessage}` };
      }
      return {
        success: `Run #${result.runId}: ${result.candidatesCreated} candidate(s), contentChanged=${result.contentChanged}, skipped=${result.skippedDuplicates}`
      };
    } catch (err) {
      return actionError(err);
    }
  }
);

export const reviewCandidateAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData, admin) => {
    try {
      const candidateId = Number(formData.get('candidateId'));
      const decision = String(formData.get('decision') ?? '');
      const reasonRaw = String(formData.get('reason') ?? '').trim();
      const modelIdRaw = String(formData.get('modelId') ?? '').trim();
      const result = await reviewChangeCandidate(candidateId, admin.id, {
        decision,
        ...(reasonRaw ? { reason: reasonRaw } : {}),
        ...(modelIdRaw ? { modelId: Number(modelIdRaw) } : {})
      });
      return {
        success: `Candidate #${result.candidateId} ${result.decision}${
          result.resultingPriceVersionId ? `, price version #${result.resultingPriceVersionId}` : ''
        }`
      };
    } catch (err) {
      return actionError(err);
    }
  }
);

export const linkCandidateModelAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData) => {
    try {
      const candidateId = Number(formData.get('candidateId'));
      const modelId = Number(formData.get('modelId'));
      await linkCandidateModel(candidateId, modelId);
      return { success: `Candidate #${candidateId} linked to model #${modelId}.` };
    } catch (err) {
      return actionError(err);
    }
  }
);
