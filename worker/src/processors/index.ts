import { UnrecoverableError, type Job } from 'bullmq';
import {
  ALL_JOB_TYPES,
  parseJobPayload,
  TEST_JOB_TYPE,
  type JobType
} from '../../../lib/jobs/contracts';
import { processTestJob } from './test-job';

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

export async function executeJob(
  job: Job,
  options: { workerId: string; timeoutMs: number }
): Promise<unknown> {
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
      // Provider collection processors are implemented in Phase 3.
      throw new UnrecoverableError(`JOB_TYPE_NOT_IMPLEMENTED:${jobType}`);
    })(),
    options.timeoutMs
  );
}
