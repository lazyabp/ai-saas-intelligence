import type {
  WorkerFailureInput,
  WorkerHeartbeatInput,
  WorkerJobStartedInput,
  WorkerRegisterInput,
  WorkerResultInput
} from '../../lib/jobs/contracts';
import type { WorkerConfig } from './config';
import { serializeError, type Logger } from './logger';

export type WorkerJobContext = {
  id: number;
  jobType: string;
  status: string;
  supplierId: number;
  supplierSlug: string | null;
  sourceId: number | null;
  sourceUrl: string | null;
  modelId: number | null;
  collectionRunId: number | null;
  attemptCount: number;
  maxAttempts: number;
  timeoutMs: number;
};

export type WorkerApiClient = {
  register: (input: WorkerRegisterInput) => Promise<unknown>;
  heartbeat: (input: WorkerHeartbeatInput) => Promise<unknown>;
  health: () => Promise<unknown>;
  jobStarted: (input: WorkerJobStartedInput) => Promise<unknown>;
  submitResult: (input: WorkerResultInput) => Promise<unknown>;
  submitFailure: (input: WorkerFailureInput) => Promise<unknown>;
  runRecovery: (input: { scope?: 'stalled' | 'stale_runs' | 'all' }) => Promise<unknown>;
};

export class WorkerApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'WorkerApiError';
  }
}

export function parseJobStartedResponse(raw: unknown): WorkerJobContext | null {
  const job = (raw as { data?: { job?: Record<string, unknown> } } | null)?.data?.job;
  if (!job || typeof job !== 'object') return null;
  if (typeof job.id !== 'number' || typeof job.jobType !== 'string') return null;
  return {
    id: job.id,
    jobType: job.jobType,
    status: typeof job.status === 'string' ? job.status : 'active',
    supplierId: typeof job.supplierId === 'number' ? job.supplierId : 0,
    supplierSlug: typeof job.supplierSlug === 'string' ? job.supplierSlug : null,
    sourceId: typeof job.sourceId === 'number' ? job.sourceId : null,
    sourceUrl: typeof job.sourceUrl === 'string' ? job.sourceUrl : null,
    modelId: typeof job.modelId === 'number' ? job.modelId : null,
    collectionRunId: typeof job.collectionRunId === 'number' ? job.collectionRunId : null,
    attemptCount: typeof job.attemptCount === 'number' ? job.attemptCount : 0,
    maxAttempts: typeof job.maxAttempts === 'number' ? job.maxAttempts : 1,
    timeoutMs: typeof job.timeoutMs === 'number' ? job.timeoutMs : 60_000
  };
}

async function request(
  config: WorkerConfig,
  method: 'GET' | 'POST',
  routePath: string,
  body: unknown,
  timeoutMs: number
): Promise<unknown> {
  const url = `${config.internalApiUrl}${routePath}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Worker API ${method} ${routePath} request failed: ${detail}`, { cause: err });
  }
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const errorObj =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? (parsed as { error?: { code?: string; message?: string } }).error
        : undefined;
    const code = errorObj?.code ?? `HTTP_${response.status}`;
    const message = errorObj?.message ?? text.slice(0, 300);
    throw new WorkerApiError(
      response.status,
      code,
      `Worker API ${method} ${routePath} rejected with ${response.status} ${code}: ${message}`
    );
  }
  return parsed;
}

export function createWorkerApiClient(config: WorkerConfig, log: Logger): WorkerApiClient {
  return {
    register: (input) => request(config, 'POST', '/api/internal/workers/register', input, 5000),
    heartbeat: (input) =>
      request(config, 'POST', '/api/internal/workers/heartbeat', input, 3000),
    health: () => request(config, 'GET', '/api/internal/workers/health', undefined, 3000),
    jobStarted: (input) =>
      request(config, 'POST', '/api/internal/workers/jobs', input, 3000),
    submitResult: (input) =>
      request(config, 'POST', '/api/internal/workers/results', input, 10000),
    submitFailure: (input) =>
      request(config, 'POST', '/api/internal/workers/failures', input, 3000),
    runRecovery: (input) =>
      request(config, 'POST', '/api/internal/workers/recovery', input, 10000)
  };
}

export function logApiError(log: Logger, context: string, err: unknown): void {
  log.warn(context, { error: serializeError(err) });
}
