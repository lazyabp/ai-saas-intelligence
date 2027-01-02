// Phase 4 integration checks: scheduled monitoring, snapshots, change
// detection, review workflow, historical price versioning, stale-run recovery
// and resilience. Spawns production Next.js servers (queued execution mode) and
// real worker processes, creates isolated fixture rows, verifies every Phase 4
// evidence item, and cleans up all rows / queue jobs / processes / temp files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import ts from 'typescript';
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
const authSecret = envValue('AUTH_SECRET');
const dbUrl = envValue('POSTGRES_URL');
const workerToken = envValue('WORKER_API_KEY');
const redisUrl = envValue('REDIS_URL');
if (!authSecret) throw new Error('AUTH_SECRET missing in .env');
if (!dbUrl) throw new Error('POSTGRES_URL missing in .env');
if (!workerToken) throw new Error('WORKER_API_KEY missing in worker/.env (or legacy .env)');
if (!redisUrl) throw new Error('REDIS_URL missing in .env');

const workerEntry = path.resolve(rootDir, 'worker/dist/worker/src/index.js');
if (!fs.existsSync(workerEntry)) {
  throw new Error(`Worker build missing: ${workerEntry}; run pnpm worker:build`);
}
if (!fs.existsSync(path.join(rootDir, '.next', 'BUILD_ID'))) {
  throw new Error('Production build missing (.next/BUILD_ID); run pnpm build first');
}

const require = createRequire(import.meta.url);
const moduleCache = new Map();
function loadTs(absPath) {
  if (moduleCache.has(absPath)) return moduleCache.get(absPath).exports;
  const src = fs.readFileSync(absPath, 'utf8');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  });
  const mod = { exports: {} };
  moduleCache.set(absPath, mod);
  const localRequire = (spec) => {
    if (spec.startsWith('@/')) {
      const base = path.join(rootDir, spec.slice(2));
      if (fs.existsSync(`${base}.ts`)) return loadTs(`${base}.ts`);
      if (fs.existsSync(path.join(base, 'index.ts'))) return loadTs(path.join(base, 'index.ts'));
    }
    if (spec.startsWith('.')) {
      const base = path.resolve(path.dirname(absPath), spec);
      if (fs.existsSync(`${base}.ts`)) return loadTs(`${base}.ts`);
      if (fs.existsSync(path.join(base, 'index.ts'))) return loadTs(path.join(base, 'index.ts'));
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', outputText)(localRequire, mod, mod.exports);
  return mod.exports;
}

const { PARSERS, DEFAULT_OFFICIAL_PRICING_URLS } = loadTs(
  path.join(rootDir, 'lib/collection/parsers/index.ts')
);
const { candidateHashOf, contentHashOf } = loadTs(
  path.join(rootDir, 'lib/collection/validation.ts')
);
const {
  computeBackoffDelayMs,
  BACKOFF_BASE_DELAY_MS,
  BACKOFF_MAX_DELAY_MS,
  BACKOFF_JITTER_RATIO,
  CUSTOM_BACKOFF_TYPE,
  DEFAULT_MAX_ATTEMPTS
} = loadTs(path.join(rootDir, 'lib/jobs/contracts.ts'));

const fixtureDir = path.join(rootDir, 'fixtures/collection');
const runId = Date.now().toString(36);
const tempFixtureDir = path.join(rootDir, `.tmp-phase4-fixtures-${runId}`);
fs.mkdirSync(tempFixtureDir, { recursive: true });
fs.copyFileSync(
  path.join(fixtureDir, 'openai.html'),
  path.join(tempFixtureDir, 'openai.html')
);

const serverPort = 3104;
const baseUrl = `http://localhost:${serverPort}`;
const sql = postgres(dbUrl, { max: 2 });
const queueConn = new IORedis(redisUrl, {
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
  retryStrategy: () => null
});
const queue = new Queue('ai-collection-jobs', { connection: queueConn });

const children = [];
const trackedBullJobIds = new Set();
const createdWorkerIds = [];
const tempWorkerId = `phase4-check-temp-${runId}`;
createdWorkerIds.push(tempWorkerId);
let supplierId = null;
let sourceId = null;
let modelId = null;

let passed = 0;
let failed = 0;

function assert(a, b, detail = '') {
  let condition;
  let name;
  if (typeof a === 'string' && typeof b !== 'string') {
    name = a;
    condition = Boolean(b);
  } else {
    condition = Boolean(a);
    name = b;
  }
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

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
function tokenFor(id) {
  const header = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({
    user: { id },
    expires: new Date(Date.now() + 86400000).toISOString(),
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 86400
  });
  return `${header}.${payload}.${createHmac('sha256', authSecret)
    .update(`${header}.${payload}`)
    .digest('base64url')}`;
}

async function api(method, routePath, options = {}) {
  const base = options.baseUrl ?? baseUrl;
  const headers = { ...(options.headers ?? {}) };
  if (options.sessionToken) headers.cookie = `session=${options.sessionToken}`;
  if (options.workerToken) headers.authorization = `Bearer ${options.workerToken}`;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${routePath}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(options.timeoutMs ?? 20000)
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

function spawnChild(name, args, extraEnv) {
  const env = { ...process.env, ...extraEnv };
  const child = spawn(process.execPath, args, {
    cwd: rootDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true
  });
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));
  const exitPromise = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  const info = { name, child, logs, exitPromise };
  children.push(info);
  return info;
}

async function stopChild(info, timeoutMs = 10000) {
  if (!info || !info.child || info.child.exitCode !== null) return;
  try {
    if (info.child.connected && typeof info.child.send === 'function') {
      info.child.send({ type: 'shutdown' });
    } else {
      info.child.kill();
    }
  } catch {
    try {
      info.child.kill();
    } catch {
      // ignore
    }
  }
  const result = await Promise.race([
    info.exitPromise,
    sleep(timeoutMs).then(() => ({ code: 'TIMEOUT', signal: null }))
  ]);
  if (result.code === 'TIMEOUT') {
    try {
      info.child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  return result;
}

function spawnProdServer(port, extraEnv = {}) {
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    COLLECTION_EXECUTION_MODE: 'queued',
    COLLECTION_FIXTURE_DIR: fixtureDir,
    COLLECTION_SCHEDULER_ENABLED: '1',
    COLLECTION_STALE_RUN_MS: '1000',
    INTERNAL_API_URL: `http://localhost:${port}`,
    ...extraEnv
  };
  return spawnChild(
    `server-${port}`,
    [path.resolve(rootDir, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port)],
    env
  );
}

function spawnWorker(name, { concurrency = 1, fixture } = {}) {
  const workerId = `phase4-check-${name}-${runId}`;
  createdWorkerIds.push(workerId);
  const info = spawnChild(name, [workerEntry], {
    WORKER_ID: workerId,
    WORKER_API_KEY: workerToken,
    REDIS_URL: redisUrl,
    INTERNAL_API_URL: baseUrl,
    WORKER_CONCURRENCY: String(concurrency),
    WORKER_PROVIDER_LIMIT: '1',
    WORKER_POLL_INTERVAL: '300',
    WORKER_SHUTDOWN_TIMEOUT: '10000',
    WORKER_JOB_TIMEOUT_MS: '30000',
    COLLECTION_FIXTURE_DIR: fixture ?? fixtureDir
  });
  return { ...info, workerId };
}

async function waitServer(base, adminToken, label) {
  await waitFor(
    async () => {
      try {
        const res = await api('GET', '/api/v1/admin/schedules', {
          baseUrl: base,
          sessionToken: adminToken,
          timeoutMs: 4000
        });
        return res.status === 200;
      } catch {
        return false;
      }
    },
    { timeoutMs: 60000, intervalMs: 400, label }
  );
}

async function waitWorkerRegistered(workerId, label) {
  await waitFor(
    async () => {
      const rows = await sql`
        select worker_id from worker_instances
        where worker_id = ${workerId} and status = 'active'`;
      return rows.length > 0;
    },
    { timeoutMs: 20000, label }
  );
}

async function createJob(body) {
  const res = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body
  });
  if (res.status !== 201 || !res.json?.data?.job?.id) {
    throw new Error(`Failed to create job ${body.jobType}: ${res.status} ${res.text}`);
  }
  const job = res.json.data.job;
  if (job.bullJobId) trackedBullJobIds.add(job.bullJobId);
  return job;
}

async function waitJobDone(jobId, { timeoutMs = 40000, label = `job ${jobId}` } = {}) {
  return waitFor(
    async () => {
      const res = await api('GET', `/api/v1/admin/collection-jobs/${jobId}`, {
        sessionToken: adminToken
      });
      const data = res.json?.data;
      if (data?.job && ['completed', 'failed', 'dead_letter', 'cancelled'].includes(data.job.status)) {
        return data;
      }
      return null;
    },
    { timeoutMs, intervalMs: 250, label }
  );
}

async function pendingCandidateCount(source, extraWhere = '') {
  const rows = await sql`
    select count(*)::int as n from ai_change_candidates
    where source_id = ${Number(source)} and status = 'pending'`;
  return rows[0]?.n ?? 0;
}

async function snapshotCount(source) {
  const rows = await sql`select count(*)::int as n from ai_price_snapshots where source_id = ${Number(source)}`;
  return rows[0]?.n ?? 0;
}

async function scheduleJobsForSource(id) {
  return sql`
    select id, status, idempotency_key, scheduled_at, bull_job_id, payload
    from collection_jobs
    where source_id = ${Number(id)} and job_type = 'scheduled_collection'
    order by id asc`;
}

async function cleanup() {
  for (const info of [...children].reverse()) {
    await stopChild(info);
  }
  try {
    const bullIds = new Set(trackedBullJobIds);
    if (supplierId) {
      const rows = await sql`
        select bull_job_id from collection_jobs
        where supplier_id = ${supplierId} and bull_job_id is not null`;
      for (const row of rows) if (row.bull_job_id) bullIds.add(row.bull_job_id);
    }
    for (const id of bullIds) {
      try {
        await queue.remove(id);
      } catch {
        // ignore
      }
    }
  } catch (err) {
    console.error('cleanup queue error:', err && err.stack ? err.stack : err);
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
    const allWorkerIds = [...new Set(createdWorkerIds)];
    if (allWorkerIds.length > 0) {
      await sql`delete from worker_heartbeats where worker_id = any(${allWorkerIds})`;
      await sql`delete from worker_instances where worker_id = any(${allWorkerIds})`;
    }
    if (supplierId) {
      const supId = supplierId;
      await sql.begin(async (tx) => {
        await tx`SET LOCAL session_replication_role = 'replica'`;
        await tx`delete from ai_review_logs where candidate_id in (select id from ai_change_candidates where supplier_id = ${supId})`;
        await tx`delete from ai_change_candidates where supplier_id = ${supId}`;
        await tx`delete from ai_price_conditions where price_id in (select id from ai_price_versions where supplier_id = ${supId})`;
        await tx`delete from ai_price_versions where supplier_id = ${supId}`;
        await tx`delete from collection_job_logs where job_id in (select id from collection_jobs where supplier_id = ${supId})`;
        await tx`delete from collection_jobs where supplier_id = ${supId}`;
        await tx`delete from ai_price_snapshots where source_id in (select id from ai_price_sources where supplier_id = ${supId})`;
        await tx`delete from ai_collection_runs where supplier_id = ${supId}`;
        await tx`delete from ai_models where supplier_id = ${supId}`;
        await tx`delete from ai_price_sources where supplier_id = ${supId}`;
        await tx`delete from ai_suppliers where id = ${supId}`;
      });
    }
  } catch (err) {
    console.error('cleanup DB error:', err && err.stack ? err.stack : err);
  }
  try {
    fs.rmSync(tempFixtureDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
  try {
    await sql.end();
  } catch {
    // ignore
  }
}

let adminToken = '';
let normalToken = '';

// Parsed fixture expectations.
const baselineRaw = fs.readFileSync(path.join(fixtureDir, 'openai.html'), 'utf8');
const pageChangedRaw = fs.readFileSync(path.join(fixtureDir, 'openai-page-changed.html'), 'utf8');
const priceChangedRaw = fs.readFileSync(path.join(fixtureDir, 'openai-price-changed.html'), 'utf8');
const baselineParsed = PARSERS.openai.parse(baselineRaw, {
  sourceUrl: DEFAULT_OFFICIAL_PRICING_URLS.openai,
  contentType: 'text/html; charset=utf-8'
});
const priceChangedParsed = PARSERS.openai.parse(priceChangedRaw, {
  sourceUrl: DEFAULT_OFFICIAL_PRICING_URLS.openai,
  contentType: 'text/html; charset=utf-8'
});
const baselineAlphaInput = baselineParsed.candidates.find(
  (c) => c.rawModelId === 'fixture-openai-alpha' && c.rateType === 'input_tokens'
);
const priceChangedAlphaInput = priceChangedParsed.candidates.find(
  (c) => c.rawModelId === 'fixture-openai-alpha' && c.rateType === 'input_tokens'
);
if (!baselineAlphaInput || !priceChangedAlphaInput) {
  throw new Error('Expected alpha input candidates in OpenAI fixtures');
}
const baselineAlphaHash = candidateHashOf(baselineAlphaInput);
const priceChangedAlphaHash = candidateHashOf(priceChangedAlphaInput);
const baselineHashes = new Set(baselineParsed.candidates.map((c) => candidateHashOf(c)));
const priceChangedNewHashes = new Set(
  priceChangedParsed.candidates
    .map((c) => candidateHashOf(c))
    .filter((hash) => !baselineHashes.has(hash))
);

async function main() {
  const users = await sql`
    select id, platform_role from users where deleted_at is null order by id`;
  const adminId = users.find((u) => u.platform_role === 'admin')?.id;
  if (!adminId) throw new Error('Need an existing admin user');
  const normalUserId = users.find((u) => u.platform_role !== 'admin')?.id;
  if (!normalUserId) throw new Error('Need an existing non-admin user');
  adminToken = tokenFor(adminId);
  const normalTokenLocal = tokenFor(normalUserId);
  normalToken = normalTokenLocal;

  // Clean leftovers from interrupted runs.
  await sql`delete from worker_heartbeats where worker_id like 'phase4-check-%'`;
  await sql`delete from worker_instances where worker_id like 'phase4-check-%'`;
  const existingOpenAI = await sql`select id from ai_suppliers where slug = 'openai'`;
  if (existingOpenAI.length > 0) {
    throw new Error(
      'Fixture setup expects no existing supplier with slug "openai"; found id ' +
        existingOpenAI[0].id
    );
  }

  const server = spawnProdServer(serverPort);
  await waitServer(baseUrl, adminToken, 'phase4 production server ready');

  // ---------------------------------------------------------------
  // 1. Fixture provider/source/model setup + schedule generation
  // ---------------------------------------------------------------
  const supRes = await api('POST', '/api/intelligence/admin/providers', {
    sessionToken: adminToken,
    body: {
      slug: 'openai',
      name: `Phase4 Fixture OpenAI ${runId}`,
      website: 'https://openai.com/',
      pricingUrl: DEFAULT_OFFICIAL_PRICING_URLS.openai,
      providerCategory: 'api',
      supportedModalities: ['text'],
      verificationStatus: 'verified'
    }
  });
  supplierId = supRes.json?.data?.id ?? null;
  assert(supRes.status === 201 && supplierId, 'setup: fixture supplier created', JSON.stringify(supRes));
  if (!supplierId) throw new Error('Supplier setup failed');

  const srcRes = await api('POST', '/api/intelligence/admin/sources', {
    sessionToken: adminToken,
    body: {
      supplierId,
      url: DEFAULT_OFFICIAL_PRICING_URLS.openai,
      title: 'Phase4 Fixture pricing page',
      sourceType: 'pricing_page',
      isActive: true,
      fetchIntervalSeconds: 3600
    }
  });
  sourceId = srcRes.json?.data?.id ?? null;
  assert(srcRes.status === 201 && sourceId, 'setup: fixture source created', JSON.stringify(srcRes));
  if (!sourceId) throw new Error('Source setup failed');

  const modelRes = await api('POST', '/api/intelligence/admin/models', {
    sessionToken: adminToken,
    body: {
      supplierId,
      modelId: 'fixture-openai-alpha',
      slug: `fixture-openai-alpha-${runId}`,
      modelName: 'Phase4 Fixture Alpha',
      modality: 'text'
    }
  });
  modelId = modelRes.json?.data?.id ?? null;
  assert(modelRes.status === 201 && modelId, 'setup: fixture model created', JSON.stringify(modelRes));

  // Source creation hook generated exactly one deterministic scheduled job.
  const sched1 = await scheduleJobsForSource(sourceId);
  const job1 = sched1.find((j) => j.status === 'queued');
  assert(
    sched1.length === 1 &&
      job1 &&
      job1.idempotency_key.startsWith(`schedule:${sourceId}:openai:i3600:`) &&
      typeof job1.bull_job_id === 'string' &&
      job1.payload?.supplierSlug === 'openai' &&
      job1.payload?.sourceId === sourceId &&
      new Date(job1.scheduled_at).getTime() > Date.now() + 30 * 60_000,
    'scheduler: source create generates delayed scheduled_collection job',
    JSON.stringify(sched1)
  );
  if (job1?.bull_job_id) trackedBullJobIds.add(job1.bull_job_id);
  if (job1) {
    const queueJob = await queue.getJob(job1.bull_job_id);
    const state = queueJob ? await queueJob.getState() : null;
    assert(
      state === 'delayed' &&
        queueJob?.name === 'scheduled_collection' &&
        queueJob?.opts?.backoff?.type === CUSTOM_BACKOFF_TYPE,
      'scheduler: BullMQ delayed job has deterministic id + exponential-jitter backoff',
      JSON.stringify({ state, name: queueJob?.name, opts: queueJob?.opts })
    );
  }

  const schedulesAuth = await api('GET', '/api/v1/admin/schedules', { sessionToken: normalToken });
  const schedulesUnauth = await api('GET', '/api/v1/admin/schedules');
  const schedulesOk = await api('GET', '/api/v1/admin/schedules', { sessionToken: adminToken });
  const schedItem = (schedulesOk.json?.data?.sources ?? []).find((s) => s.sourceId === sourceId);
  assert(
    schedulesAuth.status === 403 &&
      schedulesUnauth.status === 401 &&
      schedulesOk.status === 200 &&
      schedItem?.eligible === true &&
      Number(schedItem?.nextJobId) === Number(job1?.id) &&
      schedItem?.nextJobStatus === 'queued' &&
      schedulesOk.json?.data?.summary?.scheduledQueued >= 1,
    'scheduler: schedule overview API reports queued schedule and requires admin',
    JSON.stringify({ schedulesOkStatus: schedulesOk.status, schedulesAuthStatus: schedulesAuth.status, schedulesUnauthStatus: schedulesUnauth.status, schedItem, job1Id: job1?.id, summary: schedulesOk.json?.data?.summary })
  );

  // Idempotent sync: repeated syncAllSchedules does not create duplicates.
  const sync1 = await api('POST', '/api/v1/admin/schedules/sync', {
    sessionToken: adminToken,
    body: { reason: 'phase4_sync_test' }
  });
  const schedAfterSync1 = await scheduleJobsForSource(sourceId);
  const itemAfterSync1 = sync1.json?.data?.results?.find((r) => r.sourceId === sourceId);
  assert(
    sync1.status === 200 &&
      itemAfterSync1?.action === 'unchanged' &&
      itemAfterSync1?.detail === 'SCHEDULE_CURRENT' &&
      schedAfterSync1.length === 1 &&
      schedAfterSync1[0].id === job1?.id,
    'scheduler: repeated sync dedupes (unchanged, single job)',
    JSON.stringify({ sync1: sync1.json?.data, schedAfterSync1 })
  );

  // Resync on source update: old job cancelled, new job reflects new interval.
  const patch7200 = await api('PATCH', `/api/intelligence/admin/sources/${sourceId}`, {
    sessionToken: adminToken,
    body: { fetchIntervalSeconds: 7200 }
  });
  const schedAfter7200 = await scheduleJobsForSource(sourceId);
  const cancelledJob1 = schedAfter7200.find((j) => j.id === job1?.id);
  const job2 = schedAfter7200.find((j) => j.status === 'queued');
  assert(
    patch7200.status === 200 &&
      cancelledJob1?.status === 'cancelled' &&
      cancelledJob1?.idempotency_key.startsWith(`schedule:${sourceId}:openai:i3600:`) &&
      job2 &&
      job2.id !== job1?.id &&
      job2.idempotency_key.startsWith(`schedule:${sourceId}:openai:i7200:`) &&
      job2.payload?.scheduledAt === new Date(job2.scheduled_at).toISOString(),
    'scheduler: source update resyncs (cancels old, creates interval job)',
    JSON.stringify({ patch7200, schedAfter7200 })
  );
  if (job2?.bull_job_id) trackedBullJobIds.add(job2.bull_job_id);
  if (job1?.bull_job_id) {
    const oldQueueJob = await queue.getJob(job1.bull_job_id);
    assert(!oldQueueJob, 'scheduler: cancelled job removed from BullMQ', String(Boolean(oldQueueJob)));
  }

  // Deactivation cancels queued schedule; reactivation reschedules.
  const patchInactive = await api('PATCH', `/api/intelligence/admin/sources/${sourceId}`, {
    sessionToken: adminToken,
    body: { isActive: false }
  });
  const schedInactive = await scheduleJobsForSource(sourceId);
  const overviewInactive = await api('GET', '/api/v1/admin/schedules', { sessionToken: adminToken });
  const inactiveItem = (overviewInactive.json?.data?.sources ?? []).find(
    (s) => s.sourceId === sourceId
  );
  assert(
    patchInactive.status === 200 &&
      schedInactive.filter((j) => ['queued', 'active'].includes(j.status)).length === 0 &&
      schedInactive.find((j) => j.id === job2?.id)?.status === 'cancelled' &&
      inactiveItem?.eligible === false &&
      inactiveItem?.eligibilityReason === 'SOURCE_INACTIVE' &&
      inactiveItem?.nextJobId === null,
    'scheduler: deactivated source cancels schedule and overview reports ineligible',
    JSON.stringify({ schedInactive, inactiveItem })
  );

  const patchActive = await api('PATCH', `/api/intelligence/admin/sources/${sourceId}`, {
    sessionToken: adminToken,
    body: { isActive: true, fetchIntervalSeconds: 2 }
  });
  const schedActive = await scheduleJobsForSource(sourceId);
  const job4 = schedActive.find((j) => j.status === 'queued');
  assert(
    patchActive.status === 200 &&
      job4 &&
      job4.idempotency_key.startsWith(`schedule:${sourceId}:openai:i2:`),
    'scheduler: reactivation with short interval creates due schedule',
    JSON.stringify(schedActive)
  );
  if (job4?.bull_job_id) trackedBullJobIds.add(job4.bull_job_id);

  // ---------------------------------------------------------------
  // 2. Scheduled collection end-to-end (two workers)
  // ---------------------------------------------------------------
  const workerA = spawnWorker('worker-a', { concurrency: 2 });
  const workerB = spawnWorker('worker-b', { concurrency: 2 });
  await waitWorkerRegistered(workerA.workerId, 'worker A registered');
  await waitWorkerRegistered(workerB.workerId, 'worker B registered');

  const schedCompleted = await waitJobDone(job4.id, {
    timeoutMs: 40000,
    label: 'scheduled collection job completed'
  });
  assert(
    schedCompleted.job.status === 'completed' &&
      schedCompleted.job.jobType === 'scheduled_collection' &&
      schedCompleted.job.workerId &&
      schedCompleted.logs.some((l) => l.stage === 'result'),
    'scheduled: real worker completes scheduled_collection job',
    JSON.stringify(schedCompleted.job)
  );
  const [schedRunRow] = await sql`
    select r.id, r.trigger_type, r.status, r.content_changed, r.candidates_created,
           s.content_hash, s.parse_status
    from collection_jobs j
    join ai_collection_runs r on r.id = j.collection_run_id
    left join ai_price_snapshots s on s.collection_run_id = r.id
    where j.id = ${job4.id}
    order by s.id desc limit 1`;
  assert(
    schedRunRow?.trigger_type === 'scheduled' &&
      schedRunRow?.status === 'completed' &&
      schedRunRow?.content_hash === contentHashOf(baselineRaw) &&
      schedRunRow?.parse_status === 'parsed' &&
      schedRunRow?.content_changed === true,
    'scheduled: run triggerType=scheduled with parsed snapshot + baseline content hash',
    JSON.stringify(schedRunRow)
  );
  const pendingAfterSched = await pendingCandidateCount(sourceId);
  const pendingHashesAfterSched = await sql`
    select candidate_hash from ai_change_candidates
    where source_id = ${sourceId} and status = 'pending'`;
  assert(
    pendingAfterSched === baselineParsed.candidates.length &&
      pendingHashesAfterSched.length === baselineParsed.candidates.length,
    'scheduled: parsed collection persists pending candidates only (no auto publish)',
    JSON.stringify({ pendingAfterSched, expected: baselineParsed.candidates.length })
  );
  const versionsAfterSched = await sql`
    select count(*)::int as n from ai_price_versions where supplier_id = ${supplierId}`;
  assert(
    versionsAfterSched[0]?.n === 0,
    'scheduled: price versions remain empty until admin approval',
    JSON.stringify(versionsAfterSched)
  );
  const [sourceAfterSched] = await sql`
    select last_fetched_at from ai_price_sources where id = ${sourceId}`;
  assert(Boolean(sourceAfterSched?.last_fetched_at), 'scheduled: source last_fetched_at updated');

  // Completion hook generated the next recurring job while scheduler enabled.
  const periodicNext = await waitFor(
    async () => {
      const rows = await scheduleJobsForSource(sourceId);
      return rows.find((j) => j.status === 'queued' && j.id !== job4.id) ?? null;
    },
    { timeoutMs: 10000, intervalMs: 200, label: 'next scheduled job generated' }
  );
  assert(
    Boolean(periodicNext) && periodicNext.idempotency_key.startsWith(`schedule:${sourceId}:openai:i2:`),
    'scheduler: completed scheduled job generates next recurring cycle',
    JSON.stringify(periodicNext)
  );
  if (periodicNext?.bull_job_id) trackedBullJobIds.add(periodicNext.bull_job_id);

  // Quiet the recurring schedule while we run controlled single-fixture tests.
  const patchQuiet = await api('PATCH', `/api/intelligence/admin/sources/${sourceId}`, {
    sessionToken: adminToken,
    body: { fetchIntervalSeconds: 3600 }
  });
  const quietQueued = await waitFor(
    async () => {
      const rows = await scheduleJobsForSource(sourceId);
      const queued = rows.filter((j) => j.status === 'queued');
      const active = rows.filter((j) => j.status === 'active');
      if (queued.length === 1 && active.length === 0 && queued[0].idempotency_key.includes(':i3600:')) {
        return queued[0];
      }
      return null;
    },
    { timeoutMs: 15000, intervalMs: 250, label: 'schedule quieted to 3600s' }
  );
  assert(
    patchQuiet.status === 200 && quietQueued && quietQueued.idempotency_key.includes(':i3600:'),
    'scheduler: interval update quiets recurring chain (single future job)',
    JSON.stringify(quietQueued)
  );
  if (quietQueued?.bull_job_id) trackedBullJobIds.add(quietQueued.bull_job_id);

  // Stop long-running workers; use single fixture worker from here on.
  await stopChild(workerA);
  await stopChild(workerB);
  assert(
    workerA.child.exitCode === 0 && workerB.child.exitCode === 0,
    'workers: graceful shutdown exit 0',
    JSON.stringify({ a: workerA.child.exitCode, b: workerB.child.exitCode })
  );

  const fixtureWorker = spawnWorker('fixture-worker', { concurrency: 1, fixture: tempFixtureDir });
  await waitWorkerRegistered(fixtureWorker.workerId, 'fixture worker registered');

  // ---------------------------------------------------------------
  // 3. Human review workflow + page-hash-only vs parsed price change
  // ---------------------------------------------------------------
  // Approve baseline alpha input candidate -> published version 1.
  const baselineCandidateRows = await sql`
    select id, model_id, change_type, status, proposed_price
    from ai_change_candidates
    where source_id = ${sourceId} and status = 'pending' and candidate_hash = ${baselineAlphaHash}`;
  assert(
    baselineCandidateRows.length === 1 &&
      baselineCandidateRows[0].model_id === modelId &&
      baselineCandidateRows[0].change_type === 'new',
    'review: baseline candidate linked to model and pending',
    JSON.stringify(baselineCandidateRows)
  );
  const approveBaseline = await api(
    'POST',
    `/api/intelligence/admin/candidates/${baselineCandidateRows[0].id}/review`,
    {
      sessionToken: adminToken,
      body: { decision: 'approved', modelId, reason: 'phase4 baseline approval' }
    }
  );
  const version1Id = approveBaseline.json?.data?.resultingPriceVersionId ?? null;
  assert(
    approveBaseline.status === 200 &&
      approveBaseline.json?.data?.decision === 'approved' &&
      typeof version1Id === 'number' &&
      version1Id > 0,
    'review: approve baseline candidate creates published price version',
    JSON.stringify(approveBaseline)
  );
  const [version1] = await sql`
    select id, model_id, amount, version_number, publication_status,
           verification_status, effective_from, effective_to, parent_version_id
    from ai_price_versions where id = ${version1Id}`;
  assert(
    version1 &&
      version1.publication_status === 'published' &&
      version1.verification_status === 'verified' &&
      version1.version_number === 1 &&
      version1.effective_to === null &&
      version1.parent_version_id === null,
    'review: approved version is published, verified, open-ended v1',
    JSON.stringify(version1)
  );

  // Page-hash-only editorial change creates NO price change/candidate.
  fs.copyFileSync(
    path.join(fixtureDir, 'openai-page-changed.html'),
    path.join(tempFixtureDir, 'openai.html')
  );
  const pendingBeforePageChange = await pendingCandidateCount(sourceId);
  const pageJob = await createJob({
    jobType: 'manual_collection',
    supplierSlug: 'openai',
    idempotencyKey: `phase4-check-page-${runId}`,
    payload: { supplierSlug: 'openai' }
  });
  const pageDone = await waitJobDone(pageJob.id, { label: 'page-hash-only job completed' });
  const pageSnapshotRows = await sql`
    select content_hash, parse_status from ai_price_snapshots
    where collection_run_id = ${pageDone.job.collectionRunId} order by id desc limit 1`;
  const pageRunRow = await sql`
    select status, content_changed, candidates_created from ai_collection_runs
    where id = ${pageDone.job.collectionRunId}`;
  const pendingAfterPage = await pendingCandidateCount(sourceId);
  const versionsAfterPage = await sql`
    select count(*)::int as n from ai_price_versions where supplier_id = ${supplierId}`;
  const pageResultLogs = await sql`
    select metadata from collection_job_logs
    where job_id = ${pageJob.id} and stage = 'result' order by id desc limit 1`;
  assert(
    pageDone.job.status === 'completed' &&
      pageSnapshotRows[0]?.content_hash === contentHashOf(pageChangedRaw) &&
      pageRunRow[0]?.content_changed === true &&
      pageResultLogs[0]?.metadata?.candidatesCreated === 0 &&
      pendingAfterPage === pendingBeforePageChange &&
      versionsAfterPage[0]?.n === 1,
    'page-hash-only: content hash changed but no price change/candidate/publication created',
    JSON.stringify({ pageSnapshotRows, pageRunRow, pendingBeforePageChange, pendingAfterPage, versionsAfterPage })
  );

  // Parsed price change creates exactly one pending candidate per new hash.
  fs.copyFileSync(
    path.join(fixtureDir, 'openai-price-changed.html'),
    path.join(tempFixtureDir, 'openai.html')
  );
  const pendingBeforePriceChange = await pendingCandidateCount(sourceId);
  const priceJob = await createJob({
    jobType: 'manual_collection',
    supplierSlug: 'openai',
    idempotencyKey: `phase4-check-price-${runId}`,
    payload: { supplierSlug: 'openai' }
  });
  const priceDone = await waitJobDone(priceJob.id, { label: 'parsed price change job completed' });
  const priceLogRows = await sql`
    select metadata from collection_job_logs
    where job_id = ${priceJob.id} and stage = 'result' order by id desc limit 1`;
  const newPendingRows = await sql`
    select id, candidate_hash, change_type, model_id, proposed_price, status
    from ai_change_candidates
    where source_id = ${sourceId} and status = 'pending' and candidate_hash = any(${[...priceChangedNewHashes]})`;
  const versionsAfterPriceChange = await sql`
    select count(*)::int as n from ai_price_versions where supplier_id = ${supplierId}`;
  assert(
    priceDone.job.status === 'completed' &&
      priceChangedNewHashes.size === 1 &&
      priceLogRows[0]?.metadata?.candidatesCreated === 1 &&
      newPendingRows.length === 1 &&
      newPendingRows[0].candidate_hash === priceChangedAlphaHash &&
      newPendingRows[0].change_type === 'price_changed' &&
      newPendingRows[0].model_id === modelId &&
      pendingAfterPage + 1 === (await pendingCandidateCount(sourceId)) &&
      versionsAfterPriceChange[0]?.n === 1,
    'price change: parsed delta creates exactly one pending price_changed candidate (not published)',
    JSON.stringify({
      priceLogRows,
      newPendingRows,
      priceChangedNewHashes: [...priceChangedNewHashes],
      before: pendingBeforePriceChange,
      versionsAfterPriceChange
    })
  );

  // Approve price change -> new version + previous effective_to closed.
  const changeCandidateId = newPendingRows[0]?.id;
  const approveChange = await api(
    'POST',
    `/api/intelligence/admin/candidates/${changeCandidateId}/review`,
    {
      sessionToken: adminToken,
      body: { decision: 'approved', reason: 'phase4 price change approval' }
    }
  );
  const version2Id = approveChange.json?.data?.resultingPriceVersionId ?? null;
  const versionsAfterChange = await sql`
    select id, version_number, amount, effective_from, effective_to, parent_version_id,
           publication_status, verification_status
    from ai_price_versions
    where model_id = ${modelId} and rate_type = 'input_tokens'
    order by version_number asc`;
  const closedV1 = versionsAfterChange.find((v) => Number(v.id) === Number(version1Id));
  const openV2 = versionsAfterChange.find((v) => Number(v.id) === Number(version2Id));
  assert(
    approveChange.status === 200 &&
      typeof version2Id === 'number' &&
      version2Id !== version1Id &&
      versionsAfterChange.length === 2 &&
      closedV1?.effective_to !== null &&
      closedV1?.effective_to instanceof Date &&
      openV2?.effective_to === null &&
      openV2?.version_number === 2 &&
      Number(openV2?.parent_version_id) === Number(version1Id) &&
      openV2?.publication_status === 'published' &&
      Number(openV2?.amount) === Number(priceChangedAlphaInput.amount),
    'review: approving price change creates v2 and closes previous effective_to',
    JSON.stringify({ approveChange, versionsAfterChange, version1Id, priceChangedAmount: priceChangedAlphaInput.amount, closedV1, openV2 })
  );

  // Historical price versions remain immutable at DB trigger level.
  let updateBlocked = false;
  let deleteBlocked = false;
  try {
    await sql`update ai_price_versions set amount = '9.999999' where id = ${version1Id}`;
  } catch (err) {
    updateBlocked = String(err?.message ?? err).toLowerCase().includes('immutable');
  }
  try {
    await sql`delete from ai_price_versions where id = ${version1Id}`;
  } catch (err) {
    const message = String(err?.message ?? err).toLowerCase();
    deleteBlocked = message.includes('forbidden') || message.includes('append-only') || message.includes('immutable');
  }
  assert(
    updateBlocked && deleteBlocked,
    'history: DB triggers block overwrite/delete of price versions',
    JSON.stringify({ updateBlocked, deleteBlocked })
  );

  // Reject a pending candidate -> no price change.
  const rejectCandidateRows = await sql`
    select id from ai_change_candidates
    where source_id = ${sourceId} and status = 'pending'
      and proposed_price->>'rawModelId' <> 'fixture-openai-alpha'
    order by id asc limit 1`;
  const rejectId = rejectCandidateRows[0]?.id;
  const rejectRes = await api(
    'POST',
    `/api/intelligence/admin/candidates/${rejectId}/review`,
    {
      sessionToken: adminToken,
      body: { decision: 'rejected', reason: 'phase4 reject test' }
    }
  );
  const versionsAfterReject = await sql`
    select count(*)::int as n from ai_price_versions where supplier_id = ${supplierId}`;
  const [rejectedRow] = await sql`
    select status, resulting_price_version_id from ai_change_candidates where id = ${rejectId}`;
  const reviewLogs = await sql`
    select decision, resulting_price_version_id from ai_review_logs
    where candidate_id = ${rejectId}`;
  assert(
    rejectRes.status === 200 &&
      rejectRes.json?.data?.decision === 'rejected' &&
      rejectRes.json?.data?.resultingPriceVersionId === null &&
      rejectedRow?.status === 'rejected' &&
      rejectedRow?.resulting_price_version_id === null &&
      reviewLogs.length === 1 &&
      reviewLogs[0]?.decision === 'rejected' &&
      versionsAfterReject[0]?.n === 2,
    'review: rejection never creates or modifies price versions',
    JSON.stringify({ rejectRes, rejectedRow, reviewLogs, versionsAfterReject })
  );

  // ---------------------------------------------------------------
  // 4. Duplicate result/job delivery idempotency
  // ---------------------------------------------------------------
  const dupJob = await createJob({
    jobType: 'manual_collection',
    supplierSlug: 'openai',
    scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    idempotencyKey: `phase4-check-dup-${runId}`,
    payload: { supplierSlug: 'openai' }
  });
  const regTemp = await api('POST', '/api/internal/workers/register', {
    workerToken,
    body: {
      workerId: tempWorkerId,
      hostname: 'phase4-check-temp',
      version: '1.0.0',
      concurrency: 1,
      capabilities: { jobTypes: ['manual_collection'], phase: 4 }
    }
  });
  assert(regTemp.status === 200, 'dup: temp worker registered', JSON.stringify(regTemp));
  const startDup = await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: dupJob.bullJobId, worker_id: tempWorkerId, attempt: 1 }
  });
  const dupRunId = startDup.json?.data?.job?.collectionRunId ?? null;
  assert(
    startDup.status === 200 && startDup.json?.data?.duplicate === false && dupRunId,
    'dup: job start creates active workspace',
    JSON.stringify(startDup)
  );
  const startDupAgain = await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: dupJob.bullJobId, worker_id: tempWorkerId, attempt: 1 }
  });
  assert(
    startDupAgain.status === 200 && startDupAgain.json?.data?.duplicate === true,
    'dup: duplicate job start is idempotent',
    JSON.stringify(startDupAgain)
  );
  const dupRaw = `<html><body>phase4 duplicate delivery ${runId}</body></html>`;
  const dupHash = contentHashOf(dupRaw);
  const dupCandidate = {
    rawModelId: `phase4-fixture-dup-${runId}`,
    rawModelName: 'Phase4 Duplicate Fixture',
    rateType: 'input_tokens',
    amount: '0.000321',
    currency: 'USD',
    billingUnit: 'token',
    unitQuantity: '1',
    conditions: [],
    sourceUrl: DEFAULT_OFFICIAL_PRICING_URLS.openai
  };
  const dupCandidateHash = candidateHashOf(dupCandidate);
  const dupResultBody = {
    job_id: dupJob.bullJobId,
    worker_id: tempWorkerId,
    provider_slug: 'openai',
    source_url: DEFAULT_OFFICIAL_PRICING_URLS.openai,
    collected_at: new Date().toISOString(),
    http_status: 200,
    content_hash: dupHash,
    parser_version: 'openai-pricing-v1@1.0.0',
    structured_data: { candidates: [dupCandidate] },
    validation_status: 'valid',
    attempt: 1,
    snapshot: {
      contentType: 'text/html; charset=utf-8',
      rawContent: dupRaw,
      byteSize: Buffer.byteLength(dupRaw, 'utf8')
    }
  };
  const pendingBeforeDup = await pendingCandidateCount(sourceId);
  const snapshotsBeforeDup = await snapshotCount(sourceId);
  const dupRes1 = await api('POST', '/api/internal/workers/results', {
    workerToken,
    body: dupResultBody
  });
  const dupRes2 = await api('POST', '/api/internal/workers/results', {
    workerToken,
    body: dupResultBody
  });
  const dupConflict = await api('POST', '/api/internal/workers/results', {
    workerToken,
    body: { ...dupResultBody, content_hash: 'b'.repeat(64) }
  });
  const pendingAfterDup = await pendingCandidateCount(sourceId);
  const dupCandidateRows = await sql`
    select count(*)::int as n from ai_change_candidates
    where source_id = ${sourceId} and candidate_hash = ${dupCandidateHash} and status = 'pending'`;
  const dupRunSnapshots = await sql`
    select count(*)::int as n from ai_price_snapshots where collection_run_id = ${dupRunId}`;
  const dupResultLogCount = await sql`
    select count(*)::int as n from collection_job_logs
    where job_id = ${dupJob.id} and stage = 'result'`;
  assert(
    dupRes1.status === 200 &&
      dupRes1.json?.data?.accepted === true &&
      dupRes1.json?.data?.duplicate === false &&
      dupRes1.json?.data?.job?.status === 'completed' &&
      dupRes2.status === 200 &&
      dupRes2.json?.data?.duplicate === true &&
      dupConflict.status === 409 &&
      dupConflict.json?.error?.code === 'JOB_ALREADY_FINALIZED' &&
      pendingAfterDup === pendingBeforeDup + 1 &&
      dupCandidateRows[0]?.n === 1 &&
      dupRunSnapshots[0]?.n === 1 &&
      dupResultLogCount[0]?.n === 1,
    'dup: duplicate result delivery creates a single snapshot/candidate/log',
    JSON.stringify({ dupRes1: dupRes1.json?.data, dupRes2: dupRes2.json?.data, dupConflict, dupCandidateRows, dupRunSnapshots, dupResultLogCount })
  );
  assert(
    (await snapshotCount(sourceId)) === snapshotsBeforeDup + 1,
    'dup: only one snapshot row added for the run'
  );

  // A second job delivering the same content/hash creates no duplicate pending candidate.
  const dupJob2 = await createJob({
    jobType: 'manual_collection',
    supplierSlug: 'openai',
    scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    idempotencyKey: `phase4-check-dup2-${runId}`,
    payload: { supplierSlug: 'openai' }
  });
  const startDup2 = await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: dupJob2.bullJobId, worker_id: tempWorkerId, attempt: 1 }
  });
  const dupRun2Id = startDup2.json?.data?.job?.collectionRunId ?? null;
  const dupJob2Res = await api('POST', '/api/internal/workers/results', {
    workerToken,
    body: { ...dupResultBody, job_id: dupJob2.bullJobId }
  });
  const dupCandidateRowsAfter = await sql`
    select count(*)::int as n from ai_change_candidates
    where source_id = ${sourceId} and candidate_hash = ${dupCandidateHash} and status = 'pending'`;
  const dupRun2Snapshots = await sql`
    select count(*)::int as n from ai_price_snapshots where collection_run_id = ${dupRun2Id}`;
  assert(
    dupJob2Res.status === 200 &&
      dupJob2Res.json?.data?.job?.status === 'completed' &&
      dupCandidateRowsAfter[0]?.n === 1 &&
      dupRun2Snapshots[0]?.n === 1 &&
      (await pendingCandidateCount(sourceId)) === pendingAfterDup,
    'dup: second job with same content does not duplicate pending candidate',
    JSON.stringify({ dupJob2Res: dupJob2Res.json?.data, dupCandidateRowsAfter, dupRun2Snapshots })
  );

  // ---------------------------------------------------------------
  // 5. Operational jobs: monitoring_check + failed_job_recovery
  // ---------------------------------------------------------------
  const [sourceFetchedBeforeOps] = await sql`
    select last_fetched_at from ai_price_sources where id = ${sourceId}`;
  const snapshotsBeforeOps = await snapshotCount(sourceId);
  const monitoringJob = await createJob({
    jobType: 'monitoring_check',
    supplierSlug: 'openai',
    idempotencyKey: `phase4-check-monitor-${runId}`,
    payload: { scope: 'all' }
  });
  const monitoringDone = await waitJobDone(monitoringJob.id, { label: 'monitoring_check completed' });
  const monitoringLogs = await sql`
    select stage, level, metadata from collection_job_logs
    where job_id = ${monitoringJob.id} order by id asc`;
  const monitoringResultLog = monitoringLogs.find((l) => l.stage === 'result');
  const [sourceFetchedAfterMonitor] = await sql`
    select last_fetched_at from ai_price_sources where id = ${sourceId}`;
  assert(
    monitoringDone.job.status === 'completed' &&
      monitoringDone.job.workerId &&
      monitoringResultLog?.metadata?.validationStatus === 'valid' &&
      monitoringResultLog?.metadata?.persisted === 'job_state_and_log_only' &&
      (await snapshotCount(sourceId)) === snapshotsBeforeOps &&
      String(sourceFetchedAfterMonitor?.last_fetched_at) === String(sourceFetchedBeforeOps?.last_fetched_at),
    'monitoring_check: worker job completes with validated result and no run/snapshot side effects',
    JSON.stringify({ monitoringDone: monitoringDone.job, monitoringResultLog })
  );

  const recoveryJob = await createJob({
    jobType: 'failed_job_recovery',
    supplierSlug: 'openai',
    idempotencyKey: `phase4-check-recovery-${runId}`,
    payload: { scope: 'all' }
  });
  const recoveryDone = await waitJobDone(recoveryJob.id, { label: 'failed_job_recovery completed' });
  const recoveryResultLogs = await sql`
    select metadata from collection_job_logs
    where job_id = ${recoveryJob.id} and stage = 'result' order by id desc limit 1`;
  assert(
    recoveryDone.job.status === 'completed' &&
      recoveryDone.logs.some((l) => l.stage === 'result' && l.level === 'info') &&
      recoveryResultLogs[0]?.metadata?.validationStatus === 'valid',
    'failed_job_recovery: worker calls control-plane recovery and completes',
    JSON.stringify({ recoveryDone: recoveryDone.job, recoveryResultLogs })
  );

  // ---------------------------------------------------------------
  // 6. Stale run + stalled job recovery
  // ---------------------------------------------------------------
  const staleRunId = await sql.begin(async (tx) => {
    const [row] = await tx`
      insert into ai_collection_runs (supplier_id, source_id, trigger_type, status, started_at)
      values (${supplierId}, ${sourceId}, 'api', 'running', now() - interval '10 seconds')
      returning id`;
    return row.id;
  });
  const overviewWithStale = await api('GET', '/api/v1/admin/monitoring/overview', {
    sessionToken: adminToken
  });
  assert(
    overviewWithStale.status === 200 &&
      (overviewWithStale.json?.data?.runs?.staleRuns ?? 0) >= 1 &&
      overviewWithStale.json?.data?.runs?.runningRuns >= 1,
    'recovery: monitoring overview reports stale running run',
    JSON.stringify(overviewWithStale.json?.data?.runs)
  );
  const recoveryStale = await api('POST', '/api/v1/admin/monitoring/recovery', {
    sessionToken: adminToken,
    body: { scope: 'stale_runs' }
  });
  const [staleRunRow] = await sql`
    select status, error_message, finished_at from ai_collection_runs where id = ${staleRunId}`;
  assert(
    recoveryStale.status === 200 &&
      recoveryStale.json?.data?.staleRunIds?.includes(Number(staleRunId)) &&
      staleRunRow?.status === 'failed' &&
      String(staleRunRow?.error_message).includes('STALE_RUN_RECOVERED') &&
      staleRunRow?.finished_at !== null,
    'recovery: stale running run closed with STALE_RUN_RECOVERED',
    JSON.stringify({ recoveryStale: recoveryStale.json?.data, staleRunRow })
  );

  // Simulated worker crash mid-job: active job past timeout + running run.
  const stalledInsert = await sql.begin(async (tx) => {
    const [run] = await tx`
      insert into ai_collection_runs (supplier_id, source_id, trigger_type, status, started_at)
      values (${supplierId}, ${sourceId}, 'api', 'running', now() - interval '10 seconds')
      returning id`;
    const payload = JSON.stringify({ supplierSlug: 'openai', sourceId });
    const [job] = await tx`
      insert into collection_jobs (
        job_type, supplier_id, source_id, priority, payload, status, scheduled_at,
        started_at, attempt_count, max_attempts, timeout_ms, idempotency_key, worker_id,
        collection_run_id
      ) values (
        'manual_collection', ${supplierId}, ${sourceId}, 5, ${payload}::jsonb, 'active',
        now() - interval '10 seconds', now() - interval '10 seconds', 1, 3, 1000,
        ${`phase4-check-stalled-${runId}`}, 'phase4-dead-worker', ${run.id}
      ) returning id`;
    return { runId: run.id, jobId: job.id };
  });
  const recoveryStalled = await api('POST', '/api/v1/admin/monitoring/recovery', {
    sessionToken: adminToken,
    body: { scope: 'stalled' }
  });
  const [stalledJobRow] = await sql`
    select status, error_code, error_message, finished_at
    from collection_jobs where id = ${stalledInsert.jobId}`;
  const [stalledRunRow] = await sql`
    select status, error_message from ai_collection_runs where id = ${stalledInsert.runId}`;
  const stalledLogs = await sql`
    select stage, level from collection_job_logs where job_id = ${stalledInsert.jobId}`;
  assert(
    recoveryStalled.status === 200 &&
      recoveryStalled.json?.data?.recoveredJobIds?.includes(Number(stalledInsert.jobId)) &&
      recoveryStalled.json?.data?.staleRunIds?.includes(Number(stalledInsert.runId)) &&
      stalledJobRow?.status === 'dead_letter' &&
      stalledJobRow?.error_code === 'JOB_STALLED' &&
      stalledJobRow?.finished_at !== null &&
      stalledRunRow?.status === 'failed' &&
      String(stalledRunRow?.error_message).includes('STALE_RUN_RECOVERED') &&
      stalledLogs.some((l) => l.stage === 'stalled_recovery' && l.level === 'warn'),
    'recovery: stalled active job -> dead_letter and linked run closed',
    JSON.stringify({ recoveryStalled: recoveryStalled.json?.data, stalledJobRow, stalledRunRow, stalledLogs })
  );
  const retryStalled = await api(
    'POST',
    `/api/v1/admin/collection-jobs/${stalledInsert.jobId}/retry`,
    { sessionToken: adminToken }
  );
  const retriedBullId = retryStalled.json?.data?.job?.bullJobId;
  if (retriedBullId) trackedBullJobIds.add(retriedBullId);
  const retriedDone = await waitFor(
    async () => {
      const res = await api('GET', `/api/v1/admin/collection-jobs/${stalledInsert.jobId}`, {
        sessionToken: adminToken
      });
      const data = res.json?.data;
      if (data?.job?.status === 'completed') return data;
      return null;
    },
    { timeoutMs: 30000, intervalMs: 250, label: 'recovered job retry completed' }
  );
  const retriedRunRows = await sql`
    select id, status from ai_collection_runs
    where supplier_id = ${supplierId} and source_id = ${sourceId}
      and id <> ${stalledInsert.runId}
    order by id desc limit 1`;
  assert(
    retryStalled.status === 200 &&
      retriedDone.job.status === 'completed' &&
      retriedDone.job.collectionRunId &&
      retriedDone.job.collectionRunId !== stalledInsert.runId &&
      retriedRunRows[0]?.status === 'completed',
    'recovery: retried dead-letter job executes and creates a fresh completed run',
    JSON.stringify({ retryStalled: retryStalled.json?.data, retriedDone: retriedDone.job, retriedRunRows })
  );

  // ---------------------------------------------------------------
  // 7. Timeout + retry backoff + jitter behavior
  // ---------------------------------------------------------------
  assert(
    computeBackoffDelayMs(1, () => 0) === BACKOFF_BASE_DELAY_MS &&
      computeBackoffDelayMs(1, () => 1) ===
        Math.round(BACKOFF_BASE_DELAY_MS * (1 + BACKOFF_JITTER_RATIO)) &&
      computeBackoffDelayMs(2, () => 0) === BACKOFF_BASE_DELAY_MS * 2 &&
      computeBackoffDelayMs(3, () => 0) === BACKOFF_BASE_DELAY_MS * 4 &&
      computeBackoffDelayMs(10, () => 0) === BACKOFF_MAX_DELAY_MS &&
      computeBackoffDelayMs(10, () => 1) ===
        Math.round(BACKOFF_MAX_DELAY_MS * (1 + BACKOFF_JITTER_RATIO)) &&
      DEFAULT_MAX_ATTEMPTS === 3 &&
      computeBackoffDelayMs(1, () => 0.5) > computeBackoffDelayMs(1, () => 0),
    'backoff: exponential base/cap + bounded jitter deterministic checks',
    JSON.stringify({
      a1: computeBackoffDelayMs(1, () => 0),
      a1j: computeBackoffDelayMs(1, () => 1),
      a10: computeBackoffDelayMs(10, () => 1)
    })
  );

  const timeoutJob = await createJob({
    jobType: 'manual_collection',
    supplierSlug: 'openai',
    maxAttempts: 2,
    scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    idempotencyKey: `phase4-check-timeout-${runId}`,
    payload: { supplierSlug: 'openai' }
  });
  const timeoutBull = await queue.getJob(timeoutJob.bullJobId);
  const timeoutStart = await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: timeoutJob.bullJobId, worker_id: tempWorkerId, attempt: 1 }
  });
  const timeoutRunId = timeoutStart.json?.data?.job?.collectionRunId ?? null;
  const timeoutFail = await api('POST', '/api/internal/workers/failures', {
    workerToken,
    body: {
      job_id: timeoutJob.bullJobId,
      worker_id: tempWorkerId,
      error_code: 'JOB_TIMEOUT',
      error_message: 'JOB_TIMEOUT after 30000ms',
      attempt: 1,
      retryable: true
    }
  });
  const [timeoutRow] = await sql`
    select status, error_code, attempt_count, finished_at
    from collection_jobs where id = ${timeoutJob.id}`;
  const timeoutLogs = await sql`
    select stage, level from collection_job_logs where job_id = ${timeoutJob.id}`;
  const [timeoutRunRow] = await sql`
    select status, error_message from ai_collection_runs
    where id = ${timeoutRunId}`;
  assert(
    timeoutBull?.opts?.attempts === 2 &&
      timeoutBull?.opts?.backoff?.type === CUSTOM_BACKOFF_TYPE &&
      timeoutFail.status === 200 &&
      timeoutFail.json?.data?.willRetry === true &&
      timeoutFail.json?.data?.terminal === false &&
      timeoutFail.json?.data?.status === 'queued' &&
      timeoutRow?.status === 'queued' &&
      timeoutRow?.error_code === 'JOB_TIMEOUT' &&
      timeoutRow?.attempt_count === 1 &&
      timeoutRow?.finished_at === null &&
      timeoutLogs.some((l) => l.stage === 'attempt_failed' && l.level === 'warn') &&
      timeoutRunRow?.status === 'failed',
    'timeout/retry: JOB_TIMEOUT attempt returns to queued with backoff config and run closed',
    JSON.stringify({ timeoutBullOpts: timeoutBull?.opts, timeoutFail: timeoutFail.json?.data, timeoutRow, timeoutLogs, timeoutRunRow })
  );
  await api('POST', `/api/v1/admin/collection-jobs/${timeoutJob.id}/cancel`, {
    sessionToken: adminToken
  });

  // ---------------------------------------------------------------
  // 8. Queue outage graceful degradation
  // ---------------------------------------------------------------
  const outagePort = 3105;
  const outageBase = `http://localhost:${outagePort}`;
  const outageServer = spawnProdServer(outagePort, {
    REDIS_URL: 'redis://127.0.0.1:1/0'
  });
  try {
    await waitServer(outageBase, adminToken, 'outage production server ready');
    const homeRes = await api('GET', '/', { baseUrl: outageBase });
    assert(homeRes.status === 200, 'queue outage: public website remains available', `status=${homeRes.status}`);

    const outageOverview = await api('GET', '/api/v1/admin/monitoring/overview', {
      baseUrl: outageBase,
      sessionToken: adminToken,
      timeoutMs: 20000
    });
    const failedJobRes = await api('POST', '/api/v1/admin/collection-jobs', {
      baseUrl: outageBase,
      sessionToken: adminToken,
      timeoutMs: 20000,
      body: {
        jobType: 'manual_collection',
        supplierSlug: 'openai',
        idempotencyKey: `phase4-check-outage-job-${runId}`,
        payload: { supplierSlug: 'openai' }
      }
    });
    const outageSourcePatch = await api(
      'PATCH',
      `/api/intelligence/admin/sources/${sourceId}`,
      {
        baseUrl: outageBase,
        sessionToken: adminToken,
        timeoutMs: 20000,
        body: { fetchIntervalSeconds: 1800 }
      }
    );
    const outageFailedSched = await sql`
      select id, status, error_code from collection_jobs
      where source_id = ${sourceId} and job_type = 'scheduled_collection'
        and status = 'failed' and error_code = 'QUEUE_UNAVAILABLE'
      order by id desc limit 1`;
    const outageSync = await api('POST', '/api/v1/admin/schedules/sync', {
      baseUrl: outageBase,
      sessionToken: adminToken,
      timeoutMs: 30000,
      body: { reason: 'queue_outage_sync' }
    });
    assert(
      outageOverview.status === 200 &&
        outageOverview.json?.data?.queue?.available === false &&
        outageOverview.json?.data?.queue?.error === 'QUEUE_UNAVAILABLE',
      'queue outage: monitoring overview degrades without crashing',
      JSON.stringify(outageOverview.json?.data?.queue)
    );
    assert(
      failedJobRes.status === 503 &&
        failedJobRes.json?.error?.code === 'QUEUE_UNAVAILABLE',
      'queue outage: admin job creation returns explicit 503 QUEUE_UNAVAILABLE',
      JSON.stringify(failedJobRes)
    );
    assert(
      outageSourcePatch.status === 200 &&
        outageSourcePatch.json?.data?.fetchIntervalSeconds === 1800 &&
        outageFailedSched.length === 1,
      'queue outage: source update succeeds and failed schedule row is recorded',
      JSON.stringify({ outageSourcePatch: outageSourcePatch.json?.data, outageFailedSched })
    );
    assert(
      outageSync.status === 200 &&
        outageSync.json?.data?.schedulerEnabled === true &&
        (outageSync.json?.data?.errors ?? 0) >= 1 &&
        outageSync.json?.data?.results?.some((r) => r.action === 'failed'),
      'queue outage: schedule sync degrades to reported per-source failure',
      JSON.stringify(outageSync.json?.data)
    );
  } finally {
    await stopChild(outageServer);
  }

  // Restore quiet schedule through healthy server before multi-worker test.
  const restorePatch = await api('PATCH', `/api/intelligence/admin/sources/${sourceId}`, {
    sessionToken: adminToken,
    body: { fetchIntervalSeconds: 3600 }
  });
  if (restorePatch.status !== 200) {
    assert(false, 'outage recovery: restore source interval failed', JSON.stringify(restorePatch));
  }

  // ---------------------------------------------------------------
  // 9. Multi-worker same-source concurrency safety
  // ---------------------------------------------------------------
  await stopChild(fixtureWorker);
  const mwWorker1 = spawnWorker('mw-worker-1', { concurrency: 2 });
  const mwWorker2 = spawnWorker('mw-worker-2', { concurrency: 2 });
  await waitWorkerRegistered(mwWorker1.workerId, 'mw worker 1 registered');
  await waitWorkerRegistered(mwWorker2.workerId, 'mw worker 2 registered');

  const pendingBeforeMw = await pendingCandidateCount(sourceId);
  const snapshotsBeforeMw = await snapshotCount(sourceId);
  const mwJob1 = await createJob({
    jobType: 'manual_collection',
    supplierSlug: 'openai',
    idempotencyKey: `phase4-check-mw1-${runId}`,
    payload: { supplierSlug: 'openai' }
  });
  const mwJob2 = await createJob({
    jobType: 'manual_collection',
    supplierSlug: 'openai',
    idempotencyKey: `phase4-check-mw2-${runId}`,
    payload: { supplierSlug: 'openai' }
  });
  const [mwDone1, mwDone2] = await Promise.all([
    waitJobDone(mwJob1.id, { timeoutMs: 60000, label: 'mw job 1 completed' }),
    waitJobDone(mwJob2.id, { timeoutMs: 60000, label: 'mw job 2 completed' })
  ]);
  const dupPendingGroups = await sql`
    select candidate_hash, count(*)::int as n
    from ai_change_candidates
    where source_id = ${sourceId} and status = 'pending'
    group by candidate_hash having count(*) > 1`;
  const runningRuns = await sql`
    select count(*)::int as n from ai_collection_runs
    where supplier_id = ${supplierId} and status = 'running'`;
  const pendingAfterMw = await pendingCandidateCount(sourceId);
  const snapshotsAfterMw = await snapshotCount(sourceId);
  assert(
    mwDone1.job.status === 'completed' &&
      mwDone2.job.status === 'completed' &&
      mwDone1.job.collectionRunId &&
      mwDone2.job.collectionRunId &&
      dupPendingGroups.length === 0 &&
      runningRuns[0]?.n === 0 &&
      pendingAfterMw - pendingBeforeMw <= baselineParsed.candidates.length &&
      snapshotsAfterMw === snapshotsBeforeMw + 2,
    'multi-worker: concurrent same-source runs never violate unique index or duplicate candidates',
    JSON.stringify({
      mw1: mwDone1.job.status,
      mw2: mwDone2.job.status,
      dupPendingGroups,
      runningRuns,
      pendingBeforeMw,
      pendingAfterMw,
      snapshotsBeforeMw,
      snapshotsAfterMw
    })
  );

  await stopChild(mwWorker1);
  await stopChild(mwWorker2);
  assert(
    mwWorker1.child.exitCode === 0 && mwWorker2.child.exitCode === 0,
    'workers: multi-worker graceful shutdown exit 0',
    JSON.stringify({ w1: mwWorker1.child.exitCode, w2: mwWorker2.child.exitCode })
  );
  await stopChild(server);
}

try {
  await main();
} catch (err) {
  failed += 1;
  console.error('FATAL', err && err.stack ? err.stack : err);
} finally {
  await cleanup();
}
console.log(`\nPhase 4 checks: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
