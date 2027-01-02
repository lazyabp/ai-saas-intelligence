// Phase 3 integration checks: worker -> control-plane provider collection.
// Spawns a production Next.js server (queued execution mode) and real worker
// processes, creates fixture suppliers/sources/models for all five providers,
// verifies snapshots + pending candidates + run lifecycle persist through the
// control plane, verifies forged results are rejected and malformed fixtures
// fail safely, and cleans up every row/queue job/process it creates.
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

const fixtureDir = path.join(rootDir, 'fixtures/collection');
const providerSlugs = ['openai', 'anthropic', 'google-gemini', 'deepseek', 'mistral'];
const fixtureFiles = {
  openai: 'openai.html',
  anthropic: 'anthropic.html',
  'google-gemini': 'google-gemini.html',
  deepseek: 'deepseek.html',
  mistral: 'mistral.html'
};

const expectations = {};
for (const slug of providerSlugs) {
  const rawContent = fs.readFileSync(path.join(fixtureDir, fixtureFiles[slug]), 'utf8');
  const parsed = PARSERS[slug].parse(rawContent, {
    sourceUrl: DEFAULT_OFFICIAL_PRICING_URLS[slug],
    contentType: 'text/html; charset=utf-8'
  });
  expectations[slug] = {
    rawContent,
    contentHash: contentHashOf(rawContent),
    candidateHashes: parsed.candidates.map((c) => candidateHashOf(c)).sort(),
    candidateCount: parsed.candidates.length,
    rawModelIds: parsed.rawModelIds,
    parserName: PARSERS[slug].name,
    parserVersion: PARSERS[slug].version
  };
}

const runId = Date.now().toString(36);
const serverPort = 3102;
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
const createdSupplierIds = [];
const createdSourceIds = [];
const createdWorkerIds = [];
const supplierBySlug = {};
const sourceBySlug = {};
let malformedTempDir = null;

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
  const headers = { ...(options.headers ?? {}) };
  if (options.sessionToken) headers.cookie = `session=${options.sessionToken}`;
  if (options.workerToken) headers.authorization = `Bearer ${options.workerToken}`;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${routePath}`, {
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

async function stopChild(info, timeoutMs = 8000) {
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

function spawnWorker(workerId, extraEnv = {}) {
  return spawnChild(
    workerId,
    [workerEntry],
    {
      WORKER_ID: workerId,
      WORKER_API_KEY: workerToken,
      REDIS_URL: redisUrl,
      INTERNAL_API_URL: baseUrl,
      WORKER_CONCURRENCY: '1',
      WORKER_PROVIDER_LIMIT: '1',
      WORKER_POLL_INTERVAL: '300',
      WORKER_SHUTDOWN_TIMEOUT: '5000',
      WORKER_JOB_TIMEOUT_MS: '20000',
      COLLECTION_FIXTURE_DIR: fixtureDir,
      ...extraEnv
    }
  );
}

async function createJob(body) {
  const res = await api('POST', '/api/v1/admin/collection-jobs', {
    sessionToken: adminToken,
    body
  });
  if (res.status !== 201 || !res.json?.data?.job?.id) {
    throw new Error(`Failed to create job ${body.jobType} for ${body.supplierSlug}: ${res.status} ${res.text}`);
  }
  const job = res.json.data.job;
  if (job.bullJobId) trackedBullJobIds.add(job.bullJobId);
  return job;
}

async function waitJobDone(jobId, { timeoutMs = 30000, label = `job ${jobId}` } = {}) {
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

async function latestResultLog(jobId) {
  const rows = await sql`
    select metadata, level, message from collection_job_logs
    where job_id = ${Number(jobId)} and stage = 'result'
    order by id desc limit 1`;
  return rows[0] ?? null;
}

async function pendingCandidateCount(sourceId) {
  const rows = await sql`
    select count(*)::int as n from ai_change_candidates
    where source_id = ${Number(sourceId)} and status = 'pending'`;
  return rows[0]?.n ?? 0;
}

async function priceVersionCount(supplierId) {
  const rows = await sql`
    select count(*)::int as n from ai_price_versions where supplier_id = ${Number(supplierId)}`;
  return rows[0]?.n ?? 0;
}

function sorted(values) {
  return [...values].sort();
}

function sameList(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

async function cleanup() {
  for (const info of children) {
    await stopChild(info);
  }
  try {
    for (const id of trackedBullJobIds) {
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
    if (createdWorkerIds.length > 0) {
      await sql`delete from worker_heartbeats where worker_id = any(${createdWorkerIds})`;
      await sql`delete from worker_instances where worker_id = any(${createdWorkerIds})`;
    }
    if (createdSupplierIds.length > 0 || createdSourceIds.length > 0) {
      const supplierIds = createdSupplierIds;
      const sourceIds = createdSourceIds;
      await sql.begin(async (tx) => {
        await tx`SET LOCAL session_replication_role = 'replica'`;
        await tx`delete from ai_review_logs where candidate_id in (select id from ai_change_candidates where supplier_id = any(${supplierIds}))`;
        await tx`delete from ai_change_candidates where supplier_id = any(${supplierIds})`;
        await tx`delete from ai_price_conditions where price_id in (select id from ai_price_versions where supplier_id = any(${supplierIds}))`;
        await tx`delete from ai_price_versions where supplier_id = any(${supplierIds})`;
        await tx`delete from collection_job_logs where job_id in (select id from collection_jobs where supplier_id = any(${supplierIds}))`;
        await tx`delete from collection_jobs where supplier_id = any(${supplierIds})`;
        await tx`delete from ai_price_snapshots where source_id = any(${sourceIds})`;
        await tx`delete from ai_collection_runs where supplier_id = any(${supplierIds})`;
        await tx`delete from ai_models where supplier_id = any(${supplierIds})`;
        await tx`delete from ai_price_sources where id = any(${sourceIds})`;
        await tx`delete from ai_suppliers where id = any(${supplierIds})`;
      });
    }
  } catch (err) {
    console.error('cleanup DB error:', err && err.stack ? err.stack : err);
  }
  try {
    if (malformedTempDir && fs.existsSync(malformedTempDir)) {
      fs.rmSync(malformedTempDir, { recursive: true, force: true });
    }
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

async function main() {
  const users = await sql`select id, platform_role from users where deleted_at is null order by id`;
  const adminId = users.find((u) => u.platform_role === 'admin')?.id;
  if (!adminId) throw new Error('Need an existing admin user');
  adminToken = tokenFor(adminId);

  const existing = await sql`select slug from ai_suppliers where slug = any(${providerSlugs})`;
  if (existing.length > 0) {
    throw new Error(
      `Existing suppliers already use provider slugs: ${existing.map((r) => r.slug).join(', ')}; cannot run fixture test safely.`
    );
  }

  // Start production server in queued execution mode.
  const server = spawnChild(
    'next-server',
    [path.join(rootDir, 'node_modules/next/dist/bin/next'), 'start', '-p', String(serverPort)],
    {
      NODE_ENV: 'production',
      REDIS_URL: redisUrl,
      COLLECTION_EXECUTION_MODE: 'queued',
      INTERNAL_API_URL: baseUrl
    }
  );
  const ready = await waitFor(
    async () => {
      try {
        const res = await api('GET', '/api/v1/admin/monitoring/overview', {
          sessionToken: adminToken,
          timeoutMs: 4000
        });
        return res.status === 200;
      } catch {
        return false;
      }
    },
    { timeoutMs: 60000, intervalMs: 400, label: 'production server ready' }
  );
  assert(Boolean(ready), 'setup: production server ready in queued mode');
  void server;

  // Create fixture suppliers, sources and models.
  for (const slug of providerSlugs) {
    const officialUrl = DEFAULT_OFFICIAL_PRICING_URLS[slug];
    const supRes = await api('POST', '/api/intelligence/admin/providers', {
      sessionToken: adminToken,
      body: {
        slug,
        name: `Phase3 Fixture ${slug} ${runId}`,
        website: `https://${new URL(officialUrl).hostname}/`,
        pricingUrl: officialUrl,
        providerCategory: 'api',
        supportedModalities: ['text'],
        verificationStatus: 'verified'
      }
    });
    if (supRes.status !== 201 || !supRes.json?.data?.id) {
      throw new Error(`supplier create failed for ${slug}: ${supRes.status} ${supRes.text}`);
    }
    const supplierId = supRes.json.data.id;
    createdSupplierIds.push(supplierId);
    supplierBySlug[slug] = { id: supplierId, officialUrl };

    const srcRes = await api('POST', '/api/intelligence/admin/sources', {
      sessionToken: adminToken,
      body: {
        supplierId,
        url: officialUrl,
        title: `Phase3 Fixture ${slug} pricing page`,
        sourceType: 'pricing_page',
        isActive: true
      }
    });
    if (srcRes.status !== 201 || !srcRes.json?.data?.id) {
      throw new Error(`source create failed for ${slug}: ${srcRes.status} ${srcRes.text}`);
    }
    const sourceId = srcRes.json.data.id;
    createdSourceIds.push(sourceId);
    sourceBySlug[slug] = { id: sourceId, url: officialUrl };

    for (const rawModelId of expectations[slug].rawModelIds) {
      const modelRes = await api('POST', '/api/intelligence/admin/models', {
        sessionToken: adminToken,
        body: {
          supplierId,
          modelId: rawModelId,
          slug: `p3-${slug}-${rawModelId}-${runId}`.slice(0, 170),
          modelName: rawModelId,
          modality: 'text',
          inputModalities: ['text'],
          outputModalities: ['text'],
          modelStatus: 'active',
          verificationStatus: 'verified',
          sourceUrl: officialUrl
        }
      });
      if (modelRes.status !== 201 || !modelRes.json?.data?.id) {
        throw new Error(`model create failed for ${slug}/${rawModelId}: ${modelRes.status} ${modelRes.text}`);
      }
    }
  }
  assert(
    createdSupplierIds.length === 5 && createdSourceIds.length === 5,
    'setup: fixture suppliers, sources and models created for all five providers'
  );

  const mainWorkerId = `phase3-check-worker-${runId}`;
  createdWorkerIds.push(mainWorkerId);
  const mainWorker = spawnWorker(mainWorkerId);
  await waitFor(
    async () => {
      const rows = await sql`select worker_id from worker_instances where worker_id = ${mainWorkerId} and status = 'active'`;
      return rows.length > 0;
    },
    { timeoutMs: 20000, label: 'main worker registered' }
  );
  assert(true, 'worker: main worker registered with control plane');
  void mainWorker;

  // ---------------------------------------------------------------
  // 1. Primary collection job per provider via worker -> control plane
  // ---------------------------------------------------------------
  const primaryJobTypes = {
    openai: 'provider_price_collection',
    anthropic: 'provider_page_collection',
    'google-gemini': 'provider_price_collection',
    deepseek: 'provider_price_collection',
    mistral: 'provider_price_collection'
  };

  for (const slug of providerSlugs) {
    const exp = expectations[slug];
    const supplier = supplierBySlug[slug];
    const source = sourceBySlug[slug];
    const job = await createJob({
      jobType: primaryJobTypes[slug],
      supplierSlug: slug,
      idempotencyKey: `phase3-primary-${slug}-${runId}`,
      payload: { supplierSlug: slug, sourceId: source.id }
    });
    const detail = await waitJobDone(job.id, { label: `primary ${slug} job` });
    const runIdValue = detail.job.collectionRunId;
    assert(
      `${slug}: worker job completed and linked to collection run`,
      detail.job.status === 'completed' &&
        detail.job.errorCode === null &&
        detail.job.workerId === mainWorkerId &&
        typeof runIdValue === 'number' &&
        detail.logs.some((l) => l.stage === 'started' && l.workerId === mainWorkerId) &&
        detail.logs.some((l) => l.stage === 'result' && l.level === 'info'),
      JSON.stringify({ status: detail.job.status, errorCode: detail.job.errorCode, workerId: detail.job.workerId, runIdValue })
    );
    if (typeof runIdValue !== 'number') continue;

    const [run] = await sql`select * from ai_collection_runs where id = ${runIdValue}`;
    assert(
      `${slug}: collection run completed with matching content hash and candidate count`,
      run?.status === 'completed' &&
        run?.trigger_type === 'api' &&
        run?.content_hash === exp.contentHash &&
        run?.content_changed === true &&
        Number(run?.candidates_created) === exp.candidateCount &&
        run?.finished_at !== null,
      JSON.stringify({ status: run?.status, hashMatch: run?.content_hash === exp.contentHash, created: run?.candidates_created, expected: exp.candidateCount })
    );

    const snapshots = await sql`select * from ai_price_snapshots where collection_run_id = ${runIdValue} order by id`;
    const snapshot = snapshots[0];
    assert(
      `${slug}: snapshot persisted with fixture raw content and parsed parser metadata`,
      snapshots.length === 1 &&
        snapshot.source_id === source.id &&
        snapshot.content_hash === exp.contentHash &&
        snapshot.raw_content === exp.rawContent &&
        Number(snapshot.byte_size) === Buffer.byteLength(exp.rawContent, 'utf8') &&
        snapshot.parse_status === 'parsed' &&
        snapshot.parse_error === null &&
        snapshot.parser_name === exp.parserName &&
        snapshot.parser_version === exp.parserVersion &&
        snapshot.http_status === 200,
      JSON.stringify({
        snapshots: snapshots.length,
        hash: snapshot?.content_hash === exp.contentHash,
        raw: snapshot?.raw_content === exp.rawContent,
        parse: snapshot?.parse_status,
        parser: `${snapshot?.parser_name}@${snapshot?.parser_version}`
      })
    );

    const candidates = await sql`
      select candidate_hash, model_id, snapshot_id, proposed_price, status, change_type
      from ai_change_candidates where collection_run_id = ${runIdValue} order by id`;
    const dbHashes = sorted(candidates.map((c) => c.candidate_hash));
    assert(
      `${slug}: pending candidates persisted identical to existing parser output`,
      candidates.length === exp.candidateCount &&
        sameList(dbHashes, exp.candidateHashes) &&
        candidates.every(
          (c) =>
            c.status === 'pending' &&
            c.change_type === 'new' &&
            c.model_id !== null &&
            Number(c.snapshot_id) === Number(snapshot?.id) &&
            candidateHashOf(c.proposed_price) === c.candidate_hash
        ),
      JSON.stringify({
        count: candidates.length,
        expected: exp.candidateCount,
        hashesMatch: sameList(dbHashes, exp.candidateHashes),
        linked: candidates.every((c) => c.model_id !== null)
      })
    );

    const resultLog = await latestResultLog(job.id);
    assert(
      `${slug}: result log records persistence details`,
      resultLog?.metadata?.persisted === 'snapshot_run_candidates' &&
        resultLog?.metadata?.validationStatus === 'valid' &&
        resultLog?.metadata?.candidatesCreated === exp.candidateCount &&
        resultLog?.metadata?.collectionRunId === runIdValue &&
        Number(resultLog?.metadata?.snapshotId) === Number(snapshot?.id),
      JSON.stringify(resultLog?.metadata ?? null)
    );

    const [sourceRow] = await sql`select last_fetched_at from ai_price_sources where id = ${source.id}`;
    assert(
      `${slug}: source last_fetched_at updated`,
      sourceRow?.last_fetched_at !== null && sourceRow?.last_fetched_at !== undefined
    );
    assert(
      `${slug}: no price versions published by collection`,
      (await priceVersionCount(supplier.id)) === 0
    );
  }

  // ---------------------------------------------------------------
  // 2. Extra job types through the same worker
  // ---------------------------------------------------------------
  {
    const slug = 'anthropic';
    const exp = expectations[slug];
    const source = sourceBySlug[slug];
    const job = await createJob({
      jobType: 'model_metadata_collection',
      supplierSlug: slug,
      idempotencyKey: `phase3-metadata-${slug}-${runId}`,
      payload: { supplierSlug: slug, sourceId: source.id }
    });
    const detail = await waitJobDone(job.id, { label: 'metadata job' });
    const runIdValue = detail.job.collectionRunId;
    const [run] = await sql`select * from ai_collection_runs where id = ${runIdValue}`;
    const [snapshot] = await sql`select * from ai_price_snapshots where collection_run_id = ${runIdValue}`;
    const candidates = await sql`select id from ai_change_candidates where collection_run_id = ${runIdValue}`;
    const resultLog = await latestResultLog(job.id);
    assert(
      'model metadata job: completes with snapshot, run and no price candidates',
      detail.job.status === 'completed' &&
        run?.status === 'completed' &&
        Number(run?.candidates_created) === 0 &&
        snapshot?.parse_status === 'parsed' &&
        snapshot?.content_hash === exp.contentHash &&
        candidates.length === 0 &&
        resultLog?.metadata?.modelCount === exp.rawModelIds.length &&
        resultLog?.metadata?.persisted === 'snapshot_run_candidates',
      JSON.stringify({ status: detail.job.status, candidates: candidates.length, modelCount: resultLog?.metadata?.modelCount })
    );
  }

  {
    const slug = 'deepseek';
    const exp = expectations[slug];
    const source = sourceBySlug[slug];
    const supplier = supplierBySlug[slug];
    // source_snapshot_creation payloads require an existing collectionRunId FK;
    // seed a terminal placeholder run (the worker start creates its own run).
    const [placeholderRun] = await sql`
      insert into ai_collection_runs (supplier_id, source_id, trigger_type, status, finished_at)
      values (${supplier.id}, ${source.id}, 'api', 'failed', now())
      returning id`;
    const placeholderRunId = Number(placeholderRun.id);
    const job = await createJob({
      jobType: 'source_snapshot_creation',
      supplierSlug: slug,
      idempotencyKey: `phase3-snapshot-${slug}-${runId}`,
      payload: { sourceId: source.id, collectionRunId: placeholderRunId }
    });
    const detail = await waitJobDone(job.id, { label: 'source snapshot job' });
    const runIdValue = detail.job.collectionRunId;
    const [run] = await sql`select * from ai_collection_runs where id = ${runIdValue}`;
    const [snapshot] = await sql`select * from ai_price_snapshots where collection_run_id = ${runIdValue}`;
    const candidates = await sql`select id from ai_change_candidates where collection_run_id = ${runIdValue}`;
    const resultLog = await latestResultLog(job.id);
    assert(
      'source snapshot job: completes with skipped parse status and no candidates',
      detail.job.status === 'completed' &&
        run?.status === 'completed' &&
        Number(run?.candidates_created) === 0 &&
        snapshot?.parse_status === 'skipped' &&
        snapshot?.content_hash === exp.contentHash &&
        snapshot?.raw_content === exp.rawContent &&
        candidates.length === 0 &&
        resultLog?.metadata?.validationStatus === 'skipped' &&
        resultLog?.metadata?.persisted === 'snapshot_run_candidates',
      JSON.stringify({ status: detail.job.status, parseStatus: snapshot?.parse_status, validation: resultLog?.metadata?.validationStatus })
    );
  }

  // Duplicate collection on the same source: same content hash, no new pending
  // candidates (pending-hash deduplication), content_changed false.
  for (const spec of [
    { slug: 'openai', jobType: 'provider_page_collection', label: 'provider_page_collection duplicate' },
    { slug: 'mistral', jobType: 'manual_collection', label: 'manual_collection duplicate' }
  ]) {
    const exp = expectations[spec.slug];
    const source = sourceBySlug[spec.slug];
    const job = await createJob({
      jobType: spec.jobType,
      supplierSlug: spec.slug,
      idempotencyKey: `phase3-dup-${spec.slug}-${runId}`,
      payload: { supplierSlug: spec.slug, sourceId: source.id }
    });
    const detail = await waitJobDone(job.id, { label: `${spec.label} job` });
    const runIdValue = detail.job.collectionRunId;
    const [run] = await sql`select * from ai_collection_runs where id = ${runIdValue}`;
    const resultLog = await latestResultLog(job.id);
    const pending = await pendingCandidateCount(source.id);
    assert(
      `${spec.slug}: ${spec.label} run does not duplicate pending candidates`,
      detail.job.status === 'completed' &&
        run?.status === 'completed' &&
        run?.content_hash === exp.contentHash &&
        run?.content_changed === false &&
        Number(run?.candidates_created) === 0 &&
        resultLog?.metadata?.skippedDuplicates === exp.candidateCount &&
        resultLog?.metadata?.contentChanged === false &&
        pending === exp.candidateCount,
      JSON.stringify({
        status: detail.job.status,
        contentChanged: run?.content_changed,
        created: run?.candidates_created,
        skipped: resultLog?.metadata?.skippedDuplicates,
        pending,
        expected: exp.candidateCount
      })
    );
  }

  // ---------------------------------------------------------------
  // 3. Malformed fixture: worker reports invalid result -> failed job/run
  // ---------------------------------------------------------------
  // Stop the main worker first so the malformed fixture job is only consumed
  // by the worker configured with the malformed fixture directory.
  const mainExit = await stopChild(mainWorker, 10000);
  assert(
    'worker: main worker graceful shutdown exit 0',
    mainExit.code === 0,
    JSON.stringify(mainExit)
  );
  {
    malformedTempDir = path.join(rootDir, 'fixtures', `.phase3-tmp-malformed-${runId}`);
    fs.mkdirSync(malformedTempDir, { recursive: true });
    const malformedRaw = fs.readFileSync(path.join(fixtureDir, 'openai-malformed.html'), 'utf8');
    fs.writeFileSync(path.join(malformedTempDir, 'openai.html'), malformedRaw, 'utf8');
    const malformedWorkerId = `phase3-check-malformed-${runId}`;
    createdWorkerIds.push(malformedWorkerId);
    const malformedWorker = spawnWorker(malformedWorkerId, {
      COLLECTION_FIXTURE_DIR: malformedTempDir
    });
    await waitFor(
      async () => {
        const rows = await sql`select worker_id from worker_instances where worker_id = ${malformedWorkerId} and status = 'active'`;
        return rows.length > 0;
      },
      { timeoutMs: 20000, label: 'malformed worker registered' }
    );

    const source = sourceBySlug.openai;
    const supplier = supplierBySlug.openai;
    const exp = expectations.openai;
    const pendingBefore = await pendingCandidateCount(source.id);
    const job = await createJob({
      jobType: 'provider_price_collection',
      supplierSlug: 'openai',
      maxAttempts: 1,
      idempotencyKey: `phase3-malformed-${runId}`,
      payload: { supplierSlug: 'openai', sourceId: source.id }
    });
    const detail = await waitJobDone(job.id, { label: 'malformed job' });
    const runIdValue = detail.job.collectionRunId;
    const resultLog = await latestResultLog(job.id);
    const [run] = await sql`select * from ai_collection_runs where id = ${runIdValue}`;
    const snapshots = await sql`select * from ai_price_snapshots where collection_run_id = ${runIdValue}`;
    const snapshot = snapshots[0];
    const candidates = await sql`select id from ai_change_candidates where collection_run_id = ${runIdValue}`;
    const pendingAfter = await pendingCandidateCount(source.id);
    assert(
      'malformed fixture: job marked failed with PARSE_ERROR by control plane',
      detail.job.status === 'failed' &&
        detail.job.errorCode === 'PARSE_ERROR' &&
        detail.job.workerId === malformedWorkerId &&
        resultLog?.level === 'error' &&
        resultLog?.metadata?.validationStatus === 'invalid' &&
        resultLog?.metadata?.persisted === 'snapshot_run_candidates',
      JSON.stringify({ status: detail.job.status, errorCode: detail.job.errorCode, log: resultLog?.metadata?.validationStatus })
    );
    assert(
      'malformed fixture: snapshot stored as failed and run failed without candidates',
      snapshots.length === 1 &&
        snapshot.parse_status === 'failed' &&
        typeof snapshot.parse_error === 'string' &&
        snapshot.parse_error.includes('No OpenAI data-model rows found') &&
        snapshot.raw_content === malformedRaw &&
        run?.status === 'failed' &&
        typeof run?.error_message === 'string' &&
        run.error_message.startsWith('PARSE_ERROR') &&
        Number(run?.candidates_created) === 0 &&
        candidates.length === 0 &&
        pendingAfter === pendingBefore &&
        (await priceVersionCount(supplier.id)) === 0,
      JSON.stringify({
        snapshots: snapshots.length,
        parseStatus: snapshot?.parse_status,
        parseError: snapshot?.parse_error,
        runStatus: run?.status,
        runError: run?.error_message,
        pendingBefore,
        pendingAfter
      })
    );
    const malformedExit = await stopChild(malformedWorker, 10000);
    assert(
      'malformed fixture: worker graceful shutdown exit 0',
      malformedExit.code === 0,
      JSON.stringify(malformedExit)
    );
    // prevent duplicate stop in cleanup
    malformedWorker.child.removeAllListeners('exit');
  }

  // ---------------------------------------------------------------
  // 4. Forged worker results rejected by control plane
  // ---------------------------------------------------------------
  {
    const forgedWorkerId = `phase3-forged-worker-${runId}`;
    createdWorkerIds.push(forgedWorkerId);
    const reg = await api('POST', '/api/internal/workers/register', {
      workerToken,
      body: {
        workerId: forgedWorkerId,
        hostname: 'phase3-check-host',
        version: '1.0.0',
        concurrency: 1,
        capabilities: { jobTypes: ['test_job'] }
      }
    });
    assert(reg.status === 200, 'forged results: temp worker registered', `${reg.status} ${reg.text}`);

    const source = sourceBySlug.openai;
    const supplier = supplierBySlug.openai;
    const exp = expectations.openai;
    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const forgedJob = await createJob({
      jobType: 'manual_collection',
      supplierSlug: 'openai',
      maxAttempts: 1,
      scheduledAt: futureIso,
      idempotencyKey: `phase3-forged-${runId}`,
      payload: { supplierSlug: 'openai', sourceId: source.id }
    });
    const startRes = await api('POST', '/api/internal/workers/jobs', {
      workerToken,
      body: { job_id: forgedJob.bullJobId, worker_id: forgedWorkerId, attempt: 1 }
    });
    assert(startRes.status === 200, 'forged results: job started via internal API', `${startRes.status} ${startRes.text}`);

    const forgedSnapshot = `<html><body>phase3 forged ${runId}</body></html>`;
    const forgedHash = crypto.createHash('sha256').update(forgedSnapshot, 'utf8').digest('hex');
    const forgedCandidate = {
      rawModelId: 'fixture-openai-alpha',
      rateType: 'input_tokens',
      amount: '0.0100',
      currency: 'USD',
      billingUnit: 'token',
      unitQuantity: '1000000',
      conditions: [],
      sourceUrl: DEFAULT_OFFICIAL_PRICING_URLS.openai
    };
    const forgedBase = {
      job_id: forgedJob.bullJobId,
      worker_id: forgedWorkerId,
      provider_slug: 'openai',
      source_url: DEFAULT_OFFICIAL_PRICING_URLS.openai,
      collected_at: new Date().toISOString(),
      http_status: 200,
      content_hash: forgedHash,
      parser_version: `${PARSERS.openai.name}@${PARSERS.openai.version}`,
      structured_data: { candidates: [forgedCandidate] },
      validation_status: 'valid',
      attempt: 1,
      snapshot: {
        contentType: 'text/html; charset=utf-8',
        rawContent: forgedSnapshot,
        byteSize: Buffer.byteLength(forgedSnapshot, 'utf8')
      }
    };
    const forgedVariants = [
      { label: 'provider mismatch', code: 'PROVIDER_MISMATCH', body: { ...forgedBase, provider_slug: 'anthropic' } },
      { label: 'source URL outside allowlist', code: 'SOURCE_URL_NOT_ALLOWED', body: { ...forgedBase, source_url: 'https://evil.example.com/pricing' } },
      { label: 'parser version forged', code: 'PARSER_VERSION_NOT_ALLOWED', body: { ...forgedBase, parser_version: 'openai-pricing-v1@9.9.9' } },
      {
        label: 'publication field injected',
        code: 'FORBIDDEN_FIELD',
        body: { ...forgedBase, structured_data: { candidates: [{ ...forgedCandidate, publicationStatus: 'published' }] } }
      }
    ];
    let rejectedCount = 0;
    for (const variant of forgedVariants) {
      const res = await api('POST', '/api/internal/workers/results', {
        workerToken,
        body: variant.body
      });
      if (res.status === 400 && res.json?.error?.code === variant.code) {
        rejectedCount += 1;
      } else {
        console.error(`  forged variant failed: ${variant.label} -> ${res.status} ${res.text}`);
      }
    }
    const pendingAfter = await pendingCandidateCount(source.id);
    const [forgedRow] = await sql`select status from collection_jobs where id = ${forgedJob.id}`;
    assert(
      `forged results: all ${forgedVariants.length} forged variants rejected without persisting`,
      rejectedCount === forgedVariants.length &&
        pendingAfter === exp.candidateCount &&
        forgedRow?.status === 'active' &&
        (await priceVersionCount(supplier.id)) === 0,
      JSON.stringify({ rejectedCount, pendingAfter, expected: exp.candidateCount, jobStatus: forgedRow?.status })
    );

    const failRes = await api('POST', '/api/internal/workers/failures', {
      workerToken,
      body: {
        job_id: forgedJob.bullJobId,
        worker_id: forgedWorkerId,
        error_code: 'FORGED_TEST',
        error_message: 'forged result test finished',
        attempt: 1,
        retryable: false
      }
    });
    assert(
      failRes.status === 200 && failRes.json?.data?.terminal === true && failRes.json?.data?.status === 'failed',
      'forged results: job finalized via failure report for cleanup',
      `${failRes.status} ${failRes.text}`
    );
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
console.log(`\nPhase 3 collection checks: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
