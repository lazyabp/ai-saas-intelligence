import { Worker, UnrecoverableError } from 'bullmq';
import type IORedis from 'ioredis';
import {
  CUSTOM_BACKOFF_TYPE,
  JOB_QUEUE_NAME,
  PRODUCTION_JOB_TYPES,
  computeBackoffDelayMs,
  type WorkerResultInput
} from '../../lib/jobs/contracts';
import {
  parseJobStartedResponse,
  WorkerApiError,
  type WorkerApiClient,
  type WorkerJobContext
} from './api-client';
import type { WorkerConfig } from './config';
import { serializeError, type Logger } from './logger';
import { executeJob } from './processors';
import type { ProviderRateLimiter } from './rate-limiter';

const PRODUCTION_TYPE_SET = new Set<string>(PRODUCTION_JOB_TYPES);

function errorCodeFrom(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes('JOB_TIMEOUT')) return 'JOB_TIMEOUT';
  const prefixMatch =
    /^(JOB_TYPE_NOT_IMPLEMENTED|INVALID_JOB_PAYLOAD|UNKNOWN_JOB_TYPE|JOB_CANCELLED|RESULT_REJECTED|FETCH_FAILED|JOB_CONTEXT_UNAVAILABLE|JOB_CONTEXT_MISMATCH)/.exec(
      message
    );
  if (prefixMatch) return prefixMatch[1];
  if (err instanceof UnrecoverableError) return 'UNRECOVERABLE_ERROR';
  return 'WORKER_JOB_ERROR';
}

export function createQueueWorker(params: {
  config: WorkerConfig;
  connection: IORedis;
  log: Logger;
  apiClient: WorkerApiClient;
  rateLimiter: ProviderRateLimiter;
  onJobStart?: () => void;
  onJobEnd?: () => void;
}): Worker {
  const { config, connection, log, apiClient, rateLimiter } = params;

  const worker = new Worker(
    JOB_QUEUE_NAME,
    async (job) => {
      const startedAt = Date.now();
      const jobType = String(job.name ?? '');
      const isProductionJob = PRODUCTION_TYPE_SET.has(jobType);
      const attempt = job.attemptsMade + 1;
      params.onJobStart?.();
      log.info('job started', {
        jobId: job.id,
        jobType,
        attempt
      });
      let jobContext: WorkerJobContext | null = null;
      if (isProductionJob) {
        try {
          const started = await apiClient.jobStarted({
            job_id: String(job.id),
            worker_id: config.workerId,
            attempt
          });
          jobContext = parseJobStartedResponse(started);
          if (!jobContext) {
            log.warn('job start response missing job context', { jobId: job.id, jobType });
          }
        } catch (reportErr) {
          log.warn('job start report failed', {
            jobId: job.id,
            jobType,
            error: serializeError(reportErr)
          });
        }
      }
      try {
        const result = await executeJob(job, {
          workerId: config.workerId,
          jobId: String(job.id ?? ''),
          attempt,
          config,
          jobContext,
          rateLimiter,
          apiClient,
          log
        });
        if (isProductionJob) {
          // Production processors return a WorkerResultInput payload which is
          // submitted to the control plane before the queue job is marked done.
          try {
            await apiClient.submitResult(result as WorkerResultInput);
          } catch (submitErr) {
            // Deterministic 4xx rejections (forged/invalid results, terminal
            // job conflicts) must not be retried in a loop.
            if (
              submitErr instanceof WorkerApiError &&
              submitErr.status >= 400 &&
              submitErr.status < 500 &&
              submitErr.status !== 429
            ) {
              throw new UnrecoverableError(
                `RESULT_REJECTED:${submitErr.code}: ${submitErr.message.slice(0, 1600)}`
              );
            }
            throw submitErr;
          }
        }
        log.info('job completed', {
          jobId: job.id,
          jobType,
          durationMs: Date.now() - startedAt
        });
        return result;
      } catch (err) {
        if (isProductionJob) {
          const retryable = !(err instanceof UnrecoverableError);
          const errorCode = errorCodeFrom(err);
          const message = err instanceof Error ? err.message : String(err);
          try {
            await apiClient.submitFailure({
              job_id: String(job.id),
              worker_id: config.workerId,
              error_code: errorCode,
              error_message: message.slice(0, 2000) || errorCode,
              attempt,
              retryable
            });
          } catch (reportErr) {
            log.warn('job failure report failed', {
              jobId: job.id,
              jobType,
              error: serializeError(reportErr)
            });
          }
        }
        log.error('job failed', {
          jobId: job.id,
          jobType,
          durationMs: Date.now() - startedAt,
          error: serializeError(err)
        });
        throw err;
      } finally {
        params.onJobEnd?.();
      }
    },
    {
      connection,
      concurrency: config.concurrency,
      lockDuration: 30_000,
      stalledInterval: 30_000,
      settings: {
        backoffStrategy: (attemptsMade: number, type?: string) => {
          if (type === CUSTOM_BACKOFF_TYPE) return computeBackoffDelayMs(attemptsMade);
          return 1000;
        }
      }
    }
  );

  worker.on('ready', () => {
    log.info('worker ready for jobs', {
      queue: JOB_QUEUE_NAME,
      concurrency: config.concurrency
    });
  });
  worker.on('error', (err) => {
    log.error('worker error', { error: serializeError(err) });
  });
  worker.on('failed', (job, err) => {
    log.warn('job failed event', {
      jobId: job?.id ?? null,
      jobType: job?.name ?? null,
      attemptsMade: job?.attemptsMade ?? null,
      error: serializeError(err)
    });
  });
  worker.on('stalled', (jobId) => {
    log.warn('job stalled', { jobId });
  });

  return worker;
}
