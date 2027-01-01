import type IORedis from 'ioredis';
import { serializeError, type Logger } from './logger';

export const DEFAULT_PROVIDER_INTERVAL_MS = 1500;
export const DEFAULT_PROVIDER_CONCURRENCY = 1;

export type ProviderRateRelease = () => Promise<void>;

export type ProviderRateLimiter = {
  acquire: (providerSlug: string) => Promise<ProviderRateRelease>;
};

type SlotState = {
  active: number;
  waiters: Array<() => void>;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

// Cross-worker provider rate limiter. Concurrency is enforced per worker via
// an in-process semaphore (WORKER_PROVIDER_LIMIT) and request spacing across
// workers is enforced by a shared Redis key (SET NX PX). Falls back to a local
// interval gate when Redis is temporarily unavailable.
export function createProviderRateLimiter(options: {
  redis?: IORedis;
  minIntervalMs?: number;
  maxConcurrentPerProvider?: number;
  keyPrefix?: string;
  log?: Logger;
}): ProviderRateLimiter {
  const minIntervalMs = Math.max(0, options.minIntervalMs ?? DEFAULT_PROVIDER_INTERVAL_MS);
  const maxConcurrent = Math.max(1, options.maxConcurrentPerProvider ?? DEFAULT_PROVIDER_CONCURRENCY);
  const keyPrefix = options.keyPrefix ?? 'collection:provider-rate';
  const slots = new Map<string, SlotState>();
  const localLastAcquired = new Map<string, number>();
  let warnedRedisFallback = false;

  function slotFor(providerSlug: string): SlotState {
    let state = slots.get(providerSlug);
    if (!state) {
      state = { active: 0, waiters: [] };
      slots.set(providerSlug, state);
    }
    return state;
  }

  async function acquireSlot(providerSlug: string): Promise<void> {
    const state = slotFor(providerSlug);
    if (state.active < maxConcurrent) {
      state.active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      state.waiters.push(resolve);
    });
    state.active += 1;
  }

  function releaseSlot(providerSlug: string): void {
    const state = slotFor(providerSlug);
    state.active = Math.max(0, state.active - 1);
    const next = state.waiters.shift();
    if (next) next();
  }

  async function waitLocalInterval(providerSlug: string): Promise<void> {
    if (minIntervalMs <= 0) return;
    const last = localLastAcquired.get(providerSlug) ?? 0;
    const wait = minIntervalMs - (Date.now() - last);
    if (wait > 0) await sleep(wait);
    localLastAcquired.set(providerSlug, Date.now());
  }

  async function waitRedisInterval(providerSlug: string): Promise<void> {
    const redis = options.redis;
    if (!redis || minIntervalMs <= 0) {
      await waitLocalInterval(providerSlug);
      return;
    }
    const key = `${keyPrefix}:${providerSlug}`;
    const deadline = Date.now() + minIntervalMs * 4 + 5000;
    while (Date.now() < deadline) {
      try {
        const acquired = await redis.set(key, String(Date.now()), 'PX', minIntervalMs, 'NX');
        if (acquired === 'OK') return;
        const pttl = await redis.pttl(key);
        const waitMs = pttl > 0 ? Math.min(pttl + 25, minIntervalMs) : 50;
        await sleep(waitMs);
      } catch (err) {
        if (!warnedRedisFallback) {
          warnedRedisFallback = true;
          options.log?.warn('provider rate limiter falling back to local interval gate', {
            error: serializeError(err)
          });
        }
        await waitLocalInterval(providerSlug);
        return;
      }
    }
    await waitLocalInterval(providerSlug);
  }

  return {
    async acquire(providerSlug: string): Promise<ProviderRateRelease> {
      await acquireSlot(providerSlug);
      try {
        await waitRedisInterval(providerSlug);
      } catch (err) {
        releaseSlot(providerSlug);
        throw err;
      }
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        releaseSlot(providerSlug);
      };
    }
  };
}
