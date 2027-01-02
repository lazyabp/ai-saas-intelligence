import path from 'node:path';
import { UnrecoverableError } from 'bullmq';
import {
  getAdapter,
  type AdapterFetchOptions,
  type ProviderAdapter
} from '../../../lib/collection/adapters';
import { CollectionFetchError } from '../../../lib/collection/fetcher';
import { DEFAULT_OFFICIAL_PRICING_URLS, getParser } from '../../../lib/collection/parsers';
import {
  COLLECTION_SUPPLIER_SLUGS,
  type CollectionSupplierSlug
} from '../../../lib/collection/types';
import { contentHashOf } from '../../../lib/collection/validation';
import type { WorkerResultInput } from '../../../lib/jobs/contracts';
import type { WorkerApiClient, WorkerJobContext } from '../api-client';
import type { WorkerConfig } from '../config';
import type { Logger } from '../logger';
import type { ProviderRateLimiter } from '../rate-limiter';

export type ProcessorContext = {
  workerId: string;
  jobId: string;
  attempt: number;
  config: WorkerConfig;
  jobContext: WorkerJobContext | null;
  rateLimiter: ProviderRateLimiter;
  apiClient: WorkerApiClient;
  log: Logger;
};

const NON_RETRYABLE_FETCH_CODES = new Set([
  'INVALID_URL',
  'DOMAIN_NOT_ALLOWED',
  'ROBOTS_DISALLOWED',
  'RESPONSE_TOO_LARGE',
  'FIXTURE_MISSING',
  'PRIVATE_ADDRESS_BLOCKED'
]);

export function fetchErrorToThrow(err: unknown): Error {
  if (err instanceof CollectionFetchError) {
    const message = `FETCH_FAILED:${err.code}: ${err.message}`.slice(0, 2000);
    if (NON_RETRYABLE_FETCH_CODES.has(err.code)) return new UnrecoverableError(message);
    return new Error(message);
  }
  return err instanceof Error ? err : new Error(String(err));
}

export function adapterFetchOptions(
  ctx: ProcessorContext,
  sourceUrl: string
): AdapterFetchOptions {
  return {
    sourceUrl,
    fixtureDir: ctx.config.fixtureDir ? path.resolve(ctx.config.fixtureDir) : undefined
  };
}

export type CollectionTarget = {
  supplierSlug: CollectionSupplierSlug;
  sourceUrl: string;
  sourceId: number | null;
};

export function resolveCollectionTarget(
  ctx: ProcessorContext,
  payloadSupplierSlug?: CollectionSupplierSlug,
  payloadSourceId?: number
): CollectionTarget {
  const context = ctx.jobContext;
  const contextSlug = context?.supplierSlug ?? null;
  const supplierSlug = payloadSupplierSlug ?? contextSlug;
  if (!supplierSlug) {
    throw new UnrecoverableError('JOB_CONTEXT_UNAVAILABLE: missing supplier slug for job');
  }
  if (contextSlug && contextSlug !== supplierSlug) {
    throw new UnrecoverableError(
      `JOB_CONTEXT_MISMATCH: payload supplier ${supplierSlug} does not match job supplier ${contextSlug}`
    );
  }
  if (payloadSourceId && context?.sourceId && payloadSourceId !== context.sourceId) {
    throw new UnrecoverableError(
      `JOB_CONTEXT_MISMATCH: payload source ${payloadSourceId} does not match job source ${context.sourceId}`
    );
  }
  const sourceUrl = context?.sourceUrl ?? null;
  if (!sourceUrl) {
    // Job context is delivered by the control plane on job start; if it is
    // missing (transient control-plane outage) retry instead of guessing a URL.
    throw new Error('JOB_CONTEXT_UNAVAILABLE: control-plane job context missing source URL');
  }
  return {
    supplierSlug: supplierSlug as CollectionSupplierSlug,
    sourceUrl,
    sourceId: payloadSourceId ?? context?.sourceId ?? null
  };
}

function sanitizeWarnings(warnings: string[]): string[] {
  return warnings
    .map((warning) => String(warning).trim().slice(0, 500))
    .filter((warning) => warning.length > 0)
    .slice(0, 200);
}

function snapshotPayload(fetchResult: {
  rawContent: string;
  contentType: string | null;
}) {
  return {
    contentType: fetchResult.contentType ? fetchResult.contentType.slice(0, 100) : null,
    rawContent: fetchResult.rawContent,
    byteSize: Buffer.byteLength(fetchResult.rawContent, 'utf8')
  };
}

export async function collectPricingWorkerResult(params: {
  ctx: ProcessorContext;
  adapter: ProviderAdapter;
  target: CollectionTarget;
  structuredMode: 'candidates' | 'models';
  candidateIndexes?: number[];
}): Promise<WorkerResultInput> {
  const { ctx, adapter, target, structuredMode } = params;
  const release = await ctx.rateLimiter.acquire(adapter.providerSlug);
  let result;
  try {
    result = await adapter.collectPricing(adapterFetchOptions(ctx, target.sourceUrl));
  } catch (err) {
    throw fetchErrorToThrow(err);
  } finally {
    await release();
  }

  const extraWarnings: string[] = [];
  let candidates = result.candidates;
  let rawModelIds = result.rawModelIds;
  if (Array.isArray(params.candidateIndexes)) {
    const selected = [];
    const seen = new Set<number>();
    for (const idx of params.candidateIndexes) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= result.candidates.length) {
        extraWarnings.push(
          `Candidate index ${idx} is out of range (parsed ${result.candidates.length} candidates)`
        );
        continue;
      }
      if (seen.has(idx)) continue;
      seen.add(idx);
      selected.push(result.candidates[idx]);
    }
    candidates = selected;
    rawModelIds = [...new Set(selected.map((candidate) => candidate.rawModelId))];
  }
  const warnings = sanitizeWarnings([...result.warnings, ...extraWarnings]);
  let structuredData: Record<string, unknown>;
  if (structuredMode === 'models') {
    const byModel = new Map<string, { rawModelId: string; rawModelName?: string; sourceUrl: string }>();
    for (const candidate of candidates) {
      const existing = byModel.get(candidate.rawModelId);
      if (!existing) {
        byModel.set(candidate.rawModelId, {
          rawModelId: candidate.rawModelId,
          ...(candidate.rawModelName ? { rawModelName: candidate.rawModelName } : {}),
          sourceUrl: result.fetch.finalUrl
        });
      } else if (!existing.rawModelName && candidate.rawModelName) {
        existing.rawModelName = candidate.rawModelName;
      }
    }
    structuredData = {
      models: [...byModel.values()].slice(0, 200),
      warnings
    };
  } else {
    structuredData = {
      candidates,
      rawModelIds: rawModelIds.map((id) => id.slice(0, 160)).slice(0, 500),
      warnings
    };
  }

  const failed = result.status === 'failed';
  const input: WorkerResultInput = {
    job_id: ctx.jobId,
    worker_id: ctx.workerId,
    provider_slug: adapter.providerSlug,
    source_url: result.fetch.finalUrl,
    collected_at: result.fetch.fetchedAt.toISOString(),
    http_status: result.fetch.httpStatus,
    content_hash: result.fetch.contentHash,
    parser_version: `${result.parserName}@${result.parserVersion}`,
    structured_data: structuredData,
    validation_status: failed ? 'invalid' : 'valid',
    attempt: ctx.attempt,
    snapshot: snapshotPayload(result.fetch),
    ...(failed
      ? {
          error: {
            code: 'PARSE_ERROR',
            message: (result.parseError ?? 'Parser failed to extract pricing data').slice(0, 2000)
          }
        }
      : {})
  };
  return input;
}

export async function collectModelMetadataWorkerResult(params: {
  ctx: ProcessorContext;
  adapter: ProviderAdapter;
  target: CollectionTarget;
}): Promise<WorkerResultInput> {
  const { ctx, adapter, target } = params;
  const release = await ctx.rateLimiter.acquire(adapter.providerSlug);
  let result;
  try {
    result = await adapter.collectModels(adapterFetchOptions(ctx, target.sourceUrl));
  } catch (err) {
    throw fetchErrorToThrow(err);
  } finally {
    await release();
  }
  const failed = result.status === 'failed';
  const structuredData = {
    models: result.models.map((model) => ({
      rawModelId: model.rawModelId,
      ...(model.rawModelName ? { rawModelName: model.rawModelName } : {}),
      sourceUrl: model.sourceUrl
    })),
    warnings: sanitizeWarnings(result.warnings)
  };
  const input: WorkerResultInput = {
    job_id: ctx.jobId,
    worker_id: ctx.workerId,
    provider_slug: adapter.providerSlug,
    source_url: result.fetch.finalUrl,
    collected_at: result.fetch.fetchedAt.toISOString(),
    http_status: result.fetch.httpStatus,
    content_hash: result.fetch.contentHash,
    parser_version: `${result.parserName}@${result.parserVersion}`,
    structured_data: structuredData,
    validation_status: failed ? 'invalid' : 'valid',
    attempt: ctx.attempt,
    snapshot: snapshotPayload(result.fetch),
    ...(failed
      ? {
          error: {
            code: 'PARSE_ERROR',
            message: (result.parseError ?? 'Parser failed to extract model metadata').slice(0, 2000)
          }
        }
      : {})
  };
  return input;
}

export async function collectSourceSnapshotWorkerResult(params: {
  ctx: ProcessorContext;
  adapter: ProviderAdapter;
  sourceUrl: string;
}): Promise<WorkerResultInput> {
  const { ctx, adapter, sourceUrl } = params;
  const release = await ctx.rateLimiter.acquire(adapter.providerSlug);
  let fetchResult;
  try {
    fetchResult = await adapter.collectSourcePage(adapterFetchOptions(ctx, sourceUrl));
  } catch (err) {
    throw fetchErrorToThrow(err);
  } finally {
    await release();
  }
  return {
    job_id: ctx.jobId,
    worker_id: ctx.workerId,
    provider_slug: adapter.providerSlug,
    source_url: fetchResult.finalUrl,
    collected_at: fetchResult.fetchedAt.toISOString(),
    http_status: fetchResult.httpStatus,
    content_hash: fetchResult.contentHash,
    parser_version: `${adapter.parserName}@${adapter.parserVersion}`,
    structured_data: { warnings: [] },
    validation_status: 'skipped',
    attempt: ctx.attempt,
    snapshot: snapshotPayload(fetchResult)
  };
}

export function adapterForSlug(slug: CollectionSupplierSlug): ProviderAdapter {
  return getAdapter(slug);
}

// Price change detection jobs run without database access, so the worker
// submits freshly parsed amounts as change entries and the control plane
// compares them against current published prices before creating candidates.
// `previousAmount` is intentionally omitted by the worker (never invented).
export async function collectPriceChangeDetectionWorkerResult(params: {
  ctx: ProcessorContext;
  adapter: ProviderAdapter;
  target: CollectionTarget;
}): Promise<WorkerResultInput> {
  const { ctx, adapter, target } = params;
  const release = await ctx.rateLimiter.acquire(adapter.providerSlug);
  let result;
  try {
    result = await adapter.collectPricing(adapterFetchOptions(ctx, target.sourceUrl));
  } catch (err) {
    throw fetchErrorToThrow(err);
  } finally {
    await release();
  }
  const failed = result.status === 'failed';
  const changes = result.candidates.slice(0, 500).map((candidate) => ({
    rawModelId: candidate.rawModelId,
    rateType: candidate.rateType,
    newAmount: candidate.amount,
    currency: candidate.currency,
    billingUnit: candidate.billingUnit,
    unitQuantity: candidate.unitQuantity,
    conditions: candidate.conditions,
    sourceUrl: candidate.sourceUrl
  }));
  const structuredData = {
    changes,
    warnings: sanitizeWarnings(result.warnings)
  };
  const input: WorkerResultInput = {
    job_id: ctx.jobId,
    worker_id: ctx.workerId,
    provider_slug: adapter.providerSlug,
    source_url: result.fetch.finalUrl,
    collected_at: result.fetch.fetchedAt.toISOString(),
    http_status: result.fetch.httpStatus,
    content_hash: result.fetch.contentHash,
    parser_version: `${result.parserName}@${result.parserVersion}`,
    structured_data: structuredData,
    validation_status: failed ? 'invalid' : 'valid',
    attempt: ctx.attempt,
    snapshot: snapshotPayload(result.fetch),
    ...(failed
      ? {
          error: {
            code: 'PARSE_ERROR',
            message: (result.parseError ?? 'Parser failed to extract pricing data').slice(0, 2000)
          }
        }
      : {})
  };
  return input;
}

// Builds a schema-compatible worker result for operational jobs
// (monitoring_check / failed_job_recovery) that do not fetch a pricing page.
// Uses the job context provider + parser version so control-plane validation
// stays strict without inventing pricing data.
export function buildOperationalWorkerResult(params: {
  ctx: ProcessorContext;
  structuredData: Record<string, unknown>;
  validationStatus?: 'valid' | 'invalid' | 'skipped';
  error?: { code: string; message: string };
  sourceUrl?: string | null;
}): WorkerResultInput {
  const { ctx, structuredData } = params;
  const slug = (ctx.jobContext?.supplierSlug ?? null) as CollectionSupplierSlug | null;
  if (!slug || !(COLLECTION_SUPPLIER_SLUGS as readonly string[]).includes(slug)) {
    throw new UnrecoverableError(
      'JOB_CONTEXT_UNAVAILABLE: operational job requires a collection provider supplier context'
    );
  }
  const parser = getParser(slug);
  const sourceUrl =
    params.sourceUrl ?? ctx.jobContext?.sourceUrl ?? DEFAULT_OFFICIAL_PRICING_URLS[slug];
  const contentHash = contentHashOf(JSON.stringify(structuredData));
  return {
    job_id: ctx.jobId,
    worker_id: ctx.workerId,
    provider_slug: slug,
    source_url: sourceUrl,
    collected_at: new Date().toISOString(),
    http_status: 200,
    content_hash: contentHash,
    parser_version: `${parser.name}@${parser.version}`,
    structured_data: structuredData,
    validation_status: params.validationStatus ?? 'valid',
    attempt: ctx.attempt,
    ...(params.error
      ? {
          error: {
            code: params.error.code.slice(0, 64),
            message: params.error.message.slice(0, 2000)
          }
        }
      : {})
  };
}
