import './alias';
import os from 'node:os';
import IORedis from 'ioredis';
import type { Worker } from 'bullmq';
import { TEST_JOB_TYPE, WORKER_VERSION } from '../../lib/jobs/contracts';
import { createWorkerApiClient } from './api-client';
import { loadConfig, type WorkerConfig } from './config';
import { startHeartbeatLoop, type HeartbeatLoop } from './heartbeat';
import { createLogger, serializeError, type Logger } from './logger';
import { createQueueWorker } from './queue';
import { createProviderRateLimiter } from './rate-limiter';

const SUPPORTED_JOB_TYPES = [
  TEST_JOB_TYPE,
  'provider_price_collection',
  'provider_page_collection',
  'model_metadata_collection',
  'source_snapshot_creation',
  'manual_collection',
  'scheduled_collection',
  'price_change_detection',
  'candidate_validation',
  'monitoring_check',
  'failed_job_recovery'
];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

async function connectRedis(redisUrl: string, log: Logger): Promise<IORedis> {
  const connection = new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    connectTimeout: 5000,
    retryStrategy: (times) => Math.min(times * 500, 5000)
  });
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('REDIS_CONNECT_TIMEOUT'));
      }, 5000);
      const onReady = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const onError = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };
      connection.once('ready', onReady);
      connection.once('error', onError);
    });
  } catch (err) {
    log.error('redis connection failed', { error: serializeError(err) });
    connection.removeAllListeners('error');
    connection.on('error', () => undefined);
    connection.disconnect();
    throw err;
  }
  connection.on('error', (err) => {
    log.warn('redis error', { error: serializeError(err) });
  });
  return connection;
}

async function main(): Promise<void> {
  let config: WorkerConfig;
  try {
    config = loadConfig();
  } catch (err) {
    console.error(
      '[worker] startup configuration failed:',
      err instanceof Error ? err.stack ?? err.message : String(err)
    );
    process.exit(1);
  }

  const log = createLogger(config.workerId);
  log.info('worker starting', {
    version: WORKER_VERSION,
    redisConfigured: Boolean(config.redisUrl),
    internalApiUrl: config.internalApiUrl,
    concurrency: config.concurrency,
    providerLimit: config.providerLimit,
    pollInterval: config.pollInterval,
    shutdownTimeout: config.shutdownTimeout,
    jobTimeoutMs: config.jobTimeoutMs
  });

  let connection: IORedis;
  try {
    connection = await connectRedis(config.redisUrl, log);
  } catch (err) {
    console.error(
      '[worker] startup redis connection failed:',
      err instanceof Error ? err.stack ?? err.message : String(err)
    );
    process.exit(1);
  }

  const apiClient = createWorkerApiClient(config, log);
  let registered = false;
  let activeJobs = 0;
  let status: 'active' | 'draining' = 'active';
  let stopping = false;

  async function ensureRegistered(): Promise<boolean> {
    if (registered) return true;
    if (stopping) return false;
    try {
      await apiClient.register({
        workerId: config.workerId,
        hostname: os.hostname().slice(0, 255),
        pid: process.pid,
        version: WORKER_VERSION,
        capabilities: {
          jobTypes: SUPPORTED_JOB_TYPES,
          phase: 4,
          supportsControlPlaneReporting: true
        },
        concurrency: config.concurrency,
        metadata: {
          nodeVersion: process.version,
          platform: process.platform
        }
      });
      registered = true;
      log.info('worker registered', {
        workerId: config.workerId,
        concurrency: config.concurrency
      });
      return true;
    } catch (err) {
      log.warn('worker registration failed', { error: serializeError(err) });
      return false;
    }
  }

  await ensureRegistered();

  let heartbeat: HeartbeatLoop = startHeartbeatLoop({
    config,
    log,
    client: apiClient,
    ensureRegistered,
    getActiveJobs: () => activeJobs,
    getStatus: () => status
  });

  const rateLimiter = createProviderRateLimiter({
    redis: connection,
    maxConcurrentPerProvider: config.providerLimit,
    log
  });
  const worker: Worker = createQueueWorker({
    config,
    connection,
    log,
    apiClient,
    rateLimiter,
    onJobStart: () => {
      activeJobs += 1;
    },
    onJobEnd: () => {
      activeJobs = Math.max(0, activeJobs - 1);
    }
  });

  let shutdownPromise: Promise<void> | null = null;

  function shutdown(reason: string): Promise<void> {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      if (stopping) return;
      stopping = true;
      status = 'draining';
      log.info('worker shutting down', { reason, activeJobs });

      heartbeat.stop();
      if (registered) {
        await heartbeat.sendOnce('draining', activeJobs);
      }

      let forced = false;
      let timeoutHandle: NodeJS.Timeout | null = null;
      try {
        const result = await Promise.race([
          worker.close().then(() => 'closed' as const),
          new Promise<'timeout'>((resolve) => {
            timeoutHandle = setTimeout(() => resolve('timeout'), config.shutdownTimeout);
            if (typeof timeoutHandle.unref === 'function') timeoutHandle.unref();
          })
        ]);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (result === 'timeout') {
          forced = true;
          log.warn('graceful shutdown timed out; forcing close', {
            shutdownTimeout: config.shutdownTimeout
          });
          await worker.close(true);
        }
      } catch (err) {
        log.warn('worker close error', { error: serializeError(err) });
        try {
          await worker.close(true);
        } catch {
          // ignore
        }
      }

      if (registered) {
        await heartbeat.sendOnce('offline', 0);
      }
      try {
        connection.disconnect();
      } catch {
        // ignore
      }
      log.info('worker stopped', { forced });
      await delay(50);
      process.exit(forced ? 1 : 0);
    })();
    return shutdownPromise;
  }

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('message', (message: unknown) => {
    if (
      message &&
      typeof message === 'object' &&
      (message as { type?: string }).type === 'shutdown'
    ) {
      void shutdown('ipc');
    }
  });
  process.on('unhandledRejection', (reason) => {
    log.error('unhandled rejection', { error: serializeError(reason) });
  });
  process.on('uncaughtException', (err) => {
    log.error('uncaught exception', { error: serializeError(err) });
    process.exit(1);
  });
}

main().catch((err) => {
  console.error(
    '[worker] fatal startup error:',
    err instanceof Error ? err.stack ?? err.message : String(err)
  );
  process.exit(1);
});
