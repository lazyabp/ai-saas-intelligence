import type {
  WorkerFailureInput,
  WorkerHeartbeatInput,
  WorkerJobStartedInput,
  WorkerRegisterInput,
  WorkerResultInput
} from '../../lib/jobs/contracts';
import type { WorkerConfig } from './config';
import { serializeError, type Logger } from './logger';

export type WorkerApiClient = {
  register: (input: WorkerRegisterInput) => Promise<unknown>;
  heartbeat: (input: WorkerHeartbeatInput) => Promise<unknown>;
  health: () => Promise<unknown>;
  jobStarted: (input: WorkerJobStartedInput) => Promise<unknown>;
  submitResult: (input: WorkerResultInput) => Promise<unknown>;
  submitFailure: (input: WorkerFailureInput) => Promise<unknown>;
};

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
    throw new Error(`Worker API ${method} ${routePath} rejected with ${response.status} ${code}: ${message}`);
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
      request(config, 'POST', '/api/internal/workers/failures', input, 3000)
  };
}

export function logApiError(log: Logger, context: string, err: unknown): void {
  log.warn(context, { error: serializeError(err) });
}
