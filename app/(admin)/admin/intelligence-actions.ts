'use server';

import { z, ZodError } from 'zod';
import { validatedActionWithAdmin } from '@/lib/auth/middleware';
import {
  createModel,
  createSource,
  createSupplier,
  deleteModel,
  deleteSource,
  deleteSupplier,
  IntelligenceError,
  setModelVerificationStatus,
  setSupplierVerificationStatus,
  updateModel,
  updateSource,
  updateSupplier
} from '@/lib/intelligence/service';
import { firstZodError } from '@/lib/intelligence/validation';
import {
  cancelCapturedScheduleJobs,
  captureSourceScheduleJobs,
  resyncSourceScheduleSafe
} from '@/lib/jobs/scheduler';

function splitLines(value: FormDataEntryValue | null): string[] {
  return String(value ?? '')
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function str(formData: FormData, key: string): string | undefined {
  const value = formData.get(key);
  return value === null ? undefined : String(value);
}

function optionalStr(formData: FormData, key: string): string | null | undefined {
  const value = str(formData, key);
  return value === undefined || value === '' ? null : value;
}

function actionError(err: unknown): { error: string } {
  if (err instanceof ZodError) return { error: firstZodError(err) };
  if (err instanceof IntelligenceError) return { error: err.message };
  console.error('[intelligence action] Unhandled error:', err);
  return { error: 'Operation failed.' };
}

function supplierPayload(formData: FormData) {
  return {
    id: optionalStr(formData, 'id') ?? undefined,
    slug: str(formData, 'slug'),
    name: str(formData, 'name'),
    website: str(formData, 'website'),
    pricingUrl: str(formData, 'pricingUrl'),
    logoUrl: optionalStr(formData, 'logoUrl'),
    documentationUrl: optionalStr(formData, 'documentationUrl'),
    providerCategory: optionalStr(formData, 'providerCategory'),
    supportedModalities: splitLines(formData.get('supportedModalities')),
    verificationStatus: str(formData, 'verificationStatus'),
    lastVerifiedAt: optionalStr(formData, 'lastVerifiedAt') ?? undefined
  };
}

function modelPayload(formData: FormData) {
  return {
    id: optionalStr(formData, 'id') ?? undefined,
    supplierId: str(formData, 'supplierId'),
    modelId: str(formData, 'modelId'),
    slug: str(formData, 'slug'),
    modelName: str(formData, 'modelName'),
    modality: optionalStr(formData, 'modality'),
    inputModalities: splitLines(formData.get('inputModalities')),
    outputModalities: splitLines(formData.get('outputModalities')),
    modelStatus: str(formData, 'modelStatus'),
    contextWindow: optionalStr(formData, 'contextWindow') ?? undefined,
    sourceUrl: optionalStr(formData, 'sourceUrl'),
    verificationStatus: str(formData, 'verificationStatus'),
    lastVerifiedAt: optionalStr(formData, 'lastVerifiedAt') ?? undefined
  };
}

function sourcePayload(formData: FormData) {
  return {
    id: optionalStr(formData, 'id') ?? undefined,
    supplierId: str(formData, 'supplierId'),
    url: str(formData, 'url'),
    title: optionalStr(formData, 'title'),
    sourceType: str(formData, 'sourceType'),
    isActive: str(formData, 'isActive'),
    fetchIntervalSeconds: str(formData, 'fetchIntervalSeconds')
  };
}

export const saveSupplierAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData) => {
    try {
      const payload = supplierPayload(formData);
      const saved = payload.id
        ? await updateSupplier(Number(payload.id), payload)
        : await createSupplier(payload);
      return { success: `Provider "${saved.name}" saved.`, id: saved.id };
    } catch (err) {
      return actionError(err);
    }
  }
);

export const setSupplierStatusAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData) => {
    try {
      await setSupplierVerificationStatus(Number(formData.get('id')), {
        verificationStatus: str(formData, 'verificationStatus')
      });
      return { success: 'Verification status updated.' };
    } catch (err) {
      return actionError(err);
    }
  }
);

export const deleteSupplierAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData) => {
    try {
      await deleteSupplier(Number(formData.get('id')));
      return { success: 'Provider deleted.' };
    } catch (err) {
      return actionError(err);
    }
  }
);

export const saveModelAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData) => {
    try {
      const payload = modelPayload(formData);
      const saved = payload.id
        ? await updateModel(Number(payload.id), payload)
        : await createModel(payload);
      return { success: `Model "${saved.modelName}" saved.`, id: saved.id };
    } catch (err) {
      return actionError(err);
    }
  }
);

export const setModelStatusAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData) => {
    try {
      await setModelVerificationStatus(Number(formData.get('id')), {
        verificationStatus: str(formData, 'verificationStatus')
      });
      return { success: 'Verification status updated.' };
    } catch (err) {
      return actionError(err);
    }
  }
);

export const deleteModelAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData) => {
    try {
      await deleteModel(Number(formData.get('id')));
      return { success: 'Model deleted.' };
    } catch (err) {
      return actionError(err);
    }
  }
);

export const saveSourceAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData) => {
    try {
      const payload = sourcePayload(formData);
      const saved = payload.id
        ? await updateSource(Number(payload.id), payload)
        : await createSource(payload);
      await resyncSourceScheduleSafe(
        saved.id,
        payload.id ? 'source_updated' : 'source_created'
      );
      return { success: 'Official source saved.', id: saved.id };
    } catch (err) {
      return actionError(err);
    }
  }
);

export const deleteSourceAction = validatedActionWithAdmin(
  z.any(),
  async (_data, formData) => {
    try {
      const id = Number(formData.get('id'));
      const pendingScheduleRefs = await captureSourceScheduleJobs(id);
      await deleteSource(id);
      if (pendingScheduleRefs.length > 0) {
        await cancelCapturedScheduleJobs(pendingScheduleRefs, 'SOURCE_DELETED');
      }
      return { success: 'Source deleted.' };
    } catch (err) {
      return actionError(err);
    }
  }
);
