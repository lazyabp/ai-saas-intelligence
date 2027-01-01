import type { WorkerApiClient } from './api-client';
import type { WorkerConfig } from './config';
import { serializeError, type Logger } from './logger';

export type HeartbeatLoop = {
  stop: () => void;
  sendOnce: (status: 'active' | 'draining' | 'offline', activeJobs: number) => Promise<void>;
};

export function startHeartbeatLoop(params: {
  config: WorkerConfig;
  log: Logger;
  client: WorkerApiClient;
  ensureRegistered: () => Promise<boolean>;
  getActiveJobs: () => number;
  getStatus: () => 'active' | 'draining';
}): HeartbeatLoop {
  const { config, log, client } = params;
  let stopped = false;
  let inFlight = false;
  let timer: NodeJS.Timeout | null = null;

  async function sendOnce(
    status: 'active' | 'draining' | 'offline',
    activeJobs: number
  ): Promise<void> {
    await client.heartbeat({
      workerId: config.workerId,
      status,
      activeJobs: Math.max(0, Math.floor(activeJobs))
    });
  }

  async function tick(): Promise<void> {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const registered = await params.ensureRegistered();
      if (!registered) return;
      await sendOnce(params.getStatus(), params.getActiveJobs());
    } catch (err) {
      log.warn('heartbeat failed', { error: serializeError(err) });
    } finally {
      inFlight = false;
    }
  }

  void tick();
  timer = setInterval(() => {
    void tick();
  }, config.pollInterval);
  if (typeof timer.unref === 'function') timer.unref();

  return {
    stop() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    async sendOnce(status, activeJobs) {
      try {
        await sendOnce(status, activeJobs);
      } catch (err) {
        log.warn('final heartbeat failed', { status, error: serializeError(err) });
      }
    }
  };
}
