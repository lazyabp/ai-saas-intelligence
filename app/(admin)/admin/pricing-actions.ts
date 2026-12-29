'use server';

import { z, ZodError } from 'zod';
import { validatedActionWithAdmin } from '@/lib/auth/middleware';
import { IntelligenceError } from '@/lib/intelligence/service';
import { firstZodError } from '@/lib/intelligence/validation';
import { createPrice, publishPriceChange } from '@/lib/pricing/service';
import { RATE_TYPE_META, type RateType } from '@/lib/pricing/domain';

function str(formData: FormData, key: string): string | undefined {
  const value = formData.get(key);
  return value === null ? undefined : String(value);
}

function parseConditions(raw: string | undefined): unknown {
  if (!raw || !raw.trim()) return [];
  try {
    return JSON.parse(raw);
  } catch {
    throw new IntelligenceError(400, 'INVALID_CONDITIONS_JSON', 'Conditions must be valid JSON.');
  }
}

function actionError(err: unknown): { error: string } {
  if (err instanceof ZodError) return { error: firstZodError(err) };
  if (err instanceof IntelligenceError) return { error: err.message };
  console.error('[pricing action] Unhandled error:', err);
  return { error: 'Operation failed.' };
}

export const createPriceAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData, admin) => {
    try {
      const rateType = str(formData, 'rateType') as RateType;
      const canonicalUnit = RATE_TYPE_META[rateType]?.canonicalBillingUnit ?? 'other';
      const payload = {
        modelId: str(formData, 'modelId'),
        sourceId: str(formData, 'sourceId'),
        rateType,
        amount: str(formData, 'amount'),
        currency: str(formData, 'currency'),
        billingUnit: canonicalUnit,
        unitQuantity: str(formData, 'unitQuantity') || '1',
        conditions: parseConditions(str(formData, 'conditionsJson')),
        effectiveFrom: str(formData, 'effectiveFrom') || undefined,
        verifiedAt: str(formData, 'verifiedAt') || undefined,
        confidence: str(formData, 'confidence') || undefined,
        changeReason: str(formData, 'changeReason') || undefined,
        verificationStatus: str(formData, 'verificationStatus') || 'unverified',
        publicationStatus: str(formData, 'publicationStatus') || 'draft'
      };
      const saved = await createPrice(payload, admin.id);
      return { success: `Price version #${saved.priceVersionId} saved.`, id: saved.priceVersionId };
    } catch (err) {
      return actionError(err);
    }
  }
);

export const publishPriceChangeAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData, admin) => {
    try {
      const rateType = str(formData, 'rateType') as RateType;
      const canonicalUnit = RATE_TYPE_META[rateType]?.canonicalBillingUnit ?? 'other';
      const saved = await publishPriceChange(
        Number(formData.get('currentPriceId')),
        {
          sourceId: str(formData, 'sourceId'),
          rateType,
          amount: str(formData, 'amount'),
          currency: str(formData, 'currency'),
          billingUnit: canonicalUnit,
          unitQuantity: str(formData, 'unitQuantity') || '1',
          conditions: parseConditions(str(formData, 'conditionsJson')),
          effectiveFrom: str(formData, 'effectiveFrom'),
          verifiedAt: str(formData, 'verifiedAt') || undefined,
          confidence: str(formData, 'confidence') || undefined,
          changeReason: str(formData, 'changeReason') || undefined
        },
        admin.id
      );
      return { success: `Published version #${saved.priceVersionId}.`, id: saved.priceVersionId };
    } catch (err) {
      return actionError(err);
    }
  }
);
