import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { workerIdSchema } from '../../lib/jobs/contracts';

// Worker has its own configuration file (`worker/.env`) and never reads the web
// site's root `.env`. Only worker-scoped keys are accepted from that file; any
// web secret (database, Stripe, Resend, OAuth, auth secret) is ignored even if
// someone mistakenly adds it. Explicit process env variables always win, which
// is the production container/systemd injection path.
const ALLOWED_ENV_FILE_KEYS = new Set([
  'REDIS_URL',
  'INTERNAL_API_URL',
  'WORKER_API_KEY',
  'WORKER_ID',
  'WORKER_CONCURRENCY',
  'WORKER_PROVIDER_LIMIT',
  'WORKER_POLL_INTERVAL',
  'WORKER_SHUTDOWN_TIMEOUT',
  'WORKER_JOB_TIMEOUT_MS',
  'WORKER_DB_POOL_MAX',
  'COLLECTION_FIXTURE_DIR'
]);

function loadWorkerEnvFile(): void {
  const candidates = [
    path.resolve(process.cwd(), 'worker', '.env'),
    // Compiled layout: worker/dist/worker/src/config.js -> worker/.env
    path.resolve(__dirname, '../../../.env'),
    // Source layout fallback for tooling that runs worker/src directly.
    path.resolve(__dirname, '../.env')
  ];
  const envPath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!envPath) return;
  let content: string;
  try {
    content = fs.readFileSync(envPath, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    if (!ALLOWED_ENV_FILE_KEYS.has(key)) continue;
    if (process.env[key] !== undefined && process.env[key] !== '') continue;
    let value = line.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

function defaultWorkerId(): string {
  const host = os
    .hostname()
    .replace(/[^A-Za-z0-9._:-]/g, '-')
    .slice(0, 80);
  return `worker-${host}-${process.pid}-${crypto.randomBytes(2).toString('hex')}`.slice(0, 120);
}

const optionalTrimmedString = z.preprocess(
  (value) => (value === '' || value === null || value === undefined ? undefined : value),
  z.string().trim().min(1).optional()
);

const workerEnvSchema = z.object({
  WORKER_ID: workerIdSchema.default(defaultWorkerId()),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
  WORKER_PROVIDER_LIMIT: z.coerce.number().int().min(1).max(32).default(1),
  WORKER_POLL_INTERVAL: z.coerce.number().int().min(200).max(600_000).default(5000),
  WORKER_SHUTDOWN_TIMEOUT: z.coerce.number().int().min(1000).max(300_000).default(30_000),
  WORKER_JOB_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(60_000),
  REDIS_URL: z
    .string()
    .min(1, 'REDIS_URL is required')
    .refine(
      (value) => value.startsWith('redis://') || value.startsWith('rediss://'),
      'REDIS_URL must start with redis:// or rediss://'
    ),
  INTERNAL_API_URL: z
    .string()
    .url('INTERNAL_API_URL must be a valid URL')
    .default('http://localhost:3000'),
  WORKER_API_KEY: z.string().min(8, 'WORKER_API_KEY is required'),
  COLLECTION_FIXTURE_DIR: optionalTrimmedString
});

export type WorkerConfig = {
  workerId: string;
  concurrency: number;
  providerLimit: number;
  pollInterval: number;
  shutdownTimeout: number;
  jobTimeoutMs: number;
  redisUrl: string;
  internalApiUrl: string;
  apiKey: string;
  fixtureDir?: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  if (env === process.env) loadWorkerEnvFile();
  const parsed = workerEnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.errors
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid worker configuration: ${details}`);
  }
  const data = parsed.data;
  return {
    workerId: data.WORKER_ID,
    concurrency: data.WORKER_CONCURRENCY,
    providerLimit: data.WORKER_PROVIDER_LIMIT,
    pollInterval: data.WORKER_POLL_INTERVAL,
    shutdownTimeout: data.WORKER_SHUTDOWN_TIMEOUT,
    jobTimeoutMs: data.WORKER_JOB_TIMEOUT_MS,
    redisUrl: data.REDIS_URL,
    internalApiUrl: data.INTERNAL_API_URL.replace(/\/$/, ''),
    apiKey: data.WORKER_API_KEY,
    fixtureDir: data.COLLECTION_FIXTURE_DIR
  };
}
