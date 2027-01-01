import { Worker } from 'bullmq';
import type IORedis from 'ioredis';
import {
  CUSTOM_BACKOFF_TYPE,
  JOB_QUEUE_NAME,
  computeBackoffDelayMs
} from '../../lib/jobs/contracts';
import type { WorkerConfig } from './config';
import { serializeError, type Logger } from './logger';
import { executeJob } from './processors';

export function createQueueWorker(params: {
  config: WorkerConfig;
  connection: IORedis;
  log: Logger;
  onJobStart?: () => void;
  onJobEnd?: () => void;
}): Worker {
  const { config, connection, log } = params;

  const worker = new Worker(
    JOB_QUEUE_NAME,
    async (job) => {
      const startedAt = Date.now();
      params.onJobStart?.();
      log.info('job started', {
        jobId: job.id,
        jobType: job.name,
        attempt: job.attemptsMade + 1
      });
      try {
        const result = await executeJob(job, {
          workerId: config.workerId,
          timeoutMs: config.jobTimeoutMs
        });
        log.info('job completed', {
          jobId: job.id,
          jobType: job.name,
          durationMs: Date.now() - startedAt
        });
        return result;
      } catch (err) {
        log.error('job failed', {
          jobId: job.id,
          jobType: job.name,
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
