// Phase 2 integration checks: Control Plane API + worker ingestion.
// Requires: running Next.js server (BASE_URL), local PostgreSQL (.env),
// Redis (.env), provisioned WORKER_API_KEY in .env, compiled worker at
// worker/dist/worker/src/index.js and (for the queued-mode/queue-outage
// section) a production build in .next.
// Cleans up every row/queue job/process it creates.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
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
const baseUrl = (envValue('BASE_URL') || 'http://localhost:3000').replace(/\/$/, '');
const workerToken = envValue('WORKER_API_KEY');
const redisUrl = envValue('REDIS_URL');
const workerEntry = path.resolve(rootDir, 'worker/dist/worker/src/index.js');
const skipProdServer = process.env.PHASE2_SKIP_PROD_SERVER === '1';

if (!authSecret) throw new Error('AUTH_SECRET missing in .env');
if (!dbUrl) throw new Error('POSTGRES_URL missing in .env');
if (!workerToken) throw new Error('WORKER_API_KEY missing in worker/.env (or legacy .env)');
if (!redisUrl) throw new Error('REDIS_URL missing in .env');
if (!fs.existsSync(workerEntry)) {
  throw new Error(`Worker build missing: ${workerEntry}; run pnpm worker:build`);
}

const sql = postgres(dbUrl, { max: 2 });
const queueConn = new IORedis(redisUrl, {
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
  retryStrategy: () => null
});
const queue = new Queue('ai-collection-jobs', { connection: queueConn });

const runId = Date.now().toString(36);
const children = [];
const trackedBullJobIds = new Set();
const createdCredentialIds = [];
const createdWorkerIds = [];
let fixtureSupplierId = null;
let fixtureSourceId = null;
let fixtureModelId = null;

let passed = 0;
let failed = 0;
let skipped = 0;

function assert(condition, name, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}

function skip(name, reason) {
  skipped += 1;
  console.log(`SKIP ${name} :: ${reason}`);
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

async function http(base, method, routePath, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (options.sessionToken) headers.cookie = `session=${options.sessionToken}`;
  if (options.workerToken) headers.authorization = `Bearer ${options.workerToken}`;
  if (options.body !== undefined || options.rawBody !== undefined) {
    headers['content-type'] = 'application/json';
  }
  const res = await fetch(`${base}${routePath}`, {
    method,
    headers,
    body:
      options.rawBody !== undefined
        ? options.rawBody
        : options.body !== undefined
          ? JSON.stringify(options.body)
          : undefined,
    signal: AbortSignal.timeout(options.timeoutMs ?? 15000)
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

const api = (method, routePath, options = {}) =>
  http(baseUrl, method, routePath, options);

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function hashToken(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function spawnWorker({ workerId, extraEnv = {} }) {
  const env = {
    ...process.env,
    WORKER_ID: workerId,
    WORKER_API_KEY: workerToken,
    REDIS_URL: redisUrl,
    INTERNAL_API_URL: baseUrl,
    WORKER_CONCURRENCY: '1',
    WORKER_POLL_INTERVAL: '400',
    WORKER_SHUTDOWN_TIMEOUT: '5000',
    WORKER_JOB_TIMEOUT_MS: '10000',
    ...extraEnv
  };
  const child = spawn(process.execPath, [workerEntry], {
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
  const info = { child, workerId, logs, exitPromise };
  children.push(info);
  return info;
}

async function waitForExit(info, timeoutMs = 15000) {
  return Promise.race([
    info.exitPromise,
    sleep(timeoutMs).then(() => ({ code: 'TIMEOUT', signal: null }))
  ]);
}

function spawnProdServer(port) {
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    REDIS_URL: 'redis://127.0.0.1:1/0',
    COLLECTION_EXECUTION_MODE: 'queued',
    INTERNAL_API_URL: `http://localhost:${port}`
  };
  const child = spawn(
    process.execPath,
    [path.resolve(rootDir, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port)],
    {
      cwd: rootDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    }
  );
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));
  const exitPromise = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  const info = { child, logs, exitPromise, port };
  children.push(info);
  return info;
}

async function stopChild(info) {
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
  const result = await waitForExit(info, 8000);
  if (result.code === 'TIMEOUT') {
    try {
      info.child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

async function cleanup() {
  for (const info of children) {
    await stopChild(info);
  }
  try {
    let bullIds = new Set(trackedBullJobIds);
    if (fixtureSupplierId) {
      const rows = await sql`select bull_job_id from collection_jobs where supplier_id = ${fixtureSupplierId} and bull_job_id is not null`;
      for (const row of rows) bullIds.add(row.bull_job_id);
    }
    for (const id of bullIds) {
      try {
        await queue.remove(id);
      } catch {
        // ignore
      }
    }
  } catch (err) {
    console.error('cleanup queue error:', err && err.message ? err.message : err);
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
    if (fixtureSupplierId) {
      const supId = fixtureSupplierId;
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
    await sql.end();
  } catch {
    // ignore
  }
}

function sourceUrlForOpenAI() {
  return 'https://openai.com/api/pricing/';
}

function validCandidate() {
  return {
    rawModelId: 'phase2-fixture-model',
    rawModelName: 'Phase2 Fixture Model',
    rateType: 'input_tokens',
    amount: '0.1500',
    currency: 'USD',
    billingUnit: 'token',
    unitQuantity: '1',
    conditions: [],
    sourceUrl: sourceUrlForOpenAI()
  };
}

async function main() {
  const users = await sql`
    select id, platform_role from users where deleted_at is null order by id`;
  const adminId = users.find((u) => u.platform_role === 'admin')?.id;
  if (!adminId) throw new Error('Need an existing admin user');
  const normalUserId = users.find((u) => u.platform_role !== 'admin')?.id;
  if (!normalUserId) throw new Error('Need an existing non-admin user');
  const adminToken = tokenFor(adminId);
  const normalToken = tokenFor(normalUserId);

  // Clean leftovers from earlier interrupted runs.
  await sql`delete from worker_heartbeats where worker_id like 'phase2-check-%'`;
  await sql`delete from worker_instances where worker_id like 'phase2-check-%'`;
  await sql`delete from worker_credentials where name like 'phase2-check-%'`;
  const existingOpenAI = await sql`select id from ai_suppliers where slug = 'openai'`;
  if (existingOpenAI.length > 0) {
    throw new Error('Fixture setup expects no existing supplier with slug "openai"; found id ' + existingOpenAI[0].id);
  }

  // ---------------------------------------------------------------
  // 1. Auth segmentation + route precedence
  // ---------------------------------------------------------------
  const listNoAuth = await api('GET', '/api/v1/admin/collection-jobs');
  assert(
    listNoAuth.status === 401 && listNoAuth.json?.error?.code === 'UNAUTHENTICATED',
    'admin api: unauthenticated collection-jobs rejected (401)',
    JSON.stringify(listNoAuth)
  );
  const listNormal = await api('GET', '/api/v1/admin/collection-jobs', { sessionToken: normalToken });
  assert(
    listNormal.status === 403 && listNormal.json?.error?.code === 'FORBIDDEN',
    'admin api: non-admin collection-jobs rejected (403)',
    JSON.stringify(listNormal)
  );
  const listWorker = await api('GET', '/api/v1/admin/collection-jobs', { workerToken });
  assert(
    listWorker.status === 401 && listWorker.json?.error?.code === 'UNAUTHENTICATED',
    'admin api: worker token cannot access admin collection-jobs',
    JSON.stringify(listWorker)
  );
  const overviewNoAuth = await api('GET', '/api/v1/admin/monitoring/overview');
  assert(
    overviewNoAuth.status === 401,
    'monitoring: unauthenticated overview rejected (401)',
    JSON.stringify(overviewNoAuth)
  );
  const overviewNormal = await api('GET', '/api/v1/admin/monitoring/overview', { sessionToken: normalToken });
  assert(
    overviewNormal.status === 403,
    'monitoring: non-admin overview rejected (403)',
    JSON.stringify(overviewNormal)
  );
  const v1CatchAll = await api('GET', '/api/v1/models', { sessionToken: adminToken });
  assert(
    v1CatchAll.status === 401 &&
      v1CatchAll.json?.error?.code === 'UNAUTHENTICATED' &&
      'data' in v1CatchAll.json === false,
    'route precedence: existing /api/v1/[...path] customer API still requires API key',
    JSON.stringify(v1CatchAll)
  );

  // ---------------------------------------------------------------
  // 2. Worker endpoint auth (existing + new scopes)
  // ---------------------------------------------------------------
  const resultsNoAuth = await api('POST', '/api/internal/workers/results', { body: {} });
  assert(
    resultsNoAuth.status === 401 && resultsNoAuth.json?.error?.code === 'WORKER_UNAUTHENTICATED',
    'worker api: results requires worker credential',
    JSON.stringify(resultsNoAuth)
  );
  const resultsAdminCookie = await api('POST', '/api/internal/workers/results', {
    sessionToken: adminToken,
    body: {}
  });
  assert(
    resultsAdminCookie.status === 401 && resultsAdminCookie.json?.error?.code === 'WORKER_UNAUTHENTICATED',
    'worker api: admin session cookie cannot submit worker results',
    JSON.stringify(resultsAdminCookie)
  );
  const jobsAdminCookie = await api('POST', '/api/internal/workers/jobs', {
    sessionToken: adminToken,
    body: {}
  });
  assert(
    jobsAdminCookie.status === 401 && jobsAdminCookie.json?.error?.code === 'WORKER_UNAUTHENTICATED',
    'worker api: admin session cookie cannot report job start',
    JSON.stringify(jobsAdminCookie)
  );
  const failuresNoAuth = await api('POST', '/api/internal/workers/failures', { body: {} });
  assert(
    failuresNoAuth.status === 401 && failuresNoAuth.json?.error?.code === 'WORKER_UNAUTHENTICATED',
    'worker api: failures requires worker credential',
    JSON.stringify(failuresNoAuth)
  );

  const limitedToken = `wk_phase2_limited_${runId}`;
  const [limitedCred] = await sql`
    insert into worker_credentials (name, key_prefix, key_hash, scopes)
    values ('phase2-check-limited', ${limitedToken.slice(0, 10)}, ${hashToken(limitedToken)}, ${JSON.stringify(['worker:register'])}::jsonb)
    returning id`;
  createdCredentialIds.push(limitedCred.id);
  const jobsLimited = await api('POST', '/api/internal/workers/jobs', {
    workerToken: limitedToken,
    body: { job_id: '1', worker_id: 'phase2-check-limited' }
  });
  assert(
    jobsLimited.status === 403 && jobsLimited.json?.error?.code === 'WORKER_SCOPE_FORBIDDEN',
    'worker api: missing worker:jobs scope rejected (403)',
    JSON.stringify(jobsLimited)
  );
  const resultsLimited = await api('POST', '/api/internal/workers/results', {
    workerToken: limitedToken,
    body: {}
  });
  assert(
    resultsLimited.status === 403 && resultsLimited.json?.error?.code === 'WORKER_SCOPE_FORBIDDEN',
    'worker api: missing worker:results scope rejected (403)',
    JSON.stringify(resultsLimited)
  );
  const failuresLimited = await api('POST', '/api/internal/workers/failures', {
    workerToken: limitedToken,
    body: {}
  });
  assert(
    failuresLimited.status === 403 && failuresLimited.json?.error?.code === 'WORKER_SCOPE_FORBIDDEN',
    'worker api: missing worker:failures scope rejected (403)',
    JSON.stringify(failuresLimited)
  );

  const revokedToken = `wk_phase2_revoked_${runId}`;
  const [revokedCred] = await sql`
    insert into worker_credentials (name, key_prefix, key_hash, scopes, revoked_at)
    values ('phase2-check-revoked', ${revokedToken.slice(0, 10)}, ${hashToken(revokedToken)}, ${JSON.stringify(['worker:register', 'worker:heartbeat', 'worker:jobs', 'worker:results', 'worker:failures', 'worker:health'])}::jsonb, now())
    returning id`;
  createdCredentialIds.push(revokedCred.id);
  const resultsRevoked = await api('POST', '/api/internal/workers/results', {
    workerToken: revokedToken,
    body: {}
  });
  assert(
    resultsRevoked.status === 401 && resultsRevoked.json?.error?.code === 'WORKER_CREDENTIAL_REVOKED',
    'worker api: revoked credential cannot submit results',
    JSON.stringify(resultsRevoked)
  );
  const jobsRevoked = await api('POST', '/api/internal/workers/jobs', {
    workerToken: revokedToken,
    body: {}
  });
  assert(
    jobsRevoked.status === 401 && jobsRevoked.json?.error?.code === 'WORKER_CREDENTIAL_REVOKED',
    'worker api: revoked credential cannot report job start',
    JSON.stringify(jobsRevoked)
  );

  const jobsInvalidBody = await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: '', worker_id: 'bad id!' }
  });
  assert(
    jobsInvalidBody.status === 400 && jobsInvalidBody.json?.error?.code === 'VALIDATION_ERROR',
    'worker api: invalid job-start schema rejected (400)',
    JSON.stringify(jobsInvalidBody)
  );
  const failuresInvalidBody = await api('POST', '/api/internal/workers/failures', {
    workerToken,
    body: { job_id: 'x' }
  });
  assert(
    failuresInvalidBody.status === 400 && failuresInvalidBody.json?.error?.code === 'VALIDATION_ERROR',
    'worker api: invalid failure schema rejected (400)',
    JSON.stringify(failuresInvalidBody)
  );
  const hugeBody = JSON.stringify({ job_id: 'x', pad: 'x'.repeat(5 * 1024 * 1024 + 100) });
  const resultsTooLarge = await api('POST', '/api/internal/workers/results', {
    workerToken,
    rawBody: hugeBody
  });
  assert(
    resultsTooLarge.status === 413 && resultsTooLarge.json?.error?.code === 'PAYLOAD_TOO_LARGE',
    'worker api: oversized result body rejected (413)',
    JSON.stringify({ status: resultsTooLarge.status, code: resultsTooLarge.json?.error?.code })
  );

  // ---------------------------------------------------------------
  // 3. Fixture supplier/source/model + temp worker registration
  // ---------------------------------------------------------------
  const supRes = await api('POST', '/api/intelligence/admin/providers', {
    sessionToken: adminToken,
    body: {
      slug: 'openai',
      name: `Phase2 Fixture OpenAI ${runId}`,
      website: 'https://openai.com/',
      pricingUrl: sourceUrlForOpenAI(),
      providerCategory: 'api',
      supportedModalities: ['text'],
      verificationStatus: 'verified'
    }
  });
  assert(supRes.status === 201 && supRes.json?.data?.id, 'setup: fixture supplier created', JSON.stringify(supRes));
  fixtureSupplierId = supRes.json?.data?.id;
  if (!fixtureSupplierId) throw new Error('Supplier setup failed');

  const srcRes = await api('POST', '/api/intelligence/admin/sources', {
    sessionToken: adminToken,
    body: {
      supplierId: fixtureSupplierId,
      url: sourceUrlForOpenAI(),
      title: 'Phase2 Fixture pricing page',
      sourceType: 'pricing_page',
      isActive: true
    }
  });
  assert(srcRes.status === 201 && srcRes.json?.data?.id, 'setup: fixture source created', JSON.stringify(srcRes));
  fixtureSourceId = srcRes.json?.data?.id;
  if (!fixtureSourceId) throw new Error('Source setup failed');

  const modelRes = await api('POST', '/api/intelligence/admin/models', {
    sessionToken: adminToken,
    body: {
      supplierId: fixtureSupplierId,
      modelId: 'phase2-fixture-model',
      slug: 'phase2-fixture-model',
      modelName: 'Phase2 Fixture Model',
      modality: 'text',
      inputModalities: ['text'],
      outputModalities: ['text'],
      modelStatus: 'active',
      verificationStatus: 'verified',
      sourceUrl: sourceUrlForOpenAI()
    }
  });
  assert(modelRes.status === 201 && modelRes.json?.data?.id, 'setup: fixture model created', JSON.stringify(modelRes));
  fixtureModelId = modelRes.json?.data?.id;

  const tempWorkerId = `phase2-check-temp-${runId}`;
  createdWorkerIds.push(tempWorkerId);
  const regRes = await api('POST', '/api/internal/workers/register', {
    workerToken,
    body: {
      workerId: tempWorkerId,
      hostname: 'phase2-check-host',
      version: '1.0.0',
      concurrency: 1,
      capabilities: { jobTypes: ['test_job'], phase: 2 }
    }
  });
  assert(regRes.status === 200 && regRes.json?.data?.worker?.workerId === tempWorkerId, 'setup: temp worker registered', JSON.stringify(regRes));

  // Pick a supplier slug that does not exist yet for negative tests.
  const existingSlugs = new Set(
    (await sql`select slug from ai_suppliers`).map((row) => row.slug)
  );
  const missingSlug =
    ['anthropic', 'google-gemini', 'deepseek', 'mistral'].find((slug) => !existingSlugs.has(slug)) ??
    'anthropic';

  // ---------------------------------------------------------------
  // 4. Job creation validation + idempotency
  // ---------------------------------------------------------------
  const missingSupplier = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: { jobType: 'monitoring_check', supplierSlug: missingSlug }
  });
  assert(
    missingSupplier.status === 404 && missingSupplier.json?.error?.code === 'SUPPLIER_NOT_FOUND',
    'jobs: missing supplier rejected (404)',
    JSON.stringify(missingSupplier)
  );
  const invalidJobType = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: { jobType: 'test_job', supplierSlug: 'openai' }
  });
  assert(
    invalidJobType.status === 400 && invalidJobType.json?.error?.code === 'VALIDATION_ERROR',
    'jobs: test/unknown job type rejected at admin API (400)',
    JSON.stringify(invalidJobType)
  );
  const invalidPriority = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: { jobType: 'monitoring_check', supplierSlug: 'openai', priority: 99 }
  });
  assert(
    invalidPriority.status === 400 && invalidPriority.json?.error?.code === 'VALIDATION_ERROR',
    'jobs: out-of-range priority rejected (400)',
    JSON.stringify(invalidPriority)
  );
  const badSource = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: { jobType: 'monitoring_check', supplierSlug: 'openai', sourceId: 99999999 }
  });
  assert(
    badSource.status === 400 && badSource.json?.error?.code === 'SOURCE_NOT_FOUND',
    'jobs: foreign source rejected (400)',
    JSON.stringify(badSource)
  );
  const badModel = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: { jobType: 'monitoring_check', supplierSlug: 'openai', modelId: 99999999 }
  });
  assert(
    badModel.status === 400 && badModel.json?.error?.code === 'MODEL_NOT_FOUND',
    'jobs: foreign model rejected (400)',
    JSON.stringify(badModel)
  );
  const badPayload = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: {
      jobType: 'manual_collection',
      supplierSlug: 'openai',
      payload: { supplierSlug: 'openai', injectedField: true }
    }
  });
  assert(
    badPayload.status === 400 && badPayload.json?.error?.code === 'VALIDATION_ERROR',
    'jobs: payload strict schema rejects unknown fields (400)',
    JSON.stringify(badPayload)
  );

  const futureIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const delayedKey = `phase2-check-delayed-${runId}`;
  const delayedCreate = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: {
      jobType: 'manual_collection',
      supplierSlug: 'openai',
      priority: 7,
      maxAttempts: 1,
      scheduledAt: futureIso,
      idempotencyKey: delayedKey,
      payload: { supplierSlug: 'openai' }
    }
  });
  const delayedJob = delayedCreate.json?.data?.job;
  assert(
    delayedCreate.status === 201 &&
      delayedJob?.status === 'queued' &&
      delayedJob?.supplierSlug === 'openai' &&
      delayedJob?.sourceId === fixtureSourceId &&
      typeof delayedJob?.bullJobId === 'string' &&
      delayedJob?.priority === 7,
    'jobs: create delayed job (201 queued, resolved source)',
    JSON.stringify(delayedCreate)
  );
  if (delayedJob?.bullJobId) trackedBullJobIds.add(delayedJob.bullJobId);

  const dupCreate = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: {
      jobType: 'manual_collection',
      supplierSlug: 'openai',
      scheduledAt: futureIso,
      idempotencyKey: delayedKey,
      payload: { supplierSlug: 'openai' }
    }
  });
  assert(
    dupCreate.status === 200 &&
      dupCreate.json?.data?.deduplicated === true &&
      dupCreate.json?.data?.job?.id === delayedJob?.id,
    'jobs: idempotency key returns existing job (200 deduplicated)',
    JSON.stringify(dupCreate)
  );
  const conflictCreate = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: {
      jobType: 'monitoring_check',
      supplierSlug: 'openai',
      idempotencyKey: delayedKey,
      payload: { scope: 'all' }
    }
  });
  assert(
    conflictCreate.status === 409 && conflictCreate.json?.error?.code === 'IDEMPOTENCY_CONFLICT',
    'jobs: idempotency key conflict with different job rejected (409)',
    JSON.stringify(conflictCreate)
  );

  const detailDelayed = await api('GET', `/api/v1/admin/collection-jobs/${delayedJob.id}`, {
    sessionToken: adminToken
  });
  assert(
    detailDelayed.status === 200 &&
      detailDelayed.json?.data?.job?.id === delayedJob.id &&
      Array.isArray(detailDelayed.json?.data?.logs) &&
      detailDelayed.json.data.logs.some((l) => l.stage === 'enqueued') &&
      detailDelayed.json?.data?.queue?.state === 'delayed',
    'jobs: detail returns job, enqueued log and queue state',
    JSON.stringify(detailDelayed)
  );
  const missingDetail = await api('GET', '/api/v1/admin/collection-jobs/99999999', {
    sessionToken: adminToken
  });
  assert(
    missingDetail.status === 404 && missingDetail.json?.error?.code === 'JOB_NOT_FOUND',
    'jobs: unknown job detail returns 404',
    JSON.stringify(missingDetail)
  );

  const listQueued = await api('GET', '/api/v1/admin/collection-jobs?supplierSlug=openai&status=queued&limit=100', {
    sessionToken: adminToken
  });
  assert(
    listQueued.status === 200 &&
      Array.isArray(listQueued.json?.data?.jobs) &&
      listQueued.json.data.jobs.some((j) => j.id === delayedJob.id) &&
      listQueued.json.data.jobs.every((j) => j.status === 'queued' && j.supplierSlug === 'openai'),
    'jobs: list filters by supplier + status',
    JSON.stringify(listQueued).slice(0, 500)
  );
  const invalidListStatus = await api('GET', '/api/v1/admin/collection-jobs?status=bogus', {
    sessionToken: adminToken
  });
  assert(
    invalidListStatus.status === 400,
    'jobs: invalid list filter rejected (400)',
    JSON.stringify(invalidListStatus)
  );

  const cancelRes = await api('POST', `/api/v1/admin/collection-jobs/${delayedJob.id}/cancel`, {
    sessionToken: adminToken
  });
  assert(
    cancelRes.status === 200 && cancelRes.json?.data?.job?.status === 'cancelled',
    'jobs: delayed queued job cancelled',
    JSON.stringify(cancelRes)
  );
  const cancelAgain = await api('POST', `/api/v1/admin/collection-jobs/${delayedJob.id}/cancel`, {
    sessionToken: adminToken
  });
  assert(
    cancelAgain.status === 409 && cancelAgain.json?.error?.code === 'JOB_NOT_CANCELLABLE',
    'jobs: cancelling non-queued job rejected (409)',
    JSON.stringify(cancelAgain)
  );
  const detailCancelled = await api('GET', `/api/v1/admin/collection-jobs/${delayedJob.id}`, {
    sessionToken: adminToken
  });
  assert(
    detailCancelled.json?.data?.job?.status === 'cancelled' &&
      detailCancelled.json?.data?.logs?.some((l) => l.stage === 'cancelled'),
    'jobs: cancelled job logs persisted',
    JSON.stringify(detailCancelled.json?.data?.logs)
  );
  const startedCancelled = await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: delayedJob.bullJobId, worker_id: tempWorkerId, attempt: 1 }
  });
  assert(
    startedCancelled.status === 409 && startedCancelled.json?.error?.code === 'JOB_CANCELLED',
    'worker api: job start on cancelled job rejected (409)',
    JSON.stringify(startedCancelled)
  );
  const failureCancelled = await api('POST', '/api/internal/workers/failures', {
    workerToken,
    body: {
      job_id: delayedJob.bullJobId,
      worker_id: tempWorkerId,
      error_code: 'X',
      error_message: 'cancelled'
    }
  });
  assert(
    failureCancelled.status === 409 && failureCancelled.json?.error?.code === 'JOB_CANCELLED',
    'worker api: failure report on cancelled job rejected (409)',
    JSON.stringify(failureCancelled)
  );

  // Auto-resolved source + model for a provider collection type.
  const autoSourceJob = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: {
      jobType: 'provider_price_collection',
      supplierSlug: 'openai',
      modelId: fixtureModelId,
      scheduledAt: futureIso,
      idempotencyKey: `phase2-check-autosource-${runId}`,
      payload: { supplierSlug: 'openai', sourceId: fixtureSourceId }
    }
  });
  const autoJob = autoSourceJob.json?.data?.job;
  assert(
    autoSourceJob.status === 201 &&
      autoJob?.sourceId === fixtureSourceId &&
      autoJob?.modelId === fixtureModelId &&
      autoJob?.payload?.sourceId === fixtureSourceId &&
      autoJob?.payload?.supplierSlug === 'openai',
    'jobs: provider_price_collection auto-resolves official source + model',
    JSON.stringify(autoSourceJob)
  );
  if (autoJob?.bullJobId) trackedBullJobIds.add(autoJob.bullJobId);
  await api('POST', `/api/v1/admin/collection-jobs/${autoJob.id}/cancel`, { sessionToken: adminToken });

  // ---------------------------------------------------------------
  // 5. Worker job start + failure + retry cycle (direct reporting)
  // ---------------------------------------------------------------
  const deadLetterJobRes = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: {
      jobType: 'monitoring_check',
      supplierSlug: 'openai',
      maxAttempts: 2,
      scheduledAt: futureIso,
      idempotencyKey: `phase2-check-dl-${runId}`,
      payload: { scope: 'all' }
    }
  });
  const dlJob = deadLetterJobRes.json?.data?.job;
  assert(deadLetterJobRes.status === 201 && dlJob?.id, 'failures: setup dead-letter job created', JSON.stringify(deadLetterJobRes));
  trackedBullJobIds.add(dlJob.bullJobId);

  const start1 = await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: dlJob.bullJobId, worker_id: tempWorkerId, attempt: 1 }
  });
  assert(
    start1.status === 200 &&
      start1.json?.data?.job?.status === 'active' &&
      start1.json?.data?.job?.workerId === tempWorkerId &&
      start1.json?.data?.job?.attemptCount === 1 &&
      start1.json?.data?.duplicate === false,
    'worker api: job start marks job active with worker + attempt',
    JSON.stringify(start1)
  );
  const startDup = await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: dlJob.bullJobId, worker_id: tempWorkerId, attempt: 1 }
  });
  assert(
    startDup.status === 200 && startDup.json?.data?.duplicate === true,
    'worker api: duplicate job start is idempotent',
    JSON.stringify(startDup)
  );
  const failedAttempt1 = await api('POST', '/api/internal/workers/failures', {
    workerToken,
    body: {
      job_id: dlJob.bullJobId,
      worker_id: tempWorkerId,
      error_code: 'NETWORK_TIMEOUT',
      error_message: 'Provider page timed out after 10s',
      attempt: 1,
      retryable: true
    }
  });
  assert(
    failedAttempt1.status === 200 &&
      failedAttempt1.json?.data?.willRetry === true &&
      failedAttempt1.json?.data?.terminal === false &&
      failedAttempt1.json?.data?.status === 'queued',
    'failures: retryable attempt below max returns job to queued',
    JSON.stringify(failedAttempt1)
  );
  const [midRow] = await sql`
    select status, error_code, finished_at, attempt_count
    from collection_jobs where id = ${dlJob.id}`;
  assert(
    midRow?.status === 'queued' &&
      midRow?.error_code === 'NETWORK_TIMEOUT' &&
      midRow?.finished_at === null &&
      midRow?.attempt_count === 1,
    'failures: intermediate failure state persisted in DB',
    JSON.stringify(midRow)
  );
  await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: dlJob.bullJobId, worker_id: tempWorkerId, attempt: 2 }
  });
  const failedAttempt2 = await api('POST', '/api/internal/workers/failures', {
    workerToken,
    body: {
      job_id: dlJob.bullJobId,
      worker_id: tempWorkerId,
      error_code: 'NETWORK_TIMEOUT',
      error_message: 'Provider page timed out after 10s',
      attempt: 2,
      retryable: true
    }
  });
  assert(
    failedAttempt2.status === 200 &&
      failedAttempt2.json?.data?.terminal === true &&
      failedAttempt2.json?.data?.status === 'dead_letter',
    'failures: exhausted retries transitions to dead_letter',
    JSON.stringify(failedAttempt2)
  );
  const dlDetail = await api('GET', `/api/v1/admin/collection-jobs/${dlJob.id}`, {
    sessionToken: adminToken
  });
  assert(
    dlDetail.json?.data?.job?.status === 'dead_letter' &&
      dlDetail.json?.data?.job?.errorCode === 'NETWORK_TIMEOUT' &&
      dlDetail.json?.data?.job?.finishedAt &&
      dlDetail.json?.data?.logs?.some((l) => l.stage === 'dead_letter') &&
      dlDetail.json?.data?.logs?.some((l) => l.stage === 'attempt_failed'),
    'failures: dead-letter state and logs persisted',
    JSON.stringify(dlDetail.json?.data?.job)
  );
  const failDup = await api('POST', '/api/internal/workers/failures', {
    workerToken,
    body: {
      job_id: dlJob.bullJobId,
      worker_id: tempWorkerId,
      error_code: 'NETWORK_TIMEOUT',
      error_message: 'duplicate delivery',
      attempt: 2,
      retryable: true
    }
  });
  assert(
    failDup.status === 200 && failDup.json?.data?.duplicate === true,
    'failures: duplicate failure delivery is idempotent',
    JSON.stringify(failDup)
  );
  const failConflict = await api('POST', '/api/internal/workers/failures', {
    workerToken,
    body: {
      job_id: dlJob.bullJobId,
      worker_id: tempWorkerId,
      error_code: 'DIFFERENT_ERROR',
      error_message: 'conflicting failure',
      attempt: 2,
      retryable: true
    }
  });
  assert(
    failConflict.status === 409 && failConflict.json?.error?.code === 'JOB_ALREADY_FINALIZED',
    'failures: conflicting failure for finalized job rejected (409)',
    JSON.stringify(failConflict)
  );
  const unknownStart = await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: 'phase2-check-missing-job', worker_id: tempWorkerId, attempt: 1 }
  });
  assert(
    unknownStart.status === 404 && unknownStart.json?.error?.code === 'JOB_NOT_FOUND',
    'worker api: job start for unknown job returns 404',
    JSON.stringify(unknownStart)
  );
  const unknownFailure = await api('POST', '/api/internal/workers/failures', {
    workerToken,
    body: {
      job_id: 'phase2-check-missing-job',
      worker_id: tempWorkerId,
      error_code: 'X',
      error_message: 'missing'
    }
  });
  assert(
    unknownFailure.status === 404 && unknownFailure.json?.error?.code === 'JOB_NOT_FOUND',
    'worker api: failure for unknown job returns 404',
    JSON.stringify(unknownFailure)
  );

  // Non-retryable failure before max attempts -> failed (not dead_letter).
  const nrJobRes = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: {
      jobType: 'monitoring_check',
      supplierSlug: 'openai',
      maxAttempts: 3,
      scheduledAt: futureIso,
      idempotencyKey: `phase2-check-nr-${runId}`,
      payload: { scope: 'workers' }
    }
  });
  const nrJob = nrJobRes.json?.data?.job;
  trackedBullJobIds.add(nrJob.bullJobId);
  await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: nrJob.bullJobId, worker_id: tempWorkerId, attempt: 1 }
  });
  const nrFail = await api('POST', '/api/internal/workers/failures', {
    workerToken,
    body: {
      job_id: nrJob.bullJobId,
      worker_id: tempWorkerId,
      error_code: 'UNRECOVERABLE_ERROR',
      error_message: 'Non-retryable failure',
      attempt: 1,
      retryable: false
    }
  });
  assert(
    nrFail.status === 200 &&
      nrFail.json?.data?.terminal === true &&
      nrFail.json?.data?.status === 'failed',
    'failures: non-retryable failure goes directly to failed',
    JSON.stringify(nrFail)
  );
  const retryNotAllowed = await api('POST', `/api/v1/admin/collection-jobs/${nrJob.id}/retry`, {
    sessionToken: adminToken
  });
  // failed jobs are retryable, so this should actually requeue; cancel right after to keep queue clean.
  assert(
    retryNotAllowed.status === 200 && retryNotAllowed.json?.data?.job?.status === 'queued',
    'jobs: retry failed job requeues with new queue id',
    JSON.stringify(retryNotAllowed)
  );
  if (retryNotAllowed.json?.data?.job?.bullJobId) {
    trackedBullJobIds.add(retryNotAllowed.json.data.job.bullJobId);
  }
  await api('POST', `/api/v1/admin/collection-jobs/${nrJob.id}/cancel`, { sessionToken: adminToken });

  // ---------------------------------------------------------------
  // 6. Result validation + idempotent ingestion
  // ---------------------------------------------------------------
  const resultJobRes = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: {
      jobType: 'manual_collection',
      supplierSlug: 'openai',
      maxAttempts: 1,
      scheduledAt: futureIso,
      idempotencyKey: `phase2-check-result-${runId}`,
      payload: { supplierSlug: 'openai' }
    }
  });
  const resultJob = resultJobRes.json?.data?.job;
  assert(resultJobRes.status === 201 && resultJob?.id, 'results: setup job created', JSON.stringify(resultJobRes));
  trackedBullJobIds.add(resultJob.bullJobId);
  await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: resultJob.bullJobId, worker_id: tempWorkerId, attempt: 1 }
  });

  const rawSnapshot = `<html><body>phase2 snapshot ${runId}</body></html>`;
  const snapshotHash = sha256(rawSnapshot);
  const validResultBase = {
    job_id: resultJob.bullJobId,
    worker_id: tempWorkerId,
    provider_slug: 'openai',
    source_url: sourceUrlForOpenAI(),
    collected_at: new Date().toISOString(),
    http_status: 200,
    content_hash: snapshotHash,
    parser_version: 'openai-pricing-v1@1.0.0',
    structured_data: { candidates: [validCandidate()] },
    validation_status: 'valid',
    snapshot: {
      contentType: 'text/html; charset=utf-8',
      rawContent: rawSnapshot,
      byteSize: Buffer.byteLength(rawSnapshot, 'utf8')
    }
  };

  const validResult = await api('POST', '/api/internal/workers/results', {
    workerToken,
    body: validResultBase
  });
  assert(
    validResult.status === 200 &&
      validResult.json?.data?.accepted === true &&
      validResult.json?.data?.duplicate === false &&
      validResult.json?.data?.job?.status === 'completed' &&
      validResult.json?.data?.validation?.parserName === 'openai-pricing-v1' &&
      validResult.json?.data?.validation?.candidateCount === 1,
    'results: valid worker result accepted and job completed',
    JSON.stringify(validResult)
  );
  const [completedRow] = await sql`
    select status, error_code, finished_at, worker_id from collection_jobs where id = ${resultJob.id}`;
  const resultLogs = await sql`
    select count(*)::int as n from collection_job_logs where job_id = ${resultJob.id} and stage = 'result'`;
  const resultLogMeta = await sql`
    select metadata from collection_job_logs where job_id = ${resultJob.id} and stage = 'result' order by id desc limit 1`;
  assert(
    completedRow?.status === 'completed' &&
      completedRow?.error_code === null &&
      completedRow?.finished_at !== null &&
      completedRow?.worker_id === tempWorkerId &&
      resultLogs[0]?.n === 1 &&
      resultLogMeta[0]?.metadata?.contentHash === snapshotHash &&
      resultLogMeta[0]?.metadata?.candidateCount === 1,
    'results: completion state + audit log persisted once',
    JSON.stringify({ completedRow, resultLogs, resultLogMeta })
  );

  const duplicateResult = await api('POST', '/api/internal/workers/results', {
    workerToken,
    body: validResultBase
  });
  const resultLogsAfterDup = await sql`
    select count(*)::int as n from collection_job_logs where job_id = ${resultJob.id} and stage = 'result'`;
  assert(
    duplicateResult.status === 200 &&
      duplicateResult.json?.data?.duplicate === true &&
      resultLogsAfterDup[0]?.n === 1,
    'results: duplicate result POST is idempotent (no duplicate log/row)',
    JSON.stringify({ duplicateResult, resultLogsAfterDup })
  );
  const conflictingResult = await api('POST', '/api/internal/workers/results', {
    workerToken,
    body: { ...validResultBase, content_hash: 'a'.repeat(64) }
  });
  assert(
    conflictingResult.status === 409 && conflictingResult.json?.error?.code === 'JOB_ALREADY_FINALIZED',
    'results: conflicting result for completed job rejected (409)',
    JSON.stringify(conflictingResult)
  );
  const ghostResult = await api('POST', '/api/internal/workers/results', {
    workerToken,
    body: { ...validResultBase, worker_id: `phase2-check-ghost-${runId}` }
  });
  assert(
    ghostResult.status === 404 && ghostResult.json?.error?.code === 'WORKER_NOT_REGISTERED',
    'results: unregistered worker id rejected (404)',
    JSON.stringify(ghostResult)
  );

  // Invalid result variants against an active delayed job.
  const variantJobRes = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: {
      jobType: 'manual_collection',
      supplierSlug: 'openai',
      maxAttempts: 1,
      scheduledAt: futureIso,
      idempotencyKey: `phase2-check-variant-${runId}`,
      payload: { supplierSlug: 'openai' }
    }
  });
  const variantJob = variantJobRes.json?.data?.job;
  assert(variantJobRes.status === 201 && variantJob?.id, 'results: variant job created', JSON.stringify(variantJobRes));
  trackedBullJobIds.add(variantJob.bullJobId);
  await api('POST', '/api/internal/workers/jobs', {
    workerToken,
    body: { job_id: variantJob.bullJobId, worker_id: tempWorkerId, attempt: 1 }
  });
  const variantBase = {
    ...validResultBase,
    job_id: variantJob.bullJobId,
    structured_data: { candidates: [validCandidate()] }
  };
  const variants = [
    {
      label: 'provider mismatch',
      code: 'PROVIDER_MISMATCH',
      body: { ...variantBase, provider_slug: 'anthropic' }
    },
    {
      label: 'source_url not on official allowlist',
      code: 'SOURCE_URL_NOT_ALLOWED',
      body: { ...variantBase, source_url: 'https://evil.example.com/pricing' }
    },
    {
      label: 'source_url private host',
      code: 'SOURCE_URL_NOT_ALLOWED',
      body: { ...variantBase, source_url: 'http://127.0.0.1/pricing' }
    },
    {
      label: 'collected_at in future',
      code: 'COLLECTED_AT_IN_FUTURE',
      body: { ...variantBase, collected_at: new Date(Date.now() + 60 * 60 * 1000).toISOString() }
    },
    {
      label: 'collected_at too old',
      code: 'COLLECTED_AT_TOO_OLD',
      body: { ...variantBase, collected_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() }
    },
    {
      label: 'non-2xx http status',
      code: 'HTTP_STATUS_NOT_SUCCESS',
      body: { ...variantBase, http_status: 404 }
    },
    {
      label: 'parser_version not allowlisted',
      code: 'PARSER_VERSION_NOT_ALLOWED',
      body: { ...variantBase, parser_version: 'openai-pricing-v1@9.9.9' }
    },
    {
      label: 'content_hash mismatch',
      code: 'CONTENT_HASH_MISMATCH',
      body: { ...variantBase, content_hash: 'b'.repeat(64) }
    },
    {
      label: 'snapshot byteSize mismatch',
      code: 'SNAPSHOT_BYTE_SIZE_MISMATCH',
      body: {
        ...variantBase,
        snapshot: {
          ...variantBase.snapshot,
          byteSize: Buffer.byteLength(rawSnapshot, 'utf8') + 1
        }
      }
    },
    {
      label: 'invalid numeric amount in structured data',
      code: 'INVALID_STRUCTURED_DATA',
      body: {
        ...variantBase,
        structured_data: {
          candidates: [{ ...validCandidate(), amount: 'not-a-decimal' }]
        }
      }
    },
    {
      label: 'token rate with wrong billing unit',
      code: 'INVALID_STRUCTURED_DATA',
      body: {
        ...variantBase,
        structured_data: {
          candidates: [{ ...validCandidate(), billingUnit: 'request' }]
        }
      }
    },
    {
      label: 'forbidden publication field',
      code: 'FORBIDDEN_FIELD',
      body: {
        ...variantBase,
        structured_data: { candidates: [], publicationStatus: 'published' }
      }
    },
    {
      label: 'candidate sourceUrl outside provider allowlist',
      code: 'CANDIDATE_SOURCE_URL_NOT_ALLOWED',
      body: {
        ...variantBase,
        structured_data: {
          candidates: [{ ...validCandidate(), sourceUrl: 'https://evil.example.com/pricing' }]
        }
      }
    }
  ];
  let variantRejectPassed = 0;
  for (const variant of variants) {
    const res = await api('POST', '/api/internal/workers/results', {
      workerToken,
      body: variant.body
    });
    if (res.status === 400 && res.json?.error?.code === variant.code) {
      variantRejectPassed += 1;
    } else {
      console.error(`  variant failed: ${variant.label} -> ${res.status} ${JSON.stringify(res.json)}`);
    }
  }
  assert(
    variantRejectPassed === variants.length,
    `results: all ${variants.length} invalid result variants rejected with expected codes`,
    `passed=${variantRejectPassed}/${variants.length}`
  );
  const [variantRow] = await sql`
    select status from collection_jobs where id = ${variantJob.id}`;
  const rejectedLogs = await sql`
    select count(*)::int as n from collection_job_logs where job_id = ${variantJob.id} and stage = 'result_rejected'`;
  assert(
    variantRow?.status === 'active' && rejectedLogs[0]?.n === variants.length,
    'results: rejected submissions keep job active and are logged, not silently dropped',
    JSON.stringify({ variantRow, rejectedLogs })
  );

  const invalidOutcomeResult = await api('POST', '/api/internal/workers/results', {
    workerToken,
    body: {
      ...variantBase,
      validation_status: 'invalid',
      error: { code: 'PARSE_ERROR', message: 'Parser could not extract pricing rows' }
    }
  });
  assert(
    invalidOutcomeResult.status === 200 &&
      invalidOutcomeResult.json?.data?.job?.status === 'failed' &&
      invalidOutcomeResult.json?.data?.job?.errorCode === 'PARSE_ERROR',
    'results: validation_status=invalid marks job failed with worker error',
    JSON.stringify(invalidOutcomeResult)
  );
  const failedResultLogs = await sql`
    select count(*)::int as n from collection_job_logs
    where job_id = ${variantJob.id} and stage = 'result' and level = 'error'`;
  assert(failedResultLogs[0]?.n === 1, 'results: invalid outcome stored as error log', JSON.stringify(failedResultLogs));

  const retryCompleted = await api('POST', `/api/v1/admin/collection-jobs/${resultJob.id}/retry`, {
    sessionToken: adminToken
  });
  assert(
    retryCompleted.status === 409 && retryCompleted.json?.error?.code === 'JOB_NOT_RETRYABLE',
    'jobs: retry on completed job rejected (409)',
    JSON.stringify(retryCompleted)
  );

  // ---------------------------------------------------------------
  // 7. Real worker <-> control plane communication
  // ---------------------------------------------------------------
  const childWorkerId = `phase2-check-child-${runId}`;
  createdWorkerIds.push(childWorkerId);
  // Point the child worker at a fixture directory that does not contain
  // openai.html so collection fails deterministically with FIXTURE_MISSING
  // (FETCH_FAILED) without touching the network.
  const childWorker = spawnWorker({
    workerId: childWorkerId,
    extraEnv: { COLLECTION_FIXTURE_DIR: path.join(rootDir, 'fixtures') }
  });
  await waitFor(
    async () => {
      const rows = await sql`
        select worker_id from worker_instances
        where worker_id = ${childWorkerId} and status = 'active'`;
      return rows.length > 0;
    },
    { timeoutMs: 20000, label: 'child worker registered' }
  );

  const workerJobRes = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body: {
      jobType: 'manual_collection',
      supplierSlug: 'openai',
      maxAttempts: 1,
      idempotencyKey: `phase2-check-workerflow-${runId}`,
      payload: { supplierSlug: 'openai' }
    }
  });
  const workerJob = workerJobRes.json?.data?.job;
  assert(workerJobRes.status === 201 && workerJob?.id, 'worker flow: job created for worker', JSON.stringify(workerJobRes));
  trackedBullJobIds.add(workerJob.bullJobId);

  const workerFailed = await waitFor(
    async () => {
      const res = await api('GET', `/api/v1/admin/collection-jobs/${workerJob.id}`, {
        sessionToken: adminToken
      });
      const data = res.json?.data;
      if (data?.job?.status === 'failed') return data;
      return null;
    },
    { timeoutMs: 20000, label: 'worker job failed' }
  );
  assert(
    workerFailed.job.workerId === childWorkerId &&
      workerFailed.job.errorCode === 'FETCH_FAILED' &&
      workerFailed.job.attemptCount === 1 &&
      workerFailed.logs.some((l) => l.stage === 'started' && l.workerId === childWorkerId) &&
      workerFailed.logs.some((l) => l.stage === 'failed' && l.level === 'error'),
    'worker flow: real worker reports start and failure to control plane',
    JSON.stringify({ job: workerFailed.job, logs: workerFailed.logs })
  );

  const retryWorkerJob = await api('POST', `/api/v1/admin/collection-jobs/${workerJob.id}/retry`, {
    sessionToken: adminToken
  });
  const retriedJob = retryWorkerJob.json?.data?.job;
  assert(
    retryWorkerJob.status === 200 &&
      retriedJob?.status === 'queued' &&
      retriedJob?.bullJobId &&
      retriedJob?.bullJobId !== workerJob.bullJobId,
    'worker flow: retry re-enqueues with new queue id',
    JSON.stringify(retryWorkerJob)
  );
  if (retriedJob?.bullJobId) trackedBullJobIds.add(retriedJob.bullJobId);
  const workerFailedAgain = await waitFor(
    async () => {
      const res = await api('GET', `/api/v1/admin/collection-jobs/${workerJob.id}`, {
        sessionToken: adminToken
      });
      const data = res.json?.data;
      if (
        data?.job?.status === 'failed' &&
        data.job.bullJobId === retriedJob?.bullJobId
      ) {
        return data;
      }
      return null;
    },
    { timeoutMs: 20000, label: 'retried worker job failed again' }
  );
  const startedLogs = workerFailedAgain.logs.filter((l) => l.stage === 'started');
  assert(
    startedLogs.length === 2 &&
      workerFailedAgain.logs.filter((l) => l.stage === 'retry').length === 1 &&
      workerFailedAgain.job.errorCode === 'FETCH_FAILED',
    'worker flow: retry executed again and logged second attempt',
    JSON.stringify({ startedLogs: startedLogs.length, logs: workerFailedAgain.logs.map((l) => l.stage) })
  );

  // Graceful shutdown marks child worker offline.
  if (childWorker.child.connected) childWorker.child.send({ type: 'shutdown' });
  const childExit = await waitForExit(childWorker, 15000);
  assert(childExit.code === 0, 'worker flow: child worker graceful shutdown exit 0', JSON.stringify(childExit));

  // ---------------------------------------------------------------
  // 8. Monitoring APIs
  // ---------------------------------------------------------------
  const overview = await api('GET', '/api/v1/admin/monitoring/overview', {
    sessionToken: adminToken
  });
  const overviewData = overview.json?.data;
  const overviewText = JSON.stringify(overview.json ?? {});
  assert(
    overview.status === 200 &&
      typeof overviewData?.generatedAt === 'string' &&
      overviewData?.workers?.total >= 2 &&
      overviewData?.workers?.offline >= 1 &&
      overviewData?.queue?.available === true &&
      typeof overviewData?.queue?.counts === 'object' &&
      overviewData?.jobs?.total >= 5 &&
      overviewData?.jobs?.byStatus?.completed >= 1 &&
      overviewData?.jobs?.byStatus?.failed >= 2 &&
      overviewData?.jobs?.byStatus?.dead_letter >= 1 &&
      typeof overviewData?.jobs?.retries === 'number' &&
      overviewData?.rates &&
      'providerSuccessRate' in overviewData.rates &&
      'parserFailureRate' in overviewData.rates &&
      'validationFailureRate' in overviewData.rates,
    'monitoring: overview returns workers/queue/jobs/rates',
    JSON.stringify(overviewData)
  );
  assert(
    !overviewText.includes(workerToken) &&
      !overviewText.includes(redisUrl) &&
      !overviewText.includes('redis://'),
    'monitoring: overview does not leak secrets or redis url'
  );

  const providersRes = await api('GET', '/api/v1/admin/monitoring/providers', {
    sessionToken: adminToken
  });
  const providerRow = providersRes.json?.data?.providers?.find(
    (p) => p.supplierId === fixtureSupplierId
  );
  assert(
    providersRes.status === 200 &&
      providerRow &&
      providerRow.totalJobs >= 5 &&
      providerRow.completed >= 1 &&
      providerRow.failed >= 1 &&
      providerRow.deadLetter >= 1 &&
      typeof providerRow.successRate === 'number',
    'monitoring: providers returns per-provider job stats',
    JSON.stringify(providerRow)
  );

  const workersRes = await api('GET', '/api/v1/admin/monitoring/workers', {
    sessionToken: adminToken
  });
  const tempWorkerView = workersRes.json?.data?.workers?.find(
    (w) => w.workerId === tempWorkerId
  );
  const childWorkerView = workersRes.json?.data?.workers?.find(
    (w) => w.workerId === childWorkerId
  );
  assert(
    workersRes.status === 200 &&
      tempWorkerView &&
      typeof tempWorkerView.heartbeatAgeMs === 'number' &&
      childWorkerView &&
      childWorkerView.effectiveStatus === 'offline' &&
      typeof childWorkerView.activeJobs === 'number',
    'monitoring: workers returns heartbeat ages and active/offline status',
    JSON.stringify({ tempWorkerView, childWorkerView })
  );

  const failedJobsRes = await api('GET', '/api/v1/admin/monitoring/failed-jobs?supplierSlug=openai&limit=100', {
    sessionToken: adminToken
  });
  const failedJobIds = (failedJobsRes.json?.data?.jobs ?? []).map((j) => j.id);
  assert(
    failedJobsRes.status === 200 &&
      failedJobIds.includes(dlJob.id) &&
      failedJobIds.includes(workerJob.id) &&
      failedJobsRes.json.data.jobs.every((j) => ['failed', 'dead_letter'].includes(j.status)),
    'monitoring: failed-jobs lists failed/dead_letter jobs filtered by supplier',
    JSON.stringify({ total: failedJobsRes.json?.data?.total, ids: failedJobIds.slice(0, 10) })
  );
  const failedJobsEmpty = await api('GET', `/api/v1/admin/monitoring/failed-jobs?supplierSlug=${missingSlug}`, {
    sessionToken: adminToken
  });
  assert(
    failedJobsEmpty.status === 200 && (failedJobsEmpty.json?.data?.jobs ?? []).length === 0,
    'monitoring: failed-jobs filter for other supplier returns empty',
    JSON.stringify(failedJobsEmpty)
  );

  // ---------------------------------------------------------------
  // 9. Queued execution mode + queue outage (production server, no Redis)
  // ---------------------------------------------------------------
  if (skipProdServer) {
    skip('queued mode + queue outage', 'PHASE2_SKIP_PROD_SERVER=1');
  } else if (!fs.existsSync(path.join(rootDir, '.next', 'BUILD_ID'))) {
    skip('queued mode + queue outage', 'production build (.next/BUILD_ID) missing');
  } else {
    const prodPort = 3101;
    const prodBase = `http://localhost:${prodPort}`;
    const prodServer = spawnProdServer(prodPort);
    try {
      const ready = await waitFor(
        async () => {
          try {
            const res = await http(prodBase, 'GET', '/api/v1/admin/monitoring/overview', {
              sessionToken: adminToken,
              timeoutMs: 4000
            });
            return res.status === 200;
          } catch {
            return false;
          }
        },
        { timeoutMs: 60000, intervalMs: 500, label: 'production server ready on 3101' }
      );
      assert(Boolean(ready), 'queued mode: production test server started');

      const homeRes = await http(prodBase, 'GET', '/');
      assert(homeRes.status === 200, 'queue outage: website remains available on queued-mode server', `status=${homeRes.status}`);

      const outageKey = `phase2-check-outage-${runId}`;
      const outageCreate = await http(prodBase, 'POST', '/api/v1/admin/collection-jobs', {
        sessionToken: adminToken,
        body: {
          jobType: 'manual_collection',
          supplierSlug: 'openai',
          idempotencyKey: outageKey,
          payload: { supplierSlug: 'openai' }
        },
        timeoutMs: 20000
      });
      assert(
        outageCreate.status === 503 && outageCreate.json?.error?.code === 'QUEUE_UNAVAILABLE',
        'queue outage: job creation returns explicit 503 QUEUE_UNAVAILABLE',
        JSON.stringify(outageCreate)
      );
      const [outageRow] = await sql`
        select id, status, error_code from collection_jobs where idempotency_key = ${outageKey}`;
      const outageLog = await sql`
        select count(*)::int as n from collection_job_logs
        where job_id = ${outageRow?.id ?? -1} and stage = 'enqueue_failed'`;
      assert(
        outageRow?.status === 'failed' &&
          outageRow?.error_code === 'QUEUE_UNAVAILABLE' &&
          outageLog[0]?.n === 1,
        'queue outage: failed job row + audit log recorded, never reported success',
        JSON.stringify({ outageRow, outageLog })
      );

      const queuedRun = await http(prodBase, 'POST', '/api/intelligence/admin/collection-runs', {
        sessionToken: adminToken,
        body: { supplierSlug: 'openai', triggerType: 'manual' },
        timeoutMs: 20000
      });
      assert(
        queuedRun.status === 503 && queuedRun.json?.error?.code === 'QUEUE_UNAVAILABLE',
        'queued mode: admin collection-runs routes to queue (503 on outage, no inline fetch)',
        JSON.stringify(queuedRun)
      );
      const [queuedOutageRow] = await sql`
        select id, status, error_code from collection_jobs
        where supplier_id = ${fixtureSupplierId}
          and idempotency_key not like 'phase2-check-%'
          and status = 'failed' and error_code = 'QUEUE_UNAVAILABLE'
        order by id desc limit 1`;
      assert(
        Boolean(queuedOutageRow),
        'queued mode: collection-runs attempt persisted as failed queue job',
        JSON.stringify(queuedOutageRow)
      );
    } finally {
      await stopChild(prodServer);
    }
  }
}

try {
  await main();
} catch (err) {
  failed += 1;
  console.error('FATAL', err && err.stack ? err.stack : err);
} finally {
  await cleanup();
}
console.log(`\nPhase 2 checks: ${passed} passed, ${failed} failed, ${skipped} skipped`);
process.exit(failed === 0 ? 0 : 1);
