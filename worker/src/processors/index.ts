import { UnrecoverableError, type Job } from 'bullmq';
import {
  ALL_JOB_TYPES,
  parseJobPayload,
  TEST_JOB_TYPE,
  type JobPayloadMap,
  type JobType
} from '../../../lib/jobs/contracts';
import type { ProcessorContext } from './collection-common';
import { processManualCollection } from './manual-collection';
import { processModelMetadataCollection } from './model-metadata-collection';
import { processProviderPageCollection } from './provider-page-collection';
import { processProviderPriceCollection } from './provider-price-collection';
import { processSourceSnapshotCreation } from './source-snapshot-creation';
import { processTestJob } from './test-job';

export type { ProcessorContext } from './collection-common';

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`JOB_TIMEOUT after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export async function executeJob(job: Job, options: ProcessorContext): Promise<unknown> {
  const jobType = String(job.name ?? '');
  if (!(ALL_JOB_TYPES as readonly string[]).includes(jobType)) {
    throw new UnrecoverableError(`UNKNOWN_JOB_TYPE:${jobType}`);
  }
  let payload: unknown;
  try {
    payload = parseJobPayload(jobType as JobType, job.data);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new UnrecoverableError(`INVALID_JOB_PAYLOAD:${message}`);
  }

  return withTimeout(
    (async () => {
      if (jobType === TEST_JOB_TYPE) {
        return processTestJob(payload as Parameters<typeof processTestJob>[0], {
          workerId: options.workerId,
          jobId: String(job.id ?? '')
        });
      }
      switch (jobType) {
        case 'provider_price_collection':
          return processProviderPriceCollection(
            payload as JobPayloadMap['provider_price_collection'],
            options
          );
        case 'provider_page_collection':
          return processProviderPageCollection(
            payload as JobPayloadMap['provider_page_collection'],
            options
          );
        case 'model_metadata_collection':
          return processModelMetadataCollection(
            payload as JobPayloadMap['model_metadata_collection'],
            options
          );
        case 'source_snapshot_creation':
          return processSourceSnapshotCreation(
            payload as JobPayloadMap['source_snapshot_creation'],
            options
          );
        case 'manual_collection':
          return processManualCollection(
            payload as JobPayloadMap['manual_collection'],
            options
          );
        default:
          // Remaining job types (scheduled_collection, price_change_detection,
          // candidate_validation, monitoring_check, failed_job_recovery) are
          // implemented in later phases.
          throw new UnrecoverableError(`JOB_TYPE_NOT_IMPLEMENTED:${jobType}`);
      }
    })(),
    options.config.jobTimeoutMs
  );
}
