// Phase 1 integration checks: queue + distributed worker foundation.
// Requires: running Next.js server (BASE_URL), local PostgreSQL (.env),
// Redis (.env) and the compiled worker at worker/dist/worker/src/index.js.
// Uses the provisioned WORKER_API_KEY from .env. Creates and cleans up its own
// worker instances, credentials, heartbeats and test jobs.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import postgres from 'postgres';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(rootDir);

const envText = fs.readFileSync('.env', 'utf8');
const workerEnvText = fs.existsSync('worker/.env') ? fs.readFileSync('worker/.env', 'utf8') : '';
function envValue(key) {
  const pattern = new RegExp(`^${key}=(.*)$`, 'm');
  const primary = key === 'WORKER_API_KEY' ? workerEnvText : envText;
  const fallback = key === 'WORKER_API_KEY' ? envText : workerEnvText;
  const match = primary.match(pattern) || fallback.match(pattern);
  return match ? match[1].trim() : '';
}

const token = envValue('WORKER_API_KEY');
const redisUrl = envValue('REDIS_URL');
const baseUrl = (envValue('BASE_URL') || 'http://localhost:3000').replace(/\/$/, '');
const dbUrl = envValue('POSTGRES_URL');
const workerEntry = path.resolve(rootDir, 'worker/dist/worker/src/index.js');

if (!token) throw new Error('WORKER_API_KEY missing in worker/.env (or legacy .env); run worker/scripts/issue-credential.mjs --write-env');
if (!redisUrl) throw new Error('REDIS_URL missing in .env');
if (!dbUrl) throw new Error('POSTGRES_URL missing in .env');
if (!fs.existsSync(workerEntry)) throw new Error(`Worker build missing: ${workerEntry}; run pnpm worker:build`);

const sql = postgres(dbUrl, { max: 1 });
const queueConn = new IORedis(redisUrl, {
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
  retryStrategy: () => null
});
const queue = new Queue('ai-collection-jobs', { connection: queueConn });
const children = [];
const createdCredentialIds = [];
const createdWorkerIds = [];
const createdJobIds = [];
let passed = 0;
let failed = 0;

function assert(condition, name, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 150, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
}

async function api(method, routePath, { body, authToken = token, rawBody } = {}) {
  const headers = {};
  if (authToken) headers.authorization = `Bearer ${authToken}`;
  if (body !== undefined || rawBody !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000)
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

function spawnWorker({ workerId, extraEnv = {}, ipc = true, capture = false }) {
  const env = {
    ...process.env,
    WORKER_ID: workerId,
    WORKER_API_KEY: token,
    REDIS_URL: redisUrl,
    INTERNAL_API_URL: baseUrl,
    WORKER_CONCURRENCY: '1',
    WORKER_POLL_INTERVAL: '800',
    WORKER_SHUTDOWN_TIMEOUT: '5000',
    ...extraEnv
  };
  const child = spawn(process.execPath, [workerEntry], {
    cwd: rootDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe', ...(ipc ? ['ipc'] : [])]
  });
  const logs = [];
  child.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    logs.push(text);
    if (capture) process.stdout.write(`[${workerId}] ${text}`);
  });
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    logs.push(text);
    if (capture) process.stderr.write(`[${workerId}:err] ${text}`);
  });
  const exitPromise = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  children.push(child);
  return { child, workerId, logs, exitPromise };
}

async function waitForExit(childInfo, timeoutMs = 15000) {
  return Promise.race([
    childInfo.exitPromise,
    sleep(timeoutMs).then(() => ({ code: 'TIMEOUT', signal: null }))
  ]);
}

async function enqueueTestJob({ jobId, data, attempts = 1, priority }) {
  const id = jobId ?? `phase1-check-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const job = await queue.add('test_job', data, {
    jobId: id,
    attempts,
    removeOnComplete: false,
    removeOnFail: false,
    ...(priority ? { priority } : {})
  });
  createdJobIds.push(id);
  return String(job.id);
}

async function waitJobState(jobId, states, timeoutMs = 15000) {
  return waitFor(
    async () => {
      const job = await queue.getJob(jobId);
      if (!job) return null;
      const state = await job.getState();
      if (states.includes(state)) return { job, state };
      return null;
    },
    { timeoutMs, label: `job ${jobId} -> ${states.join('|')}` }
  );
}

async function cleanup() {
  for (const child of children) {
    try {
      if (child.child.exitCode === null) child.child.kill();
    } catch {
      // ignore
    }
  }
  for (const id of createdJobIds) {
    try {
      await queue.remove(id);
    } catch {
      // ignore
    }
  }
  try {
    await queue.close();
  } catch {
    // ignore
  }
  try {
    queueConn.disconnect();
  } catch {
    // ignore
  }
  try {
    if (createdWorkerIds.length > 0) {
      await sql`delete from worker_heartbeats where worker_id = any(${createdWorkerIds})`;
      await sql`delete from worker_instances where worker_id = any(${createdWorkerIds})`;
    }
    if (createdCredentialIds.length > 0) {
      await sql`delete from worker_credentials where id = any(${createdCredentialIds})`;
    }
  } catch (err) {
    console.error('cleanup DB error:', err);
  }
  try {
    await sql.end();
  } catch {
    // ignore
  }
}

async function main() {
  // 1. Auth failures and scope/revocation checks.
  const noAuth = await api('GET', '/api/internal/workers/health', { authToken: '' });
  assert(noAuth.status === 401, 'auth: missing token rejected (401)', JSON.stringify(noAuth));
  const badAuth = await api('GET', '/api/internal/workers/health', { authToken: 'wk_invalid_token_value' });
  assert(badAuth.status === 401, 'auth: invalid token rejected (401)', JSON.stringify(badAuth));

  await q_deleteOldTestRows();

  const revokedToken = `wk_revoked_${Date.now()}`;
  const revokedHash = hashToken(revokedToken);
  const [revokedCred] = await sql`
    insert into worker_credentials (name, key_prefix, key_hash, scopes, revoked_at)
    values ('phase1-check-revoked', ${revokedToken.slice(0, 10)}, ${revokedHash}, ${JSON.stringify(['worker:heartbeat'])}::jsonb, now())
    returning id`;
  createdCredentialIds.push(revokedCred.id);
  const revokedRes = await api('POST', '/api/internal/workers/heartbeat', {
    authToken: revokedToken,
    body: { workerId: 'phase1-check-revoked', status: 'active', activeJobs: 0 }
  });
  assert(
    revokedRes.status === 401 && revokedRes.json?.error?.code === 'WORKER_CREDENTIAL_REVOKED',
    'auth: revoked credential rejected',
    JSON.stringify(revokedRes)
  );

  const limitedToken = `wk_limited_${Date.now()}`;
  const limitedHash = hashToken(limitedToken);
  const [limitedCred] = await sql`
    insert into worker_credentials (name, key_prefix, key_hash, scopes)
    values ('phase1-check-limited', ${limitedToken.slice(0, 10)}, ${limitedHash}, ${JSON.stringify(['worker:register'])}::jsonb)
    returning id`;
  createdCredentialIds.push(limitedCred.id);
  const limitedRes = await api('POST', '/api/internal/workers/heartbeat', {
    authToken: limitedToken,
    body: { workerId: 'phase1-check-limited', status: 'active', activeJobs: 0 }
  });
  assert(
    limitedRes.status === 403 && limitedRes.json?.error?.code === 'WORKER_SCOPE_FORBIDDEN',
    'auth: missing scope rejected (403)',
    JSON.stringify(limitedRes)
  );

  const invalidSchema = await api('POST', '/api/internal/workers/register', {
    body: { workerId: 'bad id!', concurrency: 999 }
  });
  assert(invalidSchema.status === 400 && invalidSchema.json?.error?.code === 'VALIDATION_ERROR', 'validation: invalid register body rejected', JSON.stringify(invalidSchema));

  const oversizedBody = JSON.stringify({ workerId: 'phase1-check-big', status: 'active', activeJobs: 0, metadata: { pad: 'x'.repeat(20000) } });
  const oversized = await api('POST', '/api/internal/workers/heartbeat', { rawBody: oversizedBody });
  assert(oversized.status === 413 && oversized.json?.error?.code === 'PAYLOAD_TOO_LARGE', 'validation: oversized body rejected (413)', JSON.stringify(oversized));

  // 2. Direct register/heartbeat + offline detection by heartbeat age.
  const tempWorkerId = `phase1-check-temp-${Date.now()}`;
  createdWorkerIds.push(tempWorkerId);
  const regRes = await api('POST', '/api/internal/workers/register', {
    body: { workerId: tempWorkerId, hostname: 'check-host', version: '1.0.0', concurrency: 1, capabilities: { jobTypes: ['test_job'] } }
  });
  assert(regRes.status === 200 && regRes.json?.data?.worker?.workerId === tempWorkerId, 'register: valid worker registered', JSON.stringify(regRes));
  const hbRes = await api('POST', '/api/internal/workers/heartbeat', {
    body: { workerId: tempWorkerId, status: 'active', activeJobs: 0 }
  });
  assert(hbRes.status === 200 && hbRes.json?.data?.worker?.status === 'active', 'heartbeat: accepted for registered worker', JSON.stringify(hbRes));
  const missingWorkerHb = await api('POST', '/api/internal/workers/heartbeat', {
    body: { workerId: `phase1-check-missing-${Date.now()}`, status: 'active', activeJobs: 0 }
  });
  assert(missingWorkerHb.status === 404 && missingWorkerHb.json?.error?.code === 'WORKER_NOT_REGISTERED', 'heartbeat: unregistered worker rejected (404)', JSON.stringify(missingWorkerHb));

  const tempHeartbeatCount = await sql`select count(*)::int as n from worker_heartbeats where worker_id = ${tempWorkerId}`;
  assert(tempHeartbeatCount[0].n >= 1, 'heartbeat: history row persisted', JSON.stringify(tempHeartbeatCount));

  await sql`update worker_instances set last_heartbeat_at = now() - interval '2 minutes', status = 'active' where worker_id = ${tempWorkerId}`;
  const healthStale = await api('GET', '/api/internal/workers/health');
  const tempHealth = healthStale.json?.data?.workers?.find((w) => w.workerId === tempWorkerId);
  assert(
    healthStale.status === 200 &&
      healthStale.json?.data?.queue?.available === true &&
      tempHealth?.status === 'active' &&
      tempHealth?.effectiveStatus === 'offline',
    'health: stale heartbeat reported offline',
    JSON.stringify({ status: healthStale.status, tempHealth, queue: healthStale.json?.data?.queue })
  );

  // 3. Multiple worker instances process jobs concurrently.
  const workerIds = [`phase1-check-w1-${Date.now()}`, `phase1-check-w2-${Date.now()}`, `phase1-check-w3-${Date.now()}`];
  createdWorkerIds.push(...workerIds);
  const workers = workerIds.map((workerId) => spawnWorker({ workerId }));
  await waitFor(
    async () => {
      const rows = await sql`select worker_id, status, last_heartbeat_at from worker_instances where worker_id = any(${workerIds})`;
      return rows.length === 3 && rows.every((r) => r.status === 'active' && r.last_heartbeat_at) ? rows : null;
    },
    { timeoutMs: 20000, label: '3 workers registered' }
  );
  await waitFor(
    async () => {
      const rows = await sql`select distinct worker_id from worker_heartbeats where worker_id = any(${workerIds})`;
      return rows.length >= 3 ? rows : null;
    },
    { timeoutMs: 15000, label: 'worker heartbeat rows' }
  );
  await sleep(400);

  const jobIds = [];
  for (let i = 0; i < 6; i += 1) {
    jobIds.push(await enqueueTestJob({ data: { message: `job-${i}`, sleepMs: 500 }, attempts: 1 }));
  }
  const parallelStart = Date.now();
  const results = [];
  for (const id of jobIds) {
    const { job } = await waitJobState(id, ['completed'], 15000);
    results.push(job.returnvalue);
  }
  const elapsedMs = Date.now() - parallelStart;
  const resultWorkerIds = new Set(results.map((r) => r?.workerId));
  assert(results.every((r) => r?.ok === true), 'worker: all test jobs completed', JSON.stringify(results));
  assert(elapsedMs < 2600, 'worker: jobs processed concurrently across workers', `elapsedMs=${elapsedMs} (sequential would be >=3000ms)`);
  assert(resultWorkerIds.size >= 2, 'worker: more than one worker instance processed jobs', JSON.stringify([...resultWorkerIds]));

  // 4. Invalid payload and unknown job type fail safely without killing worker.
  const invalidJobId = await enqueueTestJob({ data: { sleepMs: -5 }, attempts: 1 });
  const invalidFailed = await waitJobState(invalidJobId, ['failed'], 10000);
  const invalidReason = String(invalidFailed.job.failedReason ?? '');
  assert(invalidReason.includes('INVALID_JOB_PAYLOAD'), 'worker: invalid payload rejected (UnrecoverableError)', invalidReason);

  const unknownId = `phase1-check-unknown-${Date.now()}`;
  const unknownJob = await queue.add('unknown_job_type', {}, { jobId: unknownId, attempts: 1, removeOnComplete: false, removeOnFail: false });
  createdJobIds.push(String(unknownJob.id));
  const unknownFailed = await waitJobState(String(unknownJob.id), ['failed'], 10000);
  assert(String(unknownFailed.job.failedReason ?? '').includes('UNKNOWN_JOB_TYPE'), 'worker: unknown job type rejected', String(unknownFailed.job.failedReason));

  const afterFailId = await enqueueTestJob({ data: { message: 'still-alive', sleepMs: 10 }, attempts: 1 });
  const afterFail = await waitJobState(afterFailId, ['completed'], 10000);
  assert(afterFail.job.returnvalue?.message === 'still-alive', 'worker: continues processing after failed jobs', JSON.stringify(afterFail.job.returnvalue));

  // 5. Graceful shutdown marks worker offline and exits 0.
  for (const w of workers) {
    if (typeof w.child.send === 'function' && w.child.connected) {
      w.child.send({ type: 'shutdown' });
    }
  }
  const exitResults = await Promise.all(workers.map((w) => waitForExit(w, 15000)));
  assert(exitResults.every((r) => r.code === 0), 'worker: graceful shutdown exits with code 0', JSON.stringify(exitResults));
  const offlineRows = await sql`select worker_id, status, stopped_at from worker_instances where worker_id = any(${workerIds})`;
  assert(
    offlineRows.length === 3 && offlineRows.every((r) => r.status === 'offline' && r.stopped_at),
    'worker: shutdown heartbeat marks offline with stopped_at',
    JSON.stringify(offlineRows)
  );
  const healthAfter = await api('GET', '/api/internal/workers/health');
  assert(
    healthAfter.status === 200 &&
      healthAfter.json?.data?.summary?.active === 0 &&
      healthAfter.json?.data?.summary?.offline >= 3,
    'health: summary reflects offline workers and queue stats',
    JSON.stringify(healthAfter.json?.data?.summary)
  );

  // 6. Job timeout enforced by worker wrapper.
  const timeoutWorkerId = `phase1-check-timeout-${Date.now()}`;
  createdWorkerIds.push(timeoutWorkerId);
  const timeoutWorker = spawnWorker({
    workerId: timeoutWorkerId,
    extraEnv: { WORKER_JOB_TIMEOUT_MS: '1000', WORKER_POLL_INTERVAL: '500' }
  });
  await waitFor(
    async () => {
      const rows = await sql`select worker_id from worker_instances where worker_id = ${timeoutWorkerId} and status = 'active'`;
      return rows.length > 0;
    },
    { timeoutMs: 15000, label: 'timeout worker registered' }
  );
  await sleep(300);
  const timeoutJobId = await enqueueTestJob({ data: { sleepMs: 3000 }, attempts: 1 });
  const timeoutFailed = await waitJobState(timeoutJobId, ['failed'], 12000);
  assert(String(timeoutFailed.job.failedReason ?? '').includes('JOB_TIMEOUT'), 'worker: job timeout enforced', String(timeoutFailed.job.failedReason));
  if (typeof timeoutWorker.child.send === 'function' && timeoutWorker.child.connected) {
    timeoutWorker.child.send({ type: 'shutdown' });
  }
  const timeoutExit = await waitForExit(timeoutWorker, 15000);
  assert(timeoutExit.code === 0, 'worker: timeout worker graceful shutdown', JSON.stringify(timeoutExit));

  // 7. Startup configuration and Redis failure are explicit, not silent.
  const badConfigWorkerId = `phase1-check-badcfg-${Date.now()}`;
  createdWorkerIds.push(badConfigWorkerId);
  const badConfig = spawnWorker({ workerId: badConfigWorkerId, extraEnv: { WORKER_CONCURRENCY: 'abc' }, ipc: false });
  const badConfigExit = await waitForExit(badConfig, 10000);
  assert(
    badConfigExit.code === 1 && badConfig.logs.join('').includes('Invalid worker configuration'),
    'worker: invalid env configuration fails fast',
    JSON.stringify(badConfigExit)
  );

  const badRedisWorkerId = `phase1-check-badredis-${Date.now()}`;
  createdWorkerIds.push(badRedisWorkerId);
  const badRedis = spawnWorker({ workerId: badRedisWorkerId, extraEnv: { REDIS_URL: 'redis://127.0.0.1:1/0' }, ipc: false });
  const badRedisExit = await waitForExit(badRedis, 10000);
  assert(
    badRedisExit.code === 1 && badRedis.logs.join('').includes('startup redis connection failed'),
    'worker: unreachable Redis fails fast with explicit error',
    JSON.stringify(badRedisExit)
  );

  // 8. Public site remains available (website independent of workers).
  const pageRes = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(15000) });
  assert(pageRes.status === 200, 'web: public page serves independently of workers', `status=${pageRes.status}`);
}

function hashToken(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

async function q_deleteOldTestRows() {
  await sql`delete from worker_heartbeats where worker_id like ${'phase1-check-%'}`;
  await sql`delete from worker_instances where worker_id like ${'phase1-check-%'}`;
}

try {
  await main();
} catch (err) {
  failed += 1;
  console.error('FATAL', err && err.stack ? err.stack : err);
} finally {
  await cleanup();
}
console.log(`\nPhase 1 checks: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
