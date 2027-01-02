// Phase 6 integration checks: admin monitoring dashboard.
// Verifies admin vs non-admin access, worker/queue/job/failed-job/provider
// rendering from seeded rows, job detail with attempts/logs, retry/cancel
// controls invoked through the rendered server-action forms, monitoring API
// parity, zh/en i18n rendering, and that no credentials or internal network
// details leak into the HTML. Spawns a production Next.js server on port 3106
// and cleans up every row/queue job/process it creates.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';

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
const redisUrl = envValue('REDIS_URL');
const workerApiKey = envValue('WORKER_API_KEY');
const resendApiKey = envValue('RESEND_API_KEY');
if (!authSecret) throw new Error('AUTH_SECRET missing in .env');
if (!dbUrl) throw new Error('POSTGRES_URL missing in .env');
if (!redisUrl) throw new Error('REDIS_URL missing in .env');
if (!fs.existsSync(path.join(rootDir, '.next', 'BUILD_ID'))) {
  throw new Error('Production build missing (.next/BUILD_ID); run pnpm build first');
}

const sql = postgres(dbUrl, { max: 2 });
const queueConn = new IORedis(redisUrl, {
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
  retryStrategy: () => null
});
const queue = new Queue('ai-collection-jobs', { connection: queueConn });

const runId = Date.now().toString(36);
const serverPort = 3106;
const baseUrl = `http://localhost:${serverPort}`;
const supplierSlug = `phase6-prov-${runId}`;
const supplierName = `Phase 6 Check Provider ${runId}`;
const activeWorkerId = `phase6-check-active-${runId}`;
const offlineWorkerId = `phase6-check-offline-${runId}`;
const tempEmail = `phase6-check-${runId}@example.test`;

let appServer = null;
let adminToken = null;
let adminUserId = null;
let normalToken = null;
let normalUserId = null;
let supplierId = null;
let queuedJobId = null;
let failedJobId = null;
let deadJobId = null;
let completedJobId = null;
let stalledJobId = null;
const jobIds = [];
const workerIds = [activeWorkerId, offlineWorkerId];
const trackedBullJobIds = new Set();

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
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    redirect: options.redirect ?? 'follow',
    signal: AbortSignal.timeout(options.timeoutMs ?? 20000)
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text, location: res.headers.get('location') };
}

async function page(routePath, options = {}) {
  const headers = {};
  const cookies = [];
  if (options.sessionToken) cookies.push(`session=${options.sessionToken}`);
  if (options.adminLocale) cookies.push(`admin_locale=${options.adminLocale}`);
  if (cookies.length > 0) headers.cookie = cookies.join('; ');
  const res = await fetch(`${baseUrl}${routePath}`, {
    method: 'GET',
    headers,
    redirect: options.redirect ?? 'manual',
    signal: AbortSignal.timeout(options.timeoutMs ?? 30000)
  });
  const text = await res.text();
  return { status: res.status, text, location: res.headers.get('location') };
}

function spawnChild(name, args, extraEnv) {
  const child = spawn(process.execPath, args, {
    cwd: rootDir,
    env: { ...process.env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));
  const exitPromise = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  const info = { name, child, logs, exitPromise };
  return info;
}

async function stopChild(info, timeoutMs = 10000) {
  if (!info || !info.child || info.child.exitCode !== null) return { code: 0, signal: null };
  try {
    info.child.kill();
  } catch {
    // ignore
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

function spawnProdServer(port) {
  return spawnChild(
    `server-${port}`,
    [path.resolve(rootDir, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port)],
    {
      ...process.env,
      NODE_ENV: 'production',
      BASE_URL: `http://localhost:${port}`,
      COLLECTION_EXECUTION_MODE: 'inline',
      COLLECTION_FIXTURE_DIR: 'fixtures/collection',
      COLLECTION_SCHEDULER_ENABLED: '0',
      // Disable the local OAuth proxy so server-side checks stay deterministic.
      OAUTH_PROXY: ''
    }
  );
}

async function waitServer() {
  await waitFor(
    async () => {
      try {
        const res = await fetch(`${baseUrl}/`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
        return res.status > 0;
      } catch {
        return false;
      }
    },
    { timeoutMs: 60000, intervalMs: 400, label: 'production server' }
  );
}

function fmtDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

function fmtRate(rate) {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return '-';
  return `${(rate * 100).toFixed(1)}%`;
}

function decodeHtml(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

function parseForms(html) {
  const forms = [];
  const formRe = /<form\b[^>]*>([\s\S]*?)<\/form>/g;
  let fm;
  while ((fm = formRe.exec(html))) {
    const inner = fm[1];
    const inputs = [];
    const inputRe = /<input\b([^>]*)\/?>/g;
    let im;
    while ((im = inputRe.exec(inner))) {
      const attrs = im[1];
      const nameMatch = attrs.match(/name="([^"]*)"/);
      if (!nameMatch) continue;
      const valueMatch = attrs.match(/value="([^"]*)"/);
      inputs.push({ name: decodeHtml(nameMatch[1]), value: valueMatch ? decodeHtml(valueMatch[1]) : '' });
    }
    forms.push({ inner, inputs, text: inner.replace(/<[^>]+>/g, ' ') });
  }
  return forms;
}

function findJobForm(html, jobId, actionLabel) {
  return parseForms(html).find(
    (form) =>
      form.inputs.some((input) => input.name === 'jobId' && input.value === String(jobId)) &&
      form.text.includes(actionLabel)
  );
}

async function submitActionForm(routePath, form, sessionToken) {
  const body = new FormData();
  for (const input of form.inputs) body.append(input.name, input.value);
  const res = await fetch(`${baseUrl}${routePath}`, {
    method: 'POST',
    headers: { cookie: `session=${sessionToken}`, origin: baseUrl },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(30000)
  });
  const text = await res.text();
  return { status: res.status, location: res.headers.get('location'), text };
}

async function insertJob({ label, status, attemptCount, maxAttempts = 3, timeoutMs = 60000, startedAt = null, finishedAt = null, workerId = null, errorCode = null, errorMessage = null, bullJobId = null }) {
  const now = new Date();
  const key = `phase6-check-${runId}-${label}`;
  const [row] = await sql`
    insert into collection_jobs (
      job_type, supplier_id, priority, payload, status, scheduled_at, started_at, finished_at,
      attempt_count, max_attempts, timeout_ms, idempotency_key, bull_job_id, worker_id,
      error_code, error_message, created_at, updated_at
    ) values (
      'manual_collection', ${supplierId}, 5, ${sql.json({ supplierSlug: 'openai' })}, ${status}, ${now}, ${startedAt},
      ${finishedAt}, ${attemptCount}, ${maxAttempts}, ${timeoutMs}, ${key}, ${bullJobId}, ${workerId},
      ${errorCode}, ${errorMessage}, ${now}, ${finishedAt ?? now}
    ) returning id
  `;
  jobIds.push(Number(row.id));
  return Number(row.id);
}

async function insertLog({ jobId, stage, level = 'info', message, metadata = {}, attempt = 1, workerId = null }) {
  await sql`
    insert into collection_job_logs (job_id, attempt, stage, level, message, metadata, worker_id, created_at)
    values (${jobId}, ${attempt}, ${stage}, ${level}, ${message}, ${sql.json(metadata)}, ${workerId}, now())
  `;
}

async function jobRow(id) {
  const [row] = await sql`
    select id, status, attempt_count, max_attempts, bull_job_id, error_code, error_message, finished_at
    from collection_jobs where id = ${id}
  `;
  return row;
}

async function jobLogStages(id) {
  const rows = await sql`select stage, level, message from collection_job_logs where job_id = ${id} order by id`;
  return rows;
}

async function cleanup() {
  if (appServer) {
    await stopChild(appServer);
    appServer = null;
  }
  try {
    if (jobIds.length > 0) {
      const rows = await sql`select bull_job_id from collection_jobs where id = any(${jobIds}) and bull_job_id is not null`;
      for (const row of rows) trackedBullJobIds.add(row.bull_job_id);
    }
    for (const bullId of trackedBullJobIds) {
      try {
        await queue.remove(bullId);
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
    if (jobIds.length > 0) {
      await sql`delete from collection_job_logs where job_id = any(${jobIds})`;
      await sql`delete from collection_jobs where id = any(${jobIds})`;
    }
    await sql`delete from worker_heartbeats where worker_id = any(${workerIds})`;
    await sql`delete from worker_instances where worker_id = any(${workerIds})`;
    if (normalUserId) await sql`delete from users where id = ${normalUserId}`;
    if (supplierId) await sql`delete from ai_suppliers where id = ${supplierId}`;
  } catch (err) {
    console.error('cleanup DB error:', err && err.stack ? err.stack : err);
  }
  try {
    await sql.end();
  } catch {
    // ignore
  }
}

try {
  const [admin] = await sql`select id from users where platform_role = 'admin' and deleted_at is null order by id limit 1`;
  if (!admin) throw new Error('Need an existing admin user');
  adminUserId = admin.id;
  adminToken = tokenFor(adminUserId);

  const [normalUser] = await sql`
    insert into users (name, email, password_hash, role, platform_role)
    values ('Phase 6 Check User', ${tempEmail}, 'phase6-check-hash', 'member', 'user')
    returning id
  `;
  normalUserId = normalUser.id;
  normalToken = tokenFor(normalUserId);

  const [supplier] = await sql`
    insert into ai_suppliers (slug, name, website, pricing_url, verification_status)
    values (${supplierSlug}, ${supplierName}, 'https://example.com', 'https://example.com/phase6/pricing', 'draft')
    returning id
  `;
  supplierId = supplier.id;

  const now = new Date();
  await sql`
    insert into worker_instances (worker_id, hostname, pid, version, capabilities, concurrency, status, registered_at, last_heartbeat_at, stopped_at, metadata)
    values (
      ${activeWorkerId}, 'internal-worker-host', 4242, '1.0.0-phase6',
      ${sql.json({ jobTypes: ['manual_collection', 'provider_price_collection'] })},
      2, 'active', ${now}, ${now}, null, ${sql.json({})}
    )
  `;
  await sql`
    insert into worker_heartbeats (worker_id, status, active_jobs, heartbeat_at, metadata)
    values (${activeWorkerId}, 'active', 1, ${now}, ${sql.json({})})
  `;
  const offlineAt = new Date(Date.now() - 120000);
  const stoppedAt = new Date(Date.now() - 60000);
  await sql`
    insert into worker_instances (worker_id, hostname, pid, version, capabilities, concurrency, status, registered_at, last_heartbeat_at, stopped_at, metadata)
    values (
      ${offlineWorkerId}, 'internal-worker-host-2', 4243, '1.0.0-phase6',
      ${sql.json({ jobTypes: ['monitoring_check'] })},
      1, 'offline', ${offlineAt}, ${offlineAt}, ${stoppedAt}, ${sql.json({})}
    )
  `;
  await sql`
    insert into worker_heartbeats (worker_id, status, active_jobs, heartbeat_at, metadata)
    values (${offlineWorkerId}, 'offline', 0, ${offlineAt}, ${sql.json({})})
  `;

  const base = Date.now();
  queuedJobId = await insertJob({
    label: 'queued',
    status: 'queued',
    attemptCount: 0
  });
  await insertLog({
    jobId: queuedJobId,
    stage: 'enqueued',
    level: 'info',
    message: `phase6 log enqueued ${runId}`,
    metadata: { phase6: runId }
  });

  failedJobId = await insertJob({
    label: 'failed',
    status: 'failed',
    attemptCount: 2,
    startedAt: new Date(base - 10000),
    finishedAt: new Date(base - 7500),
    workerId: activeWorkerId,
    errorCode: 'PARSER_FAILED',
    errorMessage: `phase6 parser failure ${runId}`
  });
  await insertLog({
    jobId: failedJobId,
    stage: 'enqueued',
    level: 'info',
    message: `phase6 log enqueued ${runId}`
  });
  await insertLog({
    jobId: failedJobId,
    stage: 'result_rejected',
    level: 'error',
    message: `phase6 log failure ${runId}`,
    metadata: { code: 'PARSER_FAILED', rawModelId: `phase6-raw-${runId}` },
    attempt: 2,
    workerId: activeWorkerId
  });
  await insertLog({
    jobId: failedJobId,
    stage: 'result_rejected',
    level: 'error',
    message: `phase6 validation rejection ${runId}`,
    metadata: { code: 'VALIDATION_FAILED' },
    attempt: 2,
    workerId: activeWorkerId
  });

  deadJobId = await insertJob({
    label: 'dead',
    status: 'dead_letter',
    attemptCount: 3,
    startedAt: new Date(base - 8000),
    finishedAt: new Date(base - 6500),
    workerId: activeWorkerId,
    errorCode: 'COLLECTION_TIMEOUT',
    errorMessage: `phase6 dead letter timeout ${runId}`
  });
  await insertLog({
    jobId: deadJobId,
    stage: 'timeout',
    level: 'error',
    message: `phase6 log timeout ${runId}`,
    attempt: 3,
    workerId: activeWorkerId
  });

  completedJobId = await insertJob({
    label: 'completed',
    status: 'completed',
    attemptCount: 1,
    startedAt: new Date(base - 6000),
    finishedAt: new Date(base - 5000),
    workerId: activeWorkerId
  });
  await insertLog({
    jobId: completedJobId,
    stage: 'completed',
    level: 'info',
    message: `phase6 log completed ${runId}`
  });

  stalledJobId = await insertJob({
    label: 'stalled',
    status: 'active',
    attemptCount: 1,
    timeoutMs: 1000,
    startedAt: new Date(Date.now() - 120000),
    workerId: activeWorkerId
  });
  await insertLog({
    jobId: stalledJobId,
    stage: 'started',
    level: 'info',
    message: `phase6 log started ${runId}`
  });

  appServer = spawnProdServer(serverPort);
  await waitServer();

  // --- Access control ---
  const unauth = await page('/admin/monitoring');
  assert(
    unauth.status >= 300 && unauth.status < 400 && String(unauth.location ?? '').includes('/sign-in'),
    'monitoring page: unauthenticated visitor is redirected to sign-in',
    `status=${unauth.status} location=${unauth.location}`
  );
  const nonAdmin = await page('/admin/monitoring', { sessionToken: normalToken });
  const nonAdminRedirected =
    (nonAdmin.status >= 300 &&
      nonAdmin.status < 400 &&
      String(nonAdmin.location ?? '').includes('/dashboard')) ||
    (nonAdmin.text.includes('NEXT_REDIRECT') && nonAdmin.text.includes('/dashboard'));
  assert(
    nonAdminRedirected,
    'monitoring page: non-admin visitor is redirected to dashboard',
    `status=${nonAdmin.status} location=${nonAdmin.location} body=${stripComments(nonAdmin.text).slice(0, 220).replace(/\s+/g, ' ')}`
  );
  assert(
    !nonAdmin.text.includes(activeWorkerId) && !nonAdmin.text.includes(`/admin/monitoring/jobs/${failedJobId}`),
    'monitoring page: non-admin response does not expose monitoring data',
    `hasWorker=${nonAdmin.text.includes(activeWorkerId)} hasJobLink=${nonAdmin.text.includes(`/admin/monitoring/jobs/${failedJobId}`)}`
  );
  const overviewUnauth = await api('GET', '/api/v1/admin/monitoring/overview');
  assert(overviewUnauth.status === 401, 'monitoring API: unauthenticated overview returns 401', `status=${overviewUnauth.status}`);
  const overviewNonAdmin = await api('GET', '/api/v1/admin/monitoring/overview', { sessionToken: normalToken });
  assert(overviewNonAdmin.status === 403, 'monitoring API: non-admin overview returns 403', `status=${overviewNonAdmin.status}`);

  // --- API baseline ---
  const overviewRes = await api('GET', '/api/v1/admin/monitoring/overview', { sessionToken: adminToken });
  assert(overviewRes.status === 200 && overviewRes.json?.data, 'monitoring API: admin overview returns 200', `status=${overviewRes.status} body=${overviewRes.text.slice(0, 200)}`);
  const overview = overviewRes.json.data;
  assert(overview.jobs.failed >= 1 && overview.jobs.deadLetter >= 1, 'overview reports seeded failed/dead-letter jobs', JSON.stringify({ failed: overview.jobs.failed, deadLetter: overview.jobs.deadLetter }));
  assert(overview.jobs.stalled >= 1, 'overview reports seeded stalled active job', `stalled=${overview.jobs.stalled}`);
  assert(overview.jobs.queued >= 1 && overview.jobs.active >= 1 && overview.jobs.completed >= 1, 'overview reports queued/active/completed job counts', JSON.stringify({ queued: overview.jobs.queued, active: overview.jobs.active, completed: overview.jobs.completed }));
  assert(overview.jobs.retries >= 3, 'overview reports retry count from attempt counts', `retries=${overview.jobs.retries}`);
  assert(typeof overview.jobs.avgExecutionMs === 'number' && overview.jobs.avgExecutionMs >= 1000, 'overview reports average execution time from seeded timings', `avg=${overview.jobs.avgExecutionMs}`);
  assert(overview.workers.active >= 1 && overview.workers.offline >= 1, 'overview reports active and offline workers', JSON.stringify({ active: overview.workers.active, offline: overview.workers.offline }));
  assert(overview.queue.available === true && overview.queue.counts && 'prioritized' in overview.queue.counts, 'overview queue health exposes prioritized count', JSON.stringify(overview.queue));
  assert(overview.rates && typeof overview.rates.parserFailureRate === 'number' && typeof overview.rates.validationFailureRate === 'number', 'overview rates include parser and validation failure rates', JSON.stringify(overview.rates));

  const workersRes = await api('GET', '/api/v1/admin/monitoring/workers', { sessionToken: adminToken });
  const workerRows = workersRes.json?.data?.workers ?? [];
  const activeWorker = workerRows.find((w) => w.workerId === activeWorkerId);
  const offlineWorker = workerRows.find((w) => w.workerId === offlineWorkerId);
  assert(
    workersRes.status === 200 && activeWorker && activeWorker.effectiveStatus === 'active' && activeWorker.activeJobs === 1,
    'workers API: active worker reports effective status and active jobs',
    JSON.stringify(activeWorker)
  );
  assert(
    offlineWorker && offlineWorker.effectiveStatus === 'offline',
    'workers API: offline worker reports offline effective status',
    JSON.stringify(offlineWorker)
  );

  const providersRes = await api('GET', '/api/v1/admin/monitoring/providers', { sessionToken: adminToken });
  const providerRow = (providersRes.json?.data?.providers ?? []).find((p) => p.supplierSlug === supplierSlug);
  assert(
    providersRes.status === 200 && providerRow && providerRow.totalJobs >= 5,
    'providers API: seeded provider shows collection history totals',
    JSON.stringify(providerRow)
  );
  const failedJobsRes = await api('GET', `/api/v1/admin/monitoring/failed-jobs?limit=100`, { sessionToken: adminToken });
  const failedJobIds = (failedJobsRes.json?.data?.jobs ?? []).map((j) => j.id);
  assert(
    failedJobsRes.status === 200 && failedJobIds.includes(failedJobId) && failedJobIds.includes(deadJobId),
    'failed-jobs API: lists seeded failed and dead-letter jobs',
    `status=${failedJobsRes.status} ids=${failedJobIds.slice(0, 10).join(',')}`
  );

  // --- Monitoring page rendering ---
  const monitoring = await page('/admin/monitoring', { sessionToken: adminToken });
  const html = monitoring.text;
  assert(monitoring.status === 200, 'monitoring page: admin receives 200', `status=${monitoring.status} location=${monitoring.location}`);
  assert(html.includes(activeWorkerId) && html.includes(offlineWorkerId), 'monitoring page renders seeded workers');
  assert(html.includes('internal-worker-host') === false && html.includes('4242') === false, 'monitoring page does not expose worker hostname/pid');
  assert(html.includes('manual_collection, provider_price_collection'), 'monitoring page renders worker capabilities summary');
  assert(html.includes(fmtDuration(activeWorker?.heartbeatAgeMs ?? null)) || html.includes(fmtDuration(offlineWorker?.heartbeatAgeMs ?? null)), 'monitoring page renders worker heartbeat age');
  assert(html.includes(`/admin/monitoring/jobs/${queuedJobId}`) && html.includes(`/admin/monitoring/jobs/${failedJobId}`), 'monitoring page links to job detail pages');
  assert(html.includes(`/admin/monitoring/jobs/${deadJobId}`) && html.includes(`/admin/monitoring/jobs/${completedJobId}`), 'monitoring page lists completed and dead-letter jobs');
  assert(html.includes('Health metrics') && html.includes('Active workers') && html.includes('Offline workers'), 'monitoring page renders health metric headings');
  assert(html.includes('Queue overview') && html.includes('ai-collection-jobs'), 'monitoring page renders queue overview with queue name');
  assert(html.includes('Stalled jobs') && html.includes('Average execution time') && html.includes('Retry count'), 'monitoring page renders stalled/avg/retry metrics');
  assert(html.includes('Provider collection success rate') && html.includes('Parser failure rate') && html.includes('Price validation failure rate') && html.includes('Notification delivery success rate'), 'monitoring page renders all monitoring rates');
  assert(html.includes(fmtRate(overview.rates.parserFailureRate)) && html.includes(fmtRate(overview.rates.validationFailureRate)), 'monitoring page renders parser and validation failure rate values');
  assert(html.includes(fmtRate(overview.rates.providerSuccessRate)) && html.includes(fmtRate(overview.rates.notificationDeliveryRate)), 'monitoring page renders provider and notification success rate values');
  assert(html.includes(fmtDuration(overview.jobs.avgExecutionMs)), 'monitoring page renders average execution duration value');
  assert(html.includes('failed') && html.includes('PARSER_FAILED') && html.includes(`phase6 parser failure ${runId}`), 'monitoring page renders failed job error details');
  assert(html.includes('COLLECTION_TIMEOUT') && html.includes(`phase6 dead letter timeout ${runId}`), 'monitoring page renders dead-letter job error details');
  assert(html.includes(supplierSlug) && html.includes(supplierName), 'monitoring page renders provider collection history rows');
  assert(html.includes('Provider collection history') && html.includes('Failed jobs') && html.includes('Workers'), 'monitoring page renders worker/failed/provider sections');
  assert(html.includes('Price change review queue') && html.includes('/admin/reviews?status=pending'), 'monitoring page links to pending review queue');
  assert(html.includes('/admin/review-logs'), 'monitoring page links to review logs');
  assert(html.includes('Notification deliveries') && html.includes('Total deliveries'), 'monitoring page renders notification delivery summary');
  assert(html.includes('Trigger collection') && html.includes('Run collection'), 'monitoring page keeps trigger collection form');
  assert(html.includes('Scheduled collection') && html.includes('Collection runs') && html.includes('Snapshot history'), 'monitoring page keeps schedule/run/snapshot sections');

  const queuedFilter = await page('/admin/monitoring?status=queued', { sessionToken: adminToken });
  assert(
    queuedFilter.status === 200 && queuedFilter.text.includes(`/admin/monitoring/jobs/${queuedJobId}`),
    'monitoring page: status=queued filter renders queued job',
    `status=${queuedFilter.status}`
  );
  const failedFilter = await page('/admin/monitoring?status=failed', { sessionToken: adminToken });
  assert(
    failedFilter.status === 200 &&
      failedFilter.text.includes(`/admin/monitoring/jobs/${failedJobId}`) &&
      failedFilter.text.includes('PARSER_FAILED') &&
      !failedFilter.text.includes(`/admin/monitoring/jobs/${queuedJobId}`),
    'monitoring page: status=failed filter scopes job list',
    `status=${failedFilter.status}`
  );
  const pageTwo = await page('/admin/monitoring?page=2', { sessionToken: adminToken });
  assert(pageTwo.status === 200, 'monitoring page: pagination query is accepted', `status=${pageTwo.status}`);

  // --- Job detail page ---
  const detail = await page(`/admin/monitoring/jobs/${failedJobId}`, { sessionToken: adminToken });
  const detailHtml = detail.text;
  const detailText = stripComments(detailHtml);
  assert(detail.status === 200, 'job detail page: admin receives 200', `status=${detail.status} location=${detail.location}`);
  assert(
    detailText.includes(`#${failedJobId}`) && detailText.includes('Job detail'),
    'job detail page renders job title',
    `hasId=${detailText.includes(`#${failedJobId}`)} hasTitle=${detailText.includes('Job detail')}`
  );
  assert(detailHtml.includes('manual_collection') && detailHtml.includes(supplierSlug), 'job detail page renders job type and supplier');
  assert(detailHtml.includes('supplierSlug') && detailHtml.includes('openai'), 'job detail page renders job payload');
  assert(detailHtml.includes('PARSER_FAILED') && detailHtml.includes(`phase6 parser failure ${runId}`), 'job detail page renders job error code/message');
  assert(detailHtml.includes('2/3') && detailHtml.includes(activeWorkerId), 'job detail page renders attempts and worker');
  assert(detailHtml.includes('Queue state') && detailHtml.includes('not enqueued'), 'job detail page renders queue state');
  assert(detailHtml.includes(`phase6 log enqueued ${runId}`) && detailHtml.includes(`phase6 log failure ${runId}`) && detailHtml.includes(`phase6 validation rejection ${runId}`), 'job detail page renders job logs with all attempts');
  assert(detailHtml.includes('result_rejected') && detailHtml.includes('error'), 'job detail page renders log stage and level');

  const queuedDetail = await page(`/admin/monitoring/jobs/${queuedJobId}`, { sessionToken: adminToken });
  assert(
    queuedDetail.status === 200 &&
      parseForms(queuedDetail.text).some((f) => f.inputs.some((i) => i.name === 'jobId' && i.value === String(queuedJobId)) && f.text.includes('Cancel')) &&
      !parseForms(queuedDetail.text).some((f) => f.inputs.some((i) => i.name === 'jobId' && i.value === String(queuedJobId)) && f.text.includes('Retry')),
    'job detail page: queued job offers cancel but not retry',
    `status=${queuedDetail.status}`
  );

  const missingDetail = await page('/admin/monitoring/jobs/999999999', { sessionToken: adminToken });
  const missingDetailRejected =
    missingDetail.status === 404 ||
    missingDetail.text.includes('NEXT_HTTP_ERROR_FALLBACK;404') ||
    missingDetail.text.includes('NEXT_NOT_FOUND');
  assert(
    missingDetailRejected &&
      !missingDetail.text.includes(activeWorkerId) &&
      !missingDetail.text.includes(`/admin/monitoring/jobs/${failedJobId}`),
    'job detail page: unknown job returns not-found response',
    `status=${missingDetail.status} hasFallback404=${missingDetail.text.includes('NEXT_HTTP_ERROR_FALLBACK;404')}`
  );

  // --- No secret / internal network leakage in HTML ---
  const secretProbes = [
    ['AUTH_SECRET', authSecret],
    ['POSTGRES_URL', dbUrl],
    ['REDIS_URL', redisUrl],
    ['WORKER_API_KEY', workerApiKey],
    ['RESEND_API_KEY', resendApiKey],
    ['literal', 'redis://'],
    ['literal', 'postgres://'],
    ['literal', 'postgresql://'],
    ['literal', 'WORKER_API_KEY'],
    ['literal', 'AUTH_SECRET'],
    ['literal', 'RESEND_API_KEY'],
    ['literal', 'internal-worker-host']
  ].filter(([, value]) => typeof value === 'string' && value.length >= 4);
  for (const [label, htmlPage] of [
    ['monitoring page', html],
    ['filtered monitoring page', failedFilter.text],
    ['job detail page', detailHtml],
    ['zh monitoring page', '']
  ]) {
    if (!htmlPage) continue;
    const leaks = secretProbes.filter(([, probe]) => htmlPage.includes(probe));
    assert(
      leaks.length === 0,
      `HTML secret inspection: ${label} exposes no credentials or internal endpoints`,
      leaks.map(([name]) => name).join(',')
    );
  }

  // --- i18n rendering ---
  const zh = JSON.parse(fs.readFileSync('lib/locales/zh.json', 'utf8'));
  const en = JSON.parse(fs.readFileSync('lib/locales/en.json', 'utf8'));
  const zhMonitoring = await page('/admin/monitoring', { sessionToken: adminToken, adminLocale: 'zh' });
  assert(zhMonitoring.status === 200, 'monitoring page: zh locale renders 200', `status=${zhMonitoring.status}`);
  const zhProbes = [
    zh.adminMonitoring.metrics,
    zh.adminMonitoring.workers,
    zh.adminMonitoring.failedJobs,
    zh.adminMonitoring.reviewQueueLink,
    zh.adminMonitoring.retry,
    zh.adminMonitoring.providers
  ];
  const zhMissing = zhProbes.filter((value) => !zhMonitoring.text.includes(value));
  assert(
    zhMissing.length === 0 && !zhMonitoring.text.includes(en.adminMonitoring.metrics),
    'monitoring page: zh locale uses zh dictionary labels',
    zhMissing.join(' | ')
  );
  const zhLeaks = secretProbes.filter(([, probe]) => zhMonitoring.text.includes(probe));
  assert(zhLeaks.length === 0, 'HTML secret inspection: zh monitoring page exposes no credentials', zhLeaks.map(([n]) => n).join(','));
  const zhDetail = await page(`/admin/monitoring/jobs/${failedJobId}`, { sessionToken: adminToken, adminLocale: 'zh' });
  assert(
    zhDetail.status === 200 && zhDetail.text.includes(zh.adminMonitoring.jobDetail) && zhDetail.text.includes(zh.adminMonitoring.logs),
    'job detail page: zh locale uses zh dictionary labels',
    `status=${zhDetail.status}`
  );
  const zhDetailLeaks = secretProbes.filter(([, probe]) => zhDetail.text.includes(probe));
  assert(zhDetailLeaks.length === 0, 'HTML secret inspection: zh job detail page exposes no credentials', zhDetailLeaks.map(([n]) => n).join(','));
  assert(
    Object.keys(en.adminMonitoring).length > 0 &&
      Object.keys(zh.adminMonitoring).length === Object.keys(en.adminMonitoring).length,
    'i18n: adminMonitoring keys exist in both en.json and zh.json'
  );

  // --- Existing admin pages remain reachable ---
  for (const routePath of ['/admin', '/admin/reviews', '/admin/plans']) {
    const res = await page(routePath, { sessionToken: adminToken });
    assert(res.status === 200, `existing admin page still renders: ${routePath}`, `status=${res.status} location=${res.location}`);
  }
  assert(html.includes('/admin/monitoring'), 'admin navigation keeps monitoring entry');

  // --- UI retry via the rendered server-action form (failed job on list page) ---
  const listHtml = await page('/admin/monitoring', { sessionToken: adminToken });
  const retryForm = findJobForm(listHtml.text, failedJobId, 'Retry');
  assert(Boolean(retryForm), 'monitoring page: failed job renders a retry action form');
  if (retryForm) {
    const result = await submitActionForm('/admin/monitoring', retryForm, adminToken);
    const after = await waitFor(
      async () => {
        const row = await jobRow(failedJobId);
        return row && row.status === 'queued' && row.bull_job_id ? row : null;
      },
      { timeoutMs: 8000, intervalMs: 200, label: 'failed job retried from UI' }
    ).catch(() => null);
    assert(
      Boolean(after) && after.attempt_count === 0 && after.error_code === null && after.error_message === null,
      'UI retry: failed job resets to queued and enqueues bull job',
      `http=${result.status} location=${result.location} row=${JSON.stringify(await jobRow(failedJobId))}`
    );
    const stages = await jobLogStages(failedJobId);
    assert(
      stages.some((l) => l.stage === 'retry') && stages.some((l) => l.stage === 'enqueued'),
      'UI retry: retry and enqueued logs written',
      stages.map((l) => l.stage).join(',')
    );
    if (after?.bull_job_id) {
      trackedBullJobIds.add(after.bull_job_id);
      const queueJob = await queue.getJob(after.bull_job_id);
      assert(Boolean(queueJob), 'UI retry: bull job present in Redis queue', `bullJobId=${after.bull_job_id}`);
      let state = null;
      try {
        state = queueJob ? await queueJob.getState() : null;
      } catch {
        state = null;
      }
      assert(
        ['prioritized', 'waiting', 'delayed', 'active', 'waiting-children'].includes(state),
        'UI retry: bull job in a queued state',
        `state=${state}`
      );
    }
  }

  // --- UI cancel via the rendered server-action form (queued job on list page) ---
  const listHtml2 = await page('/admin/monitoring', { sessionToken: adminToken });
  const cancelForm = findJobForm(listHtml2.text, queuedJobId, 'Cancel');
  assert(Boolean(cancelForm), 'monitoring page: queued job renders a cancel action form');
  if (cancelForm) {
    const result = await submitActionForm('/admin/monitoring', cancelForm, adminToken);
    const after = await waitFor(
      async () => {
        const row = await jobRow(queuedJobId);
        return row && row.status === 'cancelled' ? row : null;
      },
      { timeoutMs: 8000, intervalMs: 200, label: 'queued job cancelled from UI' }
    ).catch(() => null);
    assert(
      Boolean(after) && after.finished_at !== null,
      'UI cancel: queued job becomes cancelled with finished timestamp',
      `http=${result.status} row=${JSON.stringify(await jobRow(queuedJobId))}`
    );
    const stages = await jobLogStages(queuedJobId);
    assert(
      stages.some((l) => l.stage === 'cancelled' && String(l.message ?? '').includes(`Job ${queuedJobId} cancelled by administrator`)),
      'UI cancel: cancelled log written',
      stages.map((l) => l.stage).join(',')
    );
  }

  // --- UI retry via the detail page form (cancelled job) ---
  const cancelledDetailHtml = await page(`/admin/monitoring/jobs/${queuedJobId}`, { sessionToken: adminToken });
  const detailRetryForm = findJobForm(cancelledDetailHtml.text, queuedJobId, 'Retry');
  assert(Boolean(detailRetryForm), 'job detail page: cancelled job renders a retry action form');
  if (detailRetryForm) {
    const result = await submitActionForm(`/admin/monitoring/jobs/${queuedJobId}`, detailRetryForm, adminToken);
    const after = await waitFor(
      async () => {
        const row = await jobRow(queuedJobId);
        return row && row.status === 'queued' && row.bull_job_id ? row : null;
      },
      { timeoutMs: 8000, intervalMs: 200, label: 'cancelled job retried from detail page' }
    ).catch(() => null);
    assert(
      Boolean(after) && after.attempt_count === 0 && after.error_code === null,
      'UI retry (detail): cancelled job resets to queued and enqueues bull job',
      `http=${result.status} row=${JSON.stringify(await jobRow(queuedJobId))}`
    );
    const stages = await jobLogStages(queuedJobId);
    assert(
      stages.filter((l) => l.stage === 'retry').length >= 1 &&
        stages.filter((l) => l.stage === 'enqueued').length >= 2,
      'UI retry (detail): retry generated a new idempotency key and enqueued log',
      stages.map((l) => l.stage).join(',')
    );
    if (after?.bull_job_id) {
      trackedBullJobIds.add(after.bull_job_id);
      const queueJob = await queue.getJob(after.bull_job_id);
      assert(Boolean(queueJob), 'UI retry (detail): bull job present in Redis queue', `bullJobId=${after.bull_job_id}`);
    }
  }

  // --- Non-admin cannot invoke the job server action ---
  const listHtml3 = await page('/admin/monitoring', { sessionToken: adminToken });
  const deadRetryForm = findJobForm(listHtml3.text, deadJobId, 'Retry');
  assert(Boolean(deadRetryForm), 'monitoring page: dead-letter job renders a retry form for authorization test');
  if (deadRetryForm) {
    const logsBefore = await jobLogStages(deadJobId);
    const result = await submitActionForm('/admin/monitoring', deadRetryForm, normalToken);
    const rowAfter = await jobRow(deadJobId);
    const logsAfter = await jobLogStages(deadJobId);
    assert(
      rowAfter.status === 'dead_letter' && logsAfter.length === logsBefore.length,
      'UI job action: non-admin submission is rejected without touching the job',
      `http=${result.status} status=${rowAfter.status} logs=${logsBefore.length}->${logsAfter.length} body=${result.text.slice(0, 160)}`
    );
  }

  // --- Monitoring page reflects state after UI actions and queue changes ---
  const queueCountsRes = await api('GET', '/api/v1/admin/monitoring/overview', { sessionToken: adminToken });
  const counts = queueCountsRes.json?.data?.queue?.counts ?? {};
  const queuedInRedis = (counts.prioritized ?? 0) + (counts.waiting ?? 0) + (counts.delayed ?? 0) + (counts.active ?? 0);
  assert(
    queueCountsRes.status === 200 && queuedInRedis >= 2,
    'queue health reflects retried jobs awaiting a worker',
    JSON.stringify(counts)
  );
  const postActions = await page('/admin/monitoring', { sessionToken: adminToken });
  const postText = stripComments(postActions.text);
  assert(
    postActions.status === 200 &&
      postText.includes(`#${deadJobId}`) &&
      postText.includes('COLLECTION_TIMEOUT') &&
      !postText.includes(`PARSER_FAILED: phase6 parser failure ${runId}`),
    'monitoring page: failed list updates after retry action',
    `status=${postActions.status} hasDeadId=${postText.includes(`#${deadJobId}`)} hasTimeout=${postText.includes('COLLECTION_TIMEOUT')} hasOldError=${postText.includes(`PARSER_FAILED: phase6 parser failure ${runId}`)}`
  );
  const postProviders = await api('GET', '/api/v1/admin/monitoring/providers', { sessionToken: adminToken });
  const postProviderRow = (postProviders.json?.data?.providers ?? []).find((p) => p.supplierSlug === supplierSlug);
  assert(
    postProviderRow &&
      postProviderRow.totalJobs === 5 &&
      postProviderRow.queued === 2 &&
      postProviderRow.active === 1 &&
      postProviderRow.completed === 1 &&
      postProviderRow.deadLetter === 1 &&
      postProviderRow.failed === 0 &&
      postProviderRow.cancelled === 0,
    'providers API: reflects retried/cancelled/queued outcomes after UI actions',
    JSON.stringify(postProviderRow)
  );

  await sleep(200);
  const stopped = await stopChild(appServer);
  appServer = null;
  assert(stopped.code !== 'TIMEOUT', 'production server stopped cleanly', JSON.stringify(stopped));
} catch (err) {
  console.error(`FATAL ${err && err.stack ? err.stack : err}`);
  failed += 1;
} finally {
  if (appServer) {
    const logsTail = appServer.logs.join('').slice(-4000);
    if (failed > 0) console.error(`SERVER LOG TAIL:\n${logsTail}`);
  }
  await cleanup();
  try {
    const leftovers = jobIds.length
      ? await sql`select count(*)::int as n from collection_jobs where id = any(${jobIds})`
      : [];
    if (failed === 0 && leftovers.length) {
      console.log(`INFO cleanup leftover collection_jobs=${leftovers[0].n}`);
    }
  } catch {
    // ignore (sql may be closed)
  }
}

console.log(`\nPhase 6 checks: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
