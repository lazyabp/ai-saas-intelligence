import 'server-only';
import crypto from 'node:crypto';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { IntelligenceError } from '@/lib/intelligence/service';
import {
  CUSTOM_BACKOFF_TYPE,
  DEFAULT_JOB_PRIORITY,
  DEFAULT_MAX_ATTEMPTS,
  JOB_QUEUE_NAME,
  validateQueueJob,
  type JobType
} from './contracts';

// Control-plane producer queue. Connections are created lazily and fail fast so
// a Redis outage returns a clear QUEUE_UNAVAILABLE error instead of blocking or
// crashing the web process.

type ProducerState = {
  connection: IORedis;
  queue: Queue;
};

let state: ProducerState | null = null;
let lastErrorLogAt = 0;

function logQueueError(context: string, err: unknown) {
  const now = Date.now();
  if (now - lastErrorLogAt < 5000) return;
  lastErrorLogAt = now;
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  console.error(`[jobs/queue] ${context}: ${message}`);
}

function redisUrl(): string {
  const url = process.env.REDIS_URL;
  if (!url) {
    throw new IntelligenceError(
      503,
      'QUEUE_UNAVAILABLE',
      'Queue backend is not configured (REDIS_URL missing).'
    );
  }
  return url;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, code: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(code));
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

function disposeState(): void {
  if (!state) return;
  const current = state;
  state = null;
  try {
    current.queue.close().catch(() => undefined);
  } catch {
    // ignore
  }
  try {
    current.connection.disconnect();
  } catch {
    // ignore
  }
}

async function getProducer(): Promise<ProducerState> {
  if (state && state.connection.status === 'ready') return state;
  if (state) disposeState();

  const connection = new IORedis(redisUrl(), {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    retryStrategy: () => null
  });
  connection.on('error', (err) => logQueueError('redis connection error', err));

  try {
    await withTimeout(connection.connect(), 4000, 'QUEUE_CONNECT_TIMEOUT');
  } catch (err) {
    try {
      connection.disconnect();
    } catch {
      // ignore
    }
    logQueueError('redis connect failed', err);
    throw new IntelligenceError(
      503,
      'QUEUE_UNAVAILABLE',
      'Queue backend is currently unavailable.'
    );
  }

  const queue = new Queue(JOB_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: DEFAULT_MAX_ATTEMPTS,
      backoff: { type: CUSTOM_BACKOFF_TYPE },
      removeOnComplete: { count: 1000, age: 24 * 60 * 60 },
      removeOnFail: false
    }
  });
  queue.on('error', (err) => logQueueError('queue error', err));
  state = { connection, queue };
  return state;
}

export function bullJobIdFromIdempotencyKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
}

export type EnqueueJobInput = {
  jobType: JobType;
  payload: unknown;
  priority?: number;
  delayMs?: number;
  attempts?: number;
  timeoutMs?: number;
  idempotencyKey?: string;
};

export type EnqueueJobResult = {
  queue: string;
  jobId: string;
  jobType: JobType;
  priority: number;
};

export async function enqueueJob(input: EnqueueJobInput): Promise<EnqueueJobResult> {
  const validated = validateQueueJob(input.jobType, input.payload);
  if (!validated.ok) {
    throw new IntelligenceError(400, 'INVALID_JOB_PAYLOAD', validated.message);
  }
  const priority =
    typeof input.priority === 'number' &&
    Number.isInteger(input.priority) &&
    input.priority >= 1 &&
    input.priority <= 9
      ? input.priority
      : DEFAULT_JOB_PRIORITY;

  let producer: ProducerState;
  try {
    producer = await getProducer();
  } catch (err) {
    if (err instanceof IntelligenceError) throw err;
    throw new IntelligenceError(503, 'QUEUE_UNAVAILABLE', 'Queue backend is currently unavailable.');
  }

  const jobId = input.idempotencyKey
    ? bullJobIdFromIdempotencyKey(input.idempotencyKey)
    : undefined;
  const options: Parameters<Queue['add']>[2] = {
    priority,
    attempts: input.attempts ?? DEFAULT_MAX_ATTEMPTS,
    backoff: { type: CUSTOM_BACKOFF_TYPE },
    removeOnComplete: { count: 1000, age: 24 * 60 * 60 },
    removeOnFail: false
  };
  if (input.delayMs && input.delayMs > 0) options.delay = input.delayMs;
  if (jobId) options.jobId = jobId;

  try {
    const job = await withTimeout(
      producer.queue.add(input.jobType, validated.payload, options),
      5000,
      'QUEUE_ENQUEUE_TIMEOUT'
    );
    if (!job || job.id === undefined || job.id === null) {
      throw new Error('Queue did not return a job id');
    }
    return {
      queue: JOB_QUEUE_NAME,
      jobId: String(job.id),
      jobType: validated.jobType,
      priority
    };
  } catch (err) {
    logQueueError('enqueue failed', err);
    disposeState();
    throw new IntelligenceError(
      503,
      'QUEUE_UNAVAILABLE',
      'Queue backend is currently unavailable.'
    );
  }
}

export async function getQueueJobState(bullJobId: string): Promise<string | null> {
  let producer: ProducerState;
  try {
    producer = await getProducer();
  } catch (err) {
    if (err instanceof IntelligenceError) throw err;
    throw new IntelligenceError(503, 'QUEUE_UNAVAILABLE', 'Queue backend is currently unavailable.');
  }
  try {
    const job = await withTimeout(producer.queue.getJob(bullJobId), 3000, 'QUEUE_GET_TIMEOUT');
    if (!job) return null;
    return await withTimeout(job.getState(), 3000, 'QUEUE_STATE_TIMEOUT');
  } catch (err) {
    if (err instanceof IntelligenceError) throw err;
    logQueueError('get job state failed', err);
    throw new IntelligenceError(503, 'QUEUE_UNAVAILABLE', 'Queue backend is currently unavailable.');
  }
}

export async function removeQueueJob(bullJobId: string): Promise<boolean> {
  let producer: ProducerState;
  try {
    producer = await getProducer();
  } catch (err) {
    if (err instanceof IntelligenceError) throw err;
    throw new IntelligenceError(503, 'QUEUE_UNAVAILABLE', 'Queue backend is currently unavailable.');
  }
  try {
    const removed = await withTimeout(producer.queue.remove(bullJobId), 3000, 'QUEUE_REMOVE_TIMEOUT');
    return Number(removed ?? 0) > 0;
  } catch (err) {
    if (err instanceof IntelligenceError) throw err;
    logQueueError('remove job failed', err);
    throw new IntelligenceError(503, 'QUEUE_UNAVAILABLE', 'Queue backend is currently unavailable.');
  }
}

export type QueueHealth = {
  available: boolean;
  queue: string;
  counts: Record<string, number> | null;
  error?: string;
};

export async function getQueueHealth(): Promise<QueueHealth> {
  try {
    const producer = await getProducer();
    const raw = await withTimeout(
      producer.queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed', 'prioritized'),
      3000,
      'QUEUE_HEALTH_TIMEOUT'
    );
    const counts: Record<string, number> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'number') counts[key] = value;
    }
    return { available: true, queue: JOB_QUEUE_NAME, counts };
  } catch (err) {
    if (!(err instanceof IntelligenceError)) {
      logQueueError('health check failed', err);
    }
    return {
      available: false,
      queue: JOB_QUEUE_NAME,
      counts: null,
      error: 'QUEUE_UNAVAILABLE'
    };
  }
}
