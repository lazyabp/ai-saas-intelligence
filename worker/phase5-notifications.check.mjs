// Phase 5 integration checks: watchlists API, notification preferences,
// durable alert events/deliveries, entitlement gating, team sharing, dedup,
// email failure/retry, monitor deactivate/delete and review approval alerts.
// Spawns a mock Resend endpoint + a production Next.js server in queued
// notification mode, creates isolated fixture rows, and cleans everything up.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(rootDir);

const envText = fs.readFileSync('.env', 'utf8');
function envValue(key) {
  const match = envText.match(new RegExp(`^${key}=(.*)$`, 'm'));
  return match ? match[1].trim() : '';
}
const authSecret = envValue('AUTH_SECRET');
const dbUrl = envValue('POSTGRES_URL');
if (!authSecret) throw new Error('AUTH_SECRET missing in .env');
if (!dbUrl) throw new Error('POSTGRES_URL missing in .env');
if (!fs.existsSync(path.join(rootDir, '.next', 'BUILD_ID'))) {
  throw new Error('Production build missing (.next/BUILD_ID); run pnpm build first');
}

const sql = postgres(dbUrl, { max: 2 });
const runId = Date.now().toString(36);
const serverPort = 3105;
const baseUrl = `http://localhost:${serverPort}`;
const startIso = new Date().toISOString();

const supplierSlug = `p5-prov-${runId}`;
const modelSlug = `p5-model-${runId}`;
const rawModelId = `p5-raw-model-${runId}`;
const sourceUrl = `https://example.com/phase5/${runId}/pricing`;

let adminToken = null;
let mockResend = null;
let appServer = null;
let supplierId = null;
let sourceId = null;
let modelId = null;
let runFixtureId = null;
let snapshotId = null;

const teamIds = [];
const userIds = [];
const emails = [];
const emailByUserId = new Map();
const children = [];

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
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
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
  children.push(info);
  return info;
}

async function stopChild(info, timeoutMs = 10000) {
  if (!info || !info.child || info.child.exitCode !== null) return;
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

function startMockResend() {
  const state = { requests: [], fail: false, counter: 0 };
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/emails') {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        if (state.fail) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: 'mock provider failure', name: 'mock_error' }));
          return;
        }
        let body = {};
        try {
          body = JSON.parse(raw);
        } catch {
          body = {};
        }
        state.counter += 1;
        const id = `mock_email_${String(state.counter).padStart(4, '0')}`;
        state.requests.push({
          id,
          to: Array.isArray(body.to) ? body.to[0] : body.to,
          subject: body.subject,
          html: body.html ?? ''
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id }));
      });
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, state });
    });
  });
}

function spawnProdServer(port, extraEnv = {}) {
  return spawnChild(
    `server-${port}`,
    [path.resolve(rootDir, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port)],
    {
      ...process.env,
      NODE_ENV: 'production',
      BASE_URL: `http://localhost:${port}`,
      COLLECTION_EXECUTION_MODE: 'inline',
      COLLECTION_SCHEDULER_ENABLED: '0',
      // Disable the local OAuth proxy for the mock Resend endpoint.
      OAUTH_PROXY: '',
      ...extraEnv
    }
  );
}

async function waitServer() {
  await waitFor(
    async () => {
      try {
        const res = await api('GET', '/api/v1/admin/notifications/deliveries', {
          sessionToken: adminToken,
          timeoutMs: 4000
        });
        return res.status === 200;
      } catch {
        return false;
      }
    },
    { timeoutMs: 60000, intervalMs: 400, label: 'phase5 production server ready' }
  );
}

const countAll = async (table) => {
  const rows = await sql.unsafe(`select count(*)::int as n from ${table}`);
  return rows[0]?.n ?? 0;
};

const eventsForVersion = (versionId) =>
  sql`
    select id, team_id, user_id, monitor_id, price_version_id, model_slug, rate_type, summary
    from price_alert_events
    where price_version_id = ${Number(versionId)}
    order by id asc`;

const deliveriesForVersion = (versionId) =>
  sql`
    select d.id, d.event_id, d.channel, d.user_id, d.status, d.attempts,
           d.provider_id, d.last_error, d.sent_at,
           e.monitor_id, e.price_version_id, e.team_id, e.summary
    from notification_deliveries d
    join price_alert_events e on e.id = d.event_id
    where e.price_version_id = ${Number(versionId)}
    order by d.id asc`;

const pendingEmailCount = async () => {
  const rows = await sql`
    select count(*)::int as n from notification_deliveries
    where channel = 'email' and status = 'queued'`;
  return rows[0]?.n ?? 0;
};

async function main() {
  const users = await sql`select id, platform_role from users where deleted_at is null order by id`;
  const adminId = users.find((u) => u.platform_role === 'admin')?.id;
  if (!adminId) throw new Error('Need an existing admin user');
  adminToken = tokenFor(adminId);

  const plans = await sql`select id, name from plans order by id`;
  const planOf = (tier) => plans.find((p) => (p.name ?? '').trim().toLowerCase().startsWith(tier));
  const freePlan = planOf('free');
  const plusPlan = planOf('plus');
  const proPlan = planOf('pro');
  assert(
    'setup: Free/Plus/Pro plans present',
    freePlan && plusPlan && proPlan,
    JSON.stringify(plans)
  );

  mockResend = await startMockResend();
  appServer = spawnProdServer(serverPort, {
    NOTIFICATION_DELIVERY_MODE: 'queued',
    RESEND_API_KEY: 're_test_phase5',
    RESEND_FROM_EMAIL: 'noreply@phase5.local',
    RESEND_API_BASE_URL: `http://127.0.0.1:${mockResend.port}`
  });
  await waitServer();
  assert('setup: production server ready on mock Resend in queued mode', true);

  // -----------------------------------------------------------------
  // 1. Fixture supplier / model / source + temporary teams & users
  // -----------------------------------------------------------------
  const supRes = await api('POST', '/api/intelligence/admin/providers', {
    sessionToken: adminToken,
    body: {
      slug: supplierSlug,
      name: `Phase5 Provider ${runId}`,
      website: 'https://example.com/',
      pricingUrl: sourceUrl,
      providerCategory: 'api',
      supportedModalities: ['text'],
      verificationStatus: 'verified'
    }
  });
  supplierId = supRes.json?.data?.id ?? null;
  assert(
    'setup: supplier created',
    supRes.status === 201 && supplierId,
    JSON.stringify(supRes)
  );
  if (!supplierId) throw new Error('Supplier setup failed');

  const srcRes = await api('POST', '/api/intelligence/admin/sources', {
    sessionToken: adminToken,
    body: {
      supplierId,
      url: sourceUrl,
      title: `Phase5 pricing ${runId}`,
      sourceType: 'pricing_page',
      isActive: true,
      fetchIntervalSeconds: 3600
    }
  });
  sourceId = srcRes.json?.data?.id ?? null;
  assert('setup: source created', srcRes.status === 201 && sourceId, JSON.stringify(srcRes));
  if (!sourceId) throw new Error('Source setup failed');

  const modelRes = await api('POST', '/api/intelligence/admin/models', {
    sessionToken: adminToken,
    body: {
      supplierId,
      modelId: rawModelId,
      slug: modelSlug,
      modelName: `Phase5 Model ${runId}`,
      modality: 'text',
      inputModalities: ['text'],
      outputModalities: ['text'],
      sourceUrl,
      verificationStatus: 'verified'
    }
  });
  modelId = modelRes.json?.data?.id ?? null;
  assert('setup: model created', modelRes.status === 201 && modelId, JSON.stringify(modelRes));
  if (!modelId) throw new Error('Model setup failed');

  const mkTeam = async (label, plan) => {
    const [row] = await sql`
      insert into teams (name, plan_id, plan_name, subscription_status)
      values (${`Phase5 ${label} ${runId}`}, ${plan.id}, ${plan.name}, 'active')
      returning id`;
    teamIds.push(row.id);
    return row.id;
  };
  const mkUser = async (label, teamId, role, deleted = false) => {
    const email = `phase5-${label}-${runId}@example.test`;
    const [row] = deleted
      ? await sql`
          insert into users (name, email, password_hash, role, platform_role, locale, deleted_at)
          values (${`Phase5 ${label}`}, ${email}, null, 'member', 'user', 'en', now())
          returning id`
      : await sql`
          insert into users (name, email, password_hash, role, platform_role, locale)
          values (${`Phase5 ${label}`}, ${email}, null, 'member', 'user', 'en')
          returning id`;
    userIds.push(row.id);
    emails.push(email);
    emailByUserId.set(row.id, email);
    await sql`insert into team_members (user_id, team_id, role) values (${row.id}, ${teamId}, ${role})`;
    return row.id;
  };

  const plusTeamId = await mkTeam('Plus', plusPlan);
  const plusOwner1 = await mkUser('plus-owner1', plusTeamId, 'owner');
  const plusOwner2 = await mkUser('plus-owner2', plusTeamId, 'owner');
  const proTeamId = await mkTeam('Pro', proPlan);
  const proOwner1 = await mkUser('pro-owner1', proTeamId, 'owner');
  const proOwner2 = await mkUser('pro-owner2', proTeamId, 'owner');
  const proDeletedOwner = await mkUser('pro-deleted', proTeamId, 'owner', true);
  const freeTeamId = await mkTeam('Free', freePlan);
  const freeOwner = await mkUser('free-owner', freeTeamId, 'owner');

  const plusToken = tokenFor(plusOwner1);
  const plusOwner2Token = tokenFor(plusOwner2);
  const proToken = tokenFor(proOwner1);
  const freeToken = tokenFor(freeOwner);

  const entPlus = await api('GET', '/api/billing/entitlements', { sessionToken: plusToken });
  const entFree = await api('GET', '/api/billing/entitlements', { sessionToken: freeToken });
  assert(
    'entitlements: Plus has priceAlerts, Free does not',
    entPlus.status === 200 &&
      entPlus.json?.data?.entitlements?.priceAlerts === true &&
      entFree.status === 200 &&
      entFree.json?.data?.entitlements?.priceAlerts === false,
    JSON.stringify({ plus: entPlus.json?.data, free: entFree.json?.data })
  );

  // -----------------------------------------------------------------
  // 2. Watchlists API (subscription-only, auth/roles, limits)
  // -----------------------------------------------------------------
  const unauthWatchlist = await api('POST', '/api/v1/watchlists');
  assert(
    'watchlists: unauthenticated POST → 401 UNAUTHENTICATED',
    unauthWatchlist.status === 401 && unauthWatchlist.json?.error?.code === 'UNAUTHENTICATED',
    JSON.stringify(unauthWatchlist)
  );

  const plusWatchlist = await api('POST', '/api/v1/watchlists', { sessionToken: plusToken });
  assert(
    'watchlists: Plus owner POST → 201 default team watchlist',
    plusWatchlist.status === 201 &&
      plusWatchlist.json?.data?.id === plusTeamId &&
      Array.isArray(plusWatchlist.json?.data?.items) &&
      plusWatchlist.json.data.items.length === 0 &&
      plusWatchlist.json?.data?.plan?.priceMonitorsLimit === 10 &&
      plusWatchlist.json?.data?.plan?.priceAlerts === true,
    JSON.stringify(plusWatchlist)
  );

  const plusGet = await api('GET', `/api/v1/watchlists/${plusTeamId}`, { sessionToken: plusToken });
  assert(
    'watchlists: GET team watchlist → 200',
    plusGet.status === 200 && plusGet.json?.data?.id === plusTeamId,
    JSON.stringify(plusGet)
  );
  const crossTeamGet = await api('GET', `/api/v1/watchlists/${plusTeamId}`, {
    sessionToken: proToken
  });
  assert(
    'watchlists: cross-team GET → 404 WATCHLIST_NOT_FOUND',
    crossTeamGet.status === 404 && crossTeamGet.json?.error?.code === 'WATCHLIST_NOT_FOUND',
    JSON.stringify(crossTeamGet)
  );

  const freeWatchlist = await api('POST', '/api/v1/watchlists', { sessionToken: freeToken });
  assert(
    'watchlists: Free team watchlist exposes limit 0 / no alerts',
    freeWatchlist.status === 201 &&
      freeWatchlist.json?.data?.plan?.priceMonitorsLimit === 0 &&
      freeWatchlist.json?.data?.plan?.priceAlerts === false,
    JSON.stringify(freeWatchlist)
  );
  const freeCreateItem = await api('POST', `/api/v1/watchlists/${freeTeamId}/items`, {
    sessionToken: freeToken,
    body: { modelSlug }
  });
  assert(
    'watchlists: Free POST item → 403 PLAN_LIMIT_REACHED',
    freeCreateItem.status === 403 && freeCreateItem.json?.error?.code === 'PLAN_LIMIT_REACHED',
    JSON.stringify(freeCreateItem)
  );

  const invalidItem = await api('POST', `/api/v1/watchlists/${plusTeamId}/items`, {
    sessionToken: plusToken,
    body: {}
  });
  assert(
    'watchlists: invalid item body → 400 VALIDATION_ERROR',
    invalidItem.status === 400 && invalidItem.json?.error?.code === 'VALIDATION_ERROR',
    JSON.stringify(invalidItem)
  );
  const unknownModel = await api('POST', `/api/v1/watchlists/${plusTeamId}/items`, {
    sessionToken: plusToken,
    body: { modelSlug: `no-such-model-${runId}` }
  });
  assert(
    'watchlists: unknown model → 404 MODEL_NOT_FOUND',
    unknownModel.status === 404 && unknownModel.json?.error?.code === 'MODEL_NOT_FOUND',
    JSON.stringify(unknownModel)
  );

  const plusMonitor1Res = await api('POST', `/api/v1/watchlists/${plusTeamId}/items`, {
    sessionToken: plusToken,
    body: { modelSlug }
  });
  const plusMonitorId = plusMonitor1Res.json?.data?.id ?? null;
  assert(
    'watchlists: Plus owner creates item → 201 active with email enabled',
    plusMonitor1Res.status === 201 &&
      plusMonitorId &&
      plusMonitor1Res.json?.data?.modelSlug === modelSlug &&
      plusMonitor1Res.json?.data?.active === true &&
      plusMonitor1Res.json?.data?.emailEnabled === true,
    JSON.stringify(plusMonitor1Res)
  );

  const dupItem = await api('POST', `/api/v1/watchlists/${plusTeamId}/items`, {
    sessionToken: plusToken,
    body: { modelSlug }
  });
  assert(
    'watchlists: duplicate item → 409 MONITOR_EXISTS',
    dupItem.status === 409 && dupItem.json?.error?.code === 'MONITOR_EXISTS',
    JSON.stringify(dupItem)
  );

  const plusMonitor2Res = await api('POST', `/api/v1/watchlists/${plusTeamId}/items`, {
    sessionToken: plusToken,
    body: { modelSlug, rateType: 'input_tokens', emailEnabled: false }
  });
  const plusMonitor2Id = plusMonitor2Res.json?.data?.id ?? null;
  assert(
    'watchlists: second item with rateType + email preference off → 201',
    plusMonitor2Res.status === 201 &&
      plusMonitor2Id &&
      plusMonitor2Res.json?.data?.rateType === 'input_tokens' &&
      plusMonitor2Res.json?.data?.emailEnabled === false,
    JSON.stringify(plusMonitor2Res)
  );

  const proWatchlist = await api('POST', '/api/v1/watchlists', { sessionToken: proToken });
  const proMonitorRes = await api('POST', `/api/v1/watchlists/${proTeamId}/items`, {
    sessionToken: proToken,
    body: { modelSlug }
  });
  const proMonitorId = proMonitorRes.json?.data?.id ?? null;
  assert(
    'watchlists: Pro item created for sharing test',
    proWatchlist.status === 201 && proMonitorRes.status === 201 && proMonitorId,
    JSON.stringify({ proWatchlist: proWatchlist.status, proMonitorRes })
  );

  // Free team has a monitor row inserted directly (e.g. downgraded after
  // creation) to prove notification entitlement gating at dispatch time.
  const [freeMonitorRow] = await sql`
    insert into price_monitors (team_id, user_id, model_slug, active, email_enabled)
    values (${freeTeamId}, ${freeOwner}, ${modelSlug}, true, true)
    returning id`;
  const freeMonitorId = freeMonitorRow.id;

  const badPatch = await api(
    'PATCH',
    `/api/v1/watchlists/${plusTeamId}/items/${plusMonitorId}`,
    { sessionToken: plusToken, body: {} }
  );
  assert(
    'watchlists: empty PATCH → 400 VALIDATION_ERROR',
    badPatch.status === 400 && badPatch.json?.error?.code === 'VALIDATION_ERROR',
    JSON.stringify(badPatch)
  );
  const missingPatch = await api(
    'PATCH',
    `/api/v1/watchlists/${plusTeamId}/items/999999999`,
    { sessionToken: plusToken, body: { active: false } }
  );
  assert(
    'watchlists: PATCH missing item → 404 ITEM_NOT_FOUND',
    missingPatch.status === 404 && missingPatch.json?.error?.code === 'ITEM_NOT_FOUND',
    JSON.stringify(missingPatch)
  );
  const freeEnableEmail = await api(
    'PATCH',
    `/api/v1/watchlists/${freeTeamId}/items/${freeMonitorId}`,
    { sessionToken: freeToken, body: { emailEnabled: true } }
  );
  assert(
    'watchlists: PATCH enabling email without priceAlerts → 403 PLAN_LIMIT_REACHED',
    freeEnableEmail.status === 403 && freeEnableEmail.json?.error?.code === 'PLAN_LIMIT_REACHED',
    JSON.stringify(freeEnableEmail)
  );

  // Plus monitor limit (10): fill to limit with unrelated slugs, then reject.
  for (let i = 1; i <= 8; i += 1) {
    await sql`
      insert into price_monitors (team_id, user_id, model_slug, active, email_enabled)
      values (${plusTeamId}, ${plusOwner1}, ${`phase5-limit-${runId}-${i}`}, true, false)`;
  }
  const limitReached = await api('POST', `/api/v1/watchlists/${plusTeamId}/items`, {
    sessionToken: plusToken,
    body: { modelSlug, rateType: 'output_tokens' }
  });
  assert(
    'watchlists: Plus limit (10) enforced → 403 PLAN_LIMIT_REACHED',
    limitReached.status === 403 && limitReached.json?.error?.code === 'PLAN_LIMIT_REACHED',
    JSON.stringify(limitReached)
  );
  await sql`
    delete from price_monitors
    where team_id = ${plusTeamId} and model_slug like ${`phase5-limit-${runId}-%`}`;

  const jobsAfterWatchlist = await sql`
    select count(*)::int as n from collection_jobs where supplier_id = ${supplierId}`;
  const schedulesAfterWatchlist = await sql`
    select count(*)::int as n from collection_jobs
    where source_id = ${sourceId} and job_type = 'scheduled_collection'`;
  assert(
    'watchlists: subscription operations create no collection jobs (shared monitoring only)',
    jobsAfterWatchlist[0]?.n === 0 && schedulesAfterWatchlist[0]?.n === 0,
    JSON.stringify({ jobsAfterWatchlist, schedulesAfterWatchlist })
  );

  // -----------------------------------------------------------------
  // 3. Initial published verified price v1 → alerts + dedup
  // -----------------------------------------------------------------
  const v1Res = await api('POST', '/api/intelligence/admin/prices', {
    sessionToken: adminToken,
    body: {
      modelId,
      sourceId,
      rateType: 'input_tokens',
      amount: '1.0000',
      currency: 'USD',
      billingUnit: 'token',
      unitQuantity: '1',
      conditions: [],
      effectiveFrom: new Date(Date.now() - 120000).toISOString(),
      verifiedAt: new Date().toISOString(),
      publicationStatus: 'published',
      verificationStatus: 'verified'
    }
  });
  const v1Id = v1Res.json?.data?.priceVersionId ?? null;
  assert(
    'price v1: published+verified price created',
    v1Res.status === 201 && typeof v1Id === 'number',
    JSON.stringify(v1Res)
  );
  if (!v1Id) throw new Error('Failed to create price v1');

  const v1Events = await eventsForVersion(v1Id);
  const v1Deliveries = await deliveriesForVersion(v1Id);
  const v1MonitorIds = v1Events.map((e) => Number(e.monitor_id)).sort((a, b) => a - b);
  const expectedV1Monitors = [plusMonitorId, plusMonitor2Id, proMonitorId]
    .map(Number)
    .sort((a, b) => a - b);
  assert(
    'alert v1: one event per eligible active monitor (Free team excluded)',
    v1Events.length === 3 &&
      JSON.stringify(v1MonitorIds) === JSON.stringify(expectedV1Monitors) &&
      v1Events.every((e) => e.model_slug === modelSlug) &&
      v1Events.every((e) => String(e.summary).includes(modelSlug) && String(e.summary).includes('1 USD')) &&
      !v1Events.some((e) => Number(e.monitor_id) === Number(freeMonitorId)),
    JSON.stringify(v1Events)
  );

  const v1EmailRows = v1Deliveries.filter((d) => d.channel === 'email');
  const v1EmailUserIds = v1EmailRows.map((d) => Number(d.user_id)).sort((a, b) => a - b);
  const expectedV1EmailUsers = [plusOwner1, proOwner1, proOwner2]
    .map(Number)
    .sort((a, b) => a - b);
  const v1InAppRows = v1Deliveries.filter((d) => d.channel === 'in_app');
  assert(
    'alert v1: one delivery per recipient/channel; Plus sharing off, Pro sharing on, deleted owner excluded',
    v1Deliveries.length === 6 &&
      v1InAppRows.length === 3 &&
      v1InAppRows.every((d) => d.status === 'sent' && d.sent_at !== null) &&
      v1EmailRows.length === 3 &&
      JSON.stringify(v1EmailUserIds) === JSON.stringify(expectedV1EmailUsers) &&
      v1EmailRows.every((d) => d.status === 'queued' && Number(d.attempts) === 0) &&
      !v1Deliveries.some((d) => Number(d.user_id) === Number(plusOwner2)) &&
      !v1Deliveries.some((d) => Number(d.user_id) === Number(proDeletedOwner)) &&
      !v1Deliveries.some((d) => Number(d.user_id) === Number(freeOwner)) &&
      !v1Deliveries.some(
        (d) => Number(d.monitor_id) === Number(plusMonitor2Id) && d.channel === 'email'
      ),
    JSON.stringify(v1Deliveries)
  );

  // Duplicate dispatch of the same price version → no new rows/events/deliveries.
  const dupDispatch = await api('POST', '/api/v1/admin/notifications/dispatch', {
    sessionToken: adminToken,
    body: { priceVersionId: v1Id }
  });
  const v1EventsAfter = await eventsForVersion(v1Id);
  const v1DeliveriesAfter = await deliveriesForVersion(v1Id);
  assert(
    'dedup: duplicate dispatch creates no extra event/delivery per monitor/recipient/channel',
    dupDispatch.status === 200 &&
      dupDispatch.json?.data?.status === 'dispatched' &&
      dupDispatch.json?.data?.eventsCreated === 0 &&
      dupDispatch.json?.data?.eventsExisting === 3 &&
      dupDispatch.json?.data?.deliveriesCreated === 0 &&
      dupDispatch.json?.data?.deliveriesExisting === 6 &&
      v1EventsAfter.length === 3 &&
      v1DeliveriesAfter.length === 6,
    JSON.stringify({ dupDispatch, events: v1EventsAfter.length, deliveries: v1DeliveriesAfter.length })
  );

  // Deliver queued email rows (mock Resend success) and verify idempotency.
  const requestsBeforeV1 = mockResend.state.requests.length;
  const v1Process = await api('POST', '/api/v1/admin/notifications/process', {
    sessionToken: adminToken,
    body: { eventIds: v1Events.map((e) => Number(e.id)) }
  });
  const v1Requests = mockResend.state.requests.slice(requestsBeforeV1);
  const v1Recipients = v1Requests.map((r) => r.to).sort();
  const plusOwner1Email = emailByUserId.get(plusOwner1);
  const plusOwner2Email = emailByUserId.get(plusOwner2);
  const proOwner1Email = emailByUserId.get(proOwner1);
  const proOwner2Email = emailByUserId.get(proOwner2);
  const proDeletedEmail = emailByUserId.get(proDeletedOwner);
  const freeOwnerEmail = emailByUserId.get(freeOwner);
  assert(
    'email v1: queued deliveries processed once via email service (mock Resend)',
    v1Process.status === 200 &&
      v1Process.json?.data?.attempted === 3 &&
      v1Process.json?.data?.sent === 3 &&
      v1Process.json?.data?.failed === 0 &&
      v1Requests.length === 3 &&
      JSON.stringify(v1Recipients) ===
        JSON.stringify([plusOwner1Email, proOwner1Email, proOwner2Email].sort()) &&
      !v1Recipients.includes(plusOwner2Email) &&
      !v1Recipients.includes(proDeletedEmail) &&
      !v1Recipients.includes(freeOwnerEmail),
    JSON.stringify({ result: v1Process.json, v1Requests, recipients: v1Recipients, expected: [plusOwner1Email, proOwner1Email, proOwner2Email] })
  );

  const v1DeliveriesSent = await deliveriesForVersion(v1Id);
  assert(
    'email v1: deliveries recorded sent with provider id + attempts=1',
    v1DeliveriesSent
      .filter((d) => d.channel === 'email')
      .every(
        (d) =>
          d.status === 'sent' &&
          Number(d.attempts) === 1 &&
          typeof d.provider_id === 'string' &&
          d.sent_at !== null &&
          d.last_error === null
      ),
    JSON.stringify(v1DeliveriesSent)
  );
  const v1EmailLogs = await sql`
    select status, count(*)::int as n from email_logs
    where template_code = 'price_alert' and created_at >= ${startIso}
    group by status`;
  assert(
    'email v1: email_logs recorded sent price_alert entries',
    v1EmailLogs.some((r) => r.status === 'sent' && r.n === 3),
    JSON.stringify(v1EmailLogs)
  );

  const v1ProcessAgain = await api('POST', '/api/v1/admin/notifications/process', {
    sessionToken: adminToken,
    body: { eventIds: v1Events.map((e) => Number(e.id)) }
  });
  assert(
    'dedup: repeated processing sends no duplicate email',
    v1ProcessAgain.status === 200 &&
      v1ProcessAgain.json?.data?.attempted === 0 &&
      mockResend.state.requests.length === requestsBeforeV1 + 3,
    JSON.stringify({ result: v1ProcessAgain.json, requests: mockResend.state.requests.length })
  );

  // -----------------------------------------------------------------
  // 4. Draft/unverified prices and pending candidates never notify
  // -----------------------------------------------------------------
  const draftRes = await api('POST', '/api/intelligence/admin/prices', {
    sessionToken: adminToken,
    body: {
      modelId,
      sourceId,
      rateType: 'output_tokens',
      amount: '2.0000',
      currency: 'USD',
      billingUnit: 'token',
      unitQuantity: '1',
      conditions: [],
      publicationStatus: 'draft',
      verificationStatus: 'unverified'
    }
  });
  const draftId = draftRes.json?.data?.priceVersionId ?? null;
  assert(
    'draft/unverified price does not trigger alerts',
    draftRes.status === 201 &&
      draftId &&
      (await eventsForVersion(draftId)).length === 0,
    JSON.stringify({ draftRes, events: draftId ? await eventsForVersion(draftId) : [] })
  );
  const dispatchDraft = await api('POST', '/api/v1/admin/notifications/dispatch', {
    sessionToken: adminToken,
    body: { priceVersionId: draftId }
  });
  assert(
    'dispatch endpoint skips draft/unverified price version explicitly',
    dispatchDraft.status === 200 &&
      dispatchDraft.json?.data?.status === 'skipped' &&
      dispatchDraft.json?.data?.reason === 'NOT_PUBLISHED_OR_UNVERIFIED' &&
      dispatchDraft.json?.data?.eventsCreated === 0,
    JSON.stringify(dispatchDraft)
  );
  const invalidPublished = await api('POST', '/api/intelligence/admin/prices', {
    sessionToken: adminToken,
    body: {
      modelId,
      sourceId,
      rateType: 'output_tokens',
      amount: '2.0000',
      currency: 'USD',
      billingUnit: 'token',
      unitQuantity: '1',
      conditions: [],
      publicationStatus: 'published',
      verificationStatus: 'unverified'
    }
  });
  assert(
    'published unverified price rejected by validation',
    invalidPublished.status === 400 && invalidPublished.json?.error?.code === 'VALIDATION_ERROR',
    JSON.stringify(invalidPublished)
  );

  // Candidate fixtures need a collection run + snapshot row (FK).
  const [runRow] = await sql`
    insert into ai_collection_runs (supplier_id, source_id, trigger_type, status)
    values (${supplierId}, ${sourceId}, 'manual', 'completed')
    returning id`;
  runFixtureId = Number(runRow.id);
  const snapshotHash = crypto.createHash('sha256').update(`phase5-snapshot-${runId}`).digest('hex');
  const [snapRow] = await sql`
    insert into ai_price_snapshots
      (source_id, collection_run_id, content_hash, raw_content, http_status, byte_size, parse_status)
    values (${sourceId}, ${runFixtureId}, ${snapshotHash}, 'phase5 snapshot', 200, 15, 'parsed')
    returning id`;
  snapshotId = Number(snapRow.id);

  const proposedCandidate = (amount) => ({
    rawModelId,
    rawModelName: `Phase5 Model ${runId}`,
    rateType: 'input_tokens',
    amount,
    currency: 'USD',
    billingUnit: 'token',
    unitQuantity: '1',
    conditions: [],
    sourceUrl
  });
  const insertCandidate = async (amount, hashSeed) => {
    const hash = crypto.createHash('sha256').update(`${runId}:${hashSeed}`).digest('hex');
    const [row] = await sql`
      insert into ai_change_candidates
        (supplier_id, model_id, source_id, snapshot_id, collection_run_id,
         proposed_price, candidate_hash, change_type, status)
      values (${supplierId}, ${modelId}, ${sourceId}, ${snapshotId}, ${runFixtureId},
        ${JSON.stringify(proposedCandidate(amount))}::jsonb, ${hash}, 'price_changed', 'pending')
      returning id`;
    return Number(row.id);
  };

  const eventsBeforeCandidates = await countAll('price_alert_events');
  const deliveriesBeforeCandidates = await countAll('notification_deliveries');
  const candApproveId = await insertCandidate('2.5000', 'candidate-approve');
  assert(
    'pending candidate alone triggers no notification',
    (await countAll('price_alert_events')) === eventsBeforeCandidates &&
      (await countAll('notification_deliveries')) === deliveriesBeforeCandidates,
    JSON.stringify({ eventsBeforeCandidates, deliveriesBeforeCandidates })
  );

  const approveRes = await api(
    'POST',
    `/api/intelligence/admin/candidates/${candApproveId}/review`,
    {
      sessionToken: adminToken,
      body: { decision: 'approved', reason: 'phase5 approval' }
    }
  );
  const v2Id = approveRes.json?.data?.resultingPriceVersionId ?? null;
  const [v2Row] = v2Id
    ? await sql`
        select id, version_number, parent_version_id, amount, publication_status, verification_status
        from ai_price_versions where id = ${v2Id}`
    : [null];
  const v2Events = v2Id ? await eventsForVersion(v2Id) : [];
  assert(
    'review approval triggers alerts for published price change (P8) with previous amount',
    approveRes.status === 200 &&
      v2Id &&
      v2Row &&
      v2Row.publication_status === 'published' &&
      v2Row.verification_status === 'verified' &&
      Number(v2Row.parent_version_id) === Number(v1Id) &&
      v2Events.length === 3 &&
      v2Events.every((e) => String(e.summary).includes('1 → 2.5 USD')) &&
      !v2Events.some((e) => Number(e.monitor_id) === Number(freeMonitorId)) &&
      (await deliveriesForVersion(v2Id)).length === 6,
    JSON.stringify({ approveRes, v2Row, v2Events, deliveries: v2Id ? await deliveriesForVersion(v2Id) : [] })
  );

  // Page-hash-only approval (same price) → no new version, no notification.
  const candSameId = await insertCandidate('2.5000', 'candidate-same-price');
  const beforeSameEvents = await countAll('price_alert_events');
  const beforeSameDeliveries = await countAll('notification_deliveries');
  const versionsBeforeSame = await sql`
    select count(*)::int as n from ai_price_versions
    where model_id = ${modelId} and rate_type = 'input_tokens'`;
  const sameRes = await api('POST', `/api/intelligence/admin/candidates/${candSameId}/review`, {
    sessionToken: adminToken,
    body: { decision: 'approved', reason: 'phase5 page hash only' }
  });
  const versionsAfterSame = await sql`
    select count(*)::int as n from ai_price_versions
    where model_id = ${modelId} and rate_type = 'input_tokens'`;
  assert(
    'page-hash-only approval creates no new version and triggers no alert',
    sameRes.status === 200 &&
      sameRes.json?.data?.resultingPriceVersionId === v2Id &&
      versionsAfterSame[0]?.n === versionsBeforeSame[0]?.n &&
      (await countAll('price_alert_events')) === beforeSameEvents &&
      (await countAll('notification_deliveries')) === beforeSameDeliveries,
    JSON.stringify({
      sameRes,
      versionsBeforeSame,
      versionsAfterSame,
      events: await countAll('price_alert_events'),
      beforeSameEvents
    })
  );

  // Rejection never notifies.
  const candRejectId = await insertCandidate('3.5000', 'candidate-reject');
  const eventsBeforeReject = await countAll('price_alert_events');
  const rejectRes = await api('POST', `/api/intelligence/admin/candidates/${candRejectId}/review`, {
    sessionToken: adminToken,
    body: { decision: 'rejected', reason: 'phase5 rejected' }
  });
  assert(
    'rejected candidate triggers no notification or price version',
    rejectRes.status === 200 &&
      rejectRes.json?.data?.resultingPriceVersionId === null &&
      (await countAll('price_alert_events')) === eventsBeforeReject,
    JSON.stringify({ rejectRes, events: await countAll('price_alert_events'), eventsBeforeReject })
  );

  // -----------------------------------------------------------------
  // 5. Publish change v3 + email failure / attempts / retry success
  // -----------------------------------------------------------------
  const v3Res = await api('POST', `/api/intelligence/admin/prices/${v2Id}/publish`, {
    sessionToken: adminToken,
    body: {
      rateType: 'input_tokens',
      amount: '3.0000',
      currency: 'USD',
      billingUnit: 'token',
      unitQuantity: '1',
      conditions: [],
      sourceId,
      effectiveFrom: new Date(Date.now() + 60000).toISOString(),
      changeReason: 'phase5 publish change'
    }
  });
  const v3Id = v3Res.json?.data?.priceVersionId ?? null;
  const v3Events = v3Id ? await eventsForVersion(v3Id) : [];
  const v3Deliveries = v3Id ? await deliveriesForVersion(v3Id) : [];
  assert(
    'publish change triggers alerts with previous amount',
    v3Res.status === 201 &&
      v3Id &&
      v3Events.length === 3 &&
      v3Events.every((e) => String(e.summary).includes('2.5 → 3 USD')) &&
      v3Deliveries.length === 6 &&
      v3Deliveries.filter((d) => d.channel === 'email' && d.status === 'queued').length === 3,
    JSON.stringify({ v3Res: { status: v3Res.status, json: v3Res.json }, v3Events, v3Deliveries })
  );
  if (!v3Id) throw new Error('Failed to publish v3');

  const v3PlusEvent = v3Events.find((e) => Number(e.monitor_id) === Number(plusMonitorId));
  const v3PlusEmail = v3Deliveries.find(
    (d) =>
      d.channel === 'email' &&
      Number(d.event_id) === Number(v3PlusEvent?.id) &&
      Number(d.user_id) === Number(plusOwner1)
  );
  if (!v3PlusEvent || !v3PlusEmail) throw new Error('Missing v3 Plus email delivery');

  const requestsBeforeFail = mockResend.state.requests.length;
  mockResend.state.fail = true;
  const failProcess1 = await api('POST', '/api/v1/admin/notifications/process', {
    sessionToken: adminToken,
    body: { deliveryIds: [Number(v3PlusEmail.id)] }
  });
  const [failedDelivery] = await sql`
    select id, status, attempts, last_error, sent_at, provider_id
    from notification_deliveries where id = ${Number(v3PlusEmail.id)}`;
  const failedLogs = await sql`
    select status, error from email_logs
    where template_code = 'price_alert' and to_email = ${plusOwner1Email}
      and created_at >= ${startIso} and status = 'failed'`;
  assert(
    'email failure recorded with status failed, attempts and last_error',
    failProcess1.status === 200 &&
      failProcess1.json?.data?.attempted === 1 &&
      failProcess1.json?.data?.failed === 1 &&
      failedDelivery?.status === 'failed' &&
      Number(failedDelivery.attempts) === 1 &&
      String(failedDelivery.last_error).includes('Resend API 500') &&
      failedDelivery.sent_at === null &&
      failedLogs.length >= 1 &&
      String(failedLogs[0].error).includes('mock provider failure'),
    JSON.stringify({ failProcess1: failProcess1.json, failedDelivery, failedLogs })
  );

  const failProcess2 = await api('POST', '/api/v1/admin/notifications/process', {
    sessionToken: adminToken,
    body: { includeFailed: true, deliveryIds: [Number(v3PlusEmail.id)] }
  });
  const [failedDelivery2] = await sql`
    select status, attempts, last_error from notification_deliveries where id = ${Number(v3PlusEmail.id)}`;
  assert(
    'failed delivery retry increments attempts while provider still failing',
    failProcess2.status === 200 &&
      failProcess2.json?.data?.failed === 1 &&
      failedDelivery2?.status === 'failed' &&
      Number(failedDelivery2.attempts) === 2 &&
      mockResend.state.requests.length === requestsBeforeFail,
    JSON.stringify({ failProcess2: failProcess2.json, failedDelivery2 })
  );

  mockResend.state.fail = false;
  const retrySuccess = await api('POST', '/api/v1/admin/notifications/process', {
    sessionToken: adminToken,
    body: { includeFailed: true, deliveryIds: [Number(v3PlusEmail.id)] }
  });
  const [retriedDelivery] = await sql`
    select status, attempts, last_error, provider_id, sent_at
    from notification_deliveries where id = ${Number(v3PlusEmail.id)}`;
  assert(
    'failed delivery retry succeeds and records provider id + sent_at',
    retrySuccess.status === 200 &&
      retrySuccess.json?.data?.attempted === 1 &&
      retrySuccess.json?.data?.sent === 1 &&
      retriedDelivery?.status === 'sent' &&
      Number(retriedDelivery.attempts) === 3 &&
      retriedDelivery.last_error === null &&
      String(retriedDelivery.provider_id).startsWith('mock_email_') &&
      retriedDelivery.sent_at !== null &&
      mockResend.state.requests.length === requestsBeforeFail + 1,
    JSON.stringify({ retrySuccess: retrySuccess.json, retriedDelivery })
  );
  const retryExhausted = await api('POST', '/api/v1/admin/notifications/process', {
    sessionToken: adminToken,
    body: { includeFailed: true, deliveryIds: [Number(v3PlusEmail.id)] }
  });
  assert(
    'delivery stops retrying at max attempts (3)',
    retryExhausted.status === 200 && retryExhausted.json?.data?.attempted === 0,
    JSON.stringify(retryExhausted)
  );

  // Process the remaining v2/v3 queued email backlog before the v4 sequence.
  const v2EventsForBacklog = await eventsForVersion(v2Id);
  const preProcess = await api('POST', '/api/v1/admin/notifications/process', {
    sessionToken: adminToken,
    body: {
      eventIds: [
        ...v2EventsForBacklog.map((e) => Number(e.id)),
        ...v3Events.map((e) => Number(e.id))
      ]
    }
  });
  assert(
    'queued email backlog processed (v2/v3 remaining deliveries)',
    preProcess.status === 200 &&
      preProcess.json?.data?.attempted === 5 &&
      preProcess.json?.data?.sent === 5 &&
      (await pendingEmailCount()) === 0,
    JSON.stringify({ preProcess: preProcess.json, pending: await pendingEmailCount() })
  );

  // -----------------------------------------------------------------
  // 6. Monitor deactivate/delete + email preference stop deliveries
  // -----------------------------------------------------------------
  const v4Res = await api('POST', `/api/intelligence/admin/prices/${v3Id}/publish`, {
    sessionToken: adminToken,
    body: {
      rateType: 'input_tokens',
      amount: '4.0000',
      currency: 'USD',
      billingUnit: 'token',
      unitQuantity: '1',
      conditions: [],
      sourceId,
      effectiveFrom: new Date(Date.now() + 120000).toISOString(),
      changeReason: 'phase5 v4'
    }
  });
  const v4Id = v4Res.json?.data?.priceVersionId ?? null;
  const v4Events = v4Id ? await eventsForVersion(v4Id) : [];
  const v4PlusEvent = v4Events.find((e) => Number(e.monitor_id) === Number(plusMonitorId));
  const v4PlusDeliveries = v4Id ? await deliveriesForVersion(v4Id) : [];
  const v4PlusEmail = v4PlusDeliveries.find(
    (d) => d.channel === 'email' && Number(d.event_id) === Number(v4PlusEvent?.id)
  );
  const v4ProEmail = v4PlusDeliveries.filter(
    (d) => d.channel === 'email' && Number(d.event_id) !== Number(v4PlusEvent?.id)
  );
  assert(
    'v4 published: events/deliveries queued for all active eligible monitors',
    v4Res.status === 201 &&
      v4Events.length === 3 &&
      v4PlusEvent &&
      v4PlusEmail?.status === 'queued' &&
      v4ProEmail.length === 2 &&
      v4ProEmail.every((d) => d.status === 'queued'),
    JSON.stringify({ v4Events, v4PlusDeliveries })
  );
  if (!v4Id) throw new Error('Failed to publish v4');

  const deactivateRes = await api(
    'PATCH',
    `/api/v1/watchlists/${plusTeamId}/items/${plusMonitorId}`,
    { sessionToken: plusToken, body: { active: false } }
  );
  const requestsBeforeDeactivate = mockResend.state.requests.length;
  const [v4PlusEmailAfterDeactivate] = await sql`
    select status, last_error, attempts from notification_deliveries where id = ${Number(v4PlusEmail.id)}`;
  const [v4PlusInAppRow] = await sql`
    select status from notification_deliveries
    where event_id = ${Number(v4PlusEvent.id)} and channel = 'in_app'`;
  const deactivateProcess = await api('POST', '/api/v1/admin/notifications/process', {
    sessionToken: adminToken,
    body: { eventIds: [Number(v4PlusEvent.id)] }
  });
  assert(
    'monitor deactivate cancels pending email delivery and blocks further processing',
    deactivateRes.status === 200 &&
      deactivateRes.json?.data?.active === false &&
      v4PlusEmailAfterDeactivate?.status === 'skipped' &&
      v4PlusEmailAfterDeactivate.last_error === 'MONITOR_INACTIVE' &&
      v4PlusInAppRow?.status === 'sent' &&
      deactivateProcess.status === 200 &&
      deactivateProcess.json?.data?.attempted === 0 &&
      mockResend.state.requests.length === requestsBeforeDeactivate,
    JSON.stringify({ deactivateRes, v4PlusEmailAfterDeactivate, deactivateProcess: deactivateProcess.json })
  );

  const v5Res = await api('POST', `/api/intelligence/admin/prices/${v4Id}/publish`, {
    sessionToken: adminToken,
    body: {
      rateType: 'input_tokens',
      amount: '5.0000',
      currency: 'USD',
      billingUnit: 'token',
      unitQuantity: '1',
      conditions: [],
      sourceId,
      effectiveFrom: new Date(Date.now() + 180000).toISOString(),
      changeReason: 'phase5 v5'
    }
  });
  const v5Id = v5Res.json?.data?.priceVersionId ?? null;
  const v5Events = v5Id ? await eventsForVersion(v5Id) : [];
  const v5MonitorIds = v5Events.map((e) => Number(e.monitor_id)).sort((a, b) => a - b);
  const v5Plus2Event = v5Events.find((e) => Number(e.monitor_id) === Number(plusMonitor2Id));
  const v5Plus2Deliveries = v5Plus2Event
    ? await sql`
        select channel, status from notification_deliveries
        where event_id = ${Number(v5Plus2Event.id)}`
    : [];
  assert(
    'deactivated monitor receives no future events; other monitors still notified',
    v5Res.status === 201 &&
      v5Id &&
      JSON.stringify(v5MonitorIds) ===
        JSON.stringify([plusMonitor2Id, proMonitorId].map(Number).sort((a, b) => a - b)) &&
      v5Plus2Deliveries.some((d) => d.channel === 'in_app' && d.status === 'sent') &&
      !v5Plus2Deliveries.some((d) => d.channel === 'email'),
    JSON.stringify({ v5Events, v5Plus2Deliveries })
  );
  if (!v5Id) throw new Error('Failed to publish v5');

  const reactivateRes = await api(
    'PATCH',
    `/api/v1/watchlists/${plusTeamId}/items/${plusMonitorId}`,
    { sessionToken: plusToken, body: { active: true } }
  );
  assert(
    'monitor reactivated via watchlists API',
    reactivateRes.status === 200 && reactivateRes.json?.data?.active === true,
    JSON.stringify(reactivateRes)
  );

  // Publish v6 (all 3 monitors), then v7 after enabling email on plus monitor 2
  // to test email-disabled pending cancellation + delete.
  const v6Res = await api('POST', `/api/intelligence/admin/prices/${v5Id}/publish`, {
    sessionToken: adminToken,
    body: {
      rateType: 'input_tokens',
      amount: '6.0000',
      currency: 'USD',
      billingUnit: 'token',
      unitQuantity: '1',
      conditions: [],
      sourceId,
      effectiveFrom: new Date(Date.now() + 240000).toISOString(),
      changeReason: 'phase5 v6'
    }
  });
  const v6Id = v6Res.json?.data?.priceVersionId ?? null;
  const v6Events = v6Id ? await eventsForVersion(v6Id) : [];
  assert(
    'reactivated monitor receives alerts again (v6)',
    v6Res.status === 201 &&
      v6Events.length === 3 &&
      v6Events.some((e) => Number(e.monitor_id) === Number(plusMonitorId)),
    JSON.stringify(v6Events)
  );
  if (!v6Id) throw new Error('Failed to publish v6');

  const plus2EmailOn = await api(
    'PATCH',
    `/api/v1/watchlists/${plusTeamId}/items/${plusMonitor2Id}`,
    { sessionToken: plusToken, body: { emailEnabled: true } }
  );
  const v7Res = await api('POST', `/api/intelligence/admin/prices/${v6Id}/publish`, {
    sessionToken: adminToken,
    body: {
      rateType: 'input_tokens',
      amount: '7.0000',
      currency: 'USD',
      billingUnit: 'token',
      unitQuantity: '1',
      conditions: [],
      sourceId,
      effectiveFrom: new Date(Date.now() + 300000).toISOString(),
      changeReason: 'phase5 v7'
    }
  });
  const v7Id = v7Res.json?.data?.priceVersionId ?? null;
  const v7Events = v7Id ? await eventsForVersion(v7Id) : [];
  const v7Plus2Event = v7Events.find((e) => Number(e.monitor_id) === Number(plusMonitor2Id));
  const v7Plus2Email = v7Plus2Event
    ? (await deliveriesForVersion(v7Id)).find(
        (d) => d.channel === 'email' && Number(d.event_id) === Number(v7Plus2Event.id)
      )
    : null;
  assert(
    'v7 with plus monitor 2 email enabled queues email for monitor 2',
    plus2EmailOn.status === 200 &&
      plus2EmailOn.json?.data?.emailEnabled === true &&
      v7Res.status === 201 &&
      v7Events.length === 3 &&
      v7Plus2Email?.status === 'queued',
    JSON.stringify({ plus2EmailOn, v7Events, v7Plus2Email })
  );
  if (!v7Id) throw new Error('Failed to publish v7');

  const plus2EmailOff = await api(
    'PATCH',
    `/api/v1/watchlists/${plusTeamId}/items/${plusMonitor2Id}`,
    { sessionToken: plusToken, body: { emailEnabled: false } }
  );
  const [v7Plus2EmailAfterOff] = await sql`
    select status, last_error from notification_deliveries where id = ${Number(v7Plus2Email.id)}`;
  assert(
    'turning email preference off cancels queued email (EMAIL_DISABLED)',
    plus2EmailOff.status === 200 &&
      plus2EmailOff.json?.data?.emailEnabled === false &&
      v7Plus2EmailAfterOff?.status === 'skipped' &&
      v7Plus2EmailAfterOff.last_error === 'EMAIL_DISABLED',
    JSON.stringify({ plus2EmailOff, v7Plus2EmailAfterOff })
  );

  // Delete plus monitor 2: history retained with monitor_id cleared.
  const eventsBeforeDelete2 = await countAll('price_alert_events');
  const delete2Res = await api(
    'DELETE',
    `/api/v1/watchlists/${plusTeamId}/items/${plusMonitor2Id}`,
    { sessionToken: plusToken }
  );
  const eventsStillLinked2 = await sql`
    select count(*)::int as n from price_alert_events where monitor_id = ${Number(plusMonitor2Id)}`;
  const eventsUnlinkedPlus = await sql`
    select count(*)::int as n from price_alert_events
    where team_id = ${plusTeamId} and monitor_id is null`;
  assert(
    'monitor delete clears event monitor_id (history preserved, FK-safe)',
    delete2Res.status === 200 &&
      delete2Res.json?.data?.removed === true &&
      eventsStillLinked2[0]?.n === 0 &&
      eventsUnlinkedPlus[0]?.n >= 1 &&
      (await countAll('price_alert_events')) === eventsBeforeDelete2,
    JSON.stringify({
      delete2Res,
      eventsStillLinked2,
      eventsUnlinkedPlus,
      totalEvents: await countAll('price_alert_events'),
      eventsBeforeDelete2
    })
  );

  // Publish v8: deleted monitor 2 gets no event; plus monitor 1 still active.
  const v8Res = await api('POST', `/api/intelligence/admin/prices/${v7Id}/publish`, {
    sessionToken: adminToken,
    body: {
      rateType: 'input_tokens',
      amount: '8.0000',
      currency: 'USD',
      billingUnit: 'token',
      unitQuantity: '1',
      conditions: [],
      sourceId,
      effectiveFrom: new Date(Date.now() + 360000).toISOString(),
      changeReason: 'phase5 v8'
    }
  });
  const v8Id = v8Res.json?.data?.priceVersionId ?? null;
  const v8Events = v8Id ? await eventsForVersion(v8Id) : [];
  const v8MonitorIds = v8Events.map((e) => Number(e.monitor_id)).sort((a, b) => a - b);
  const v8PlusEvent = v8Events.find((e) => Number(e.monitor_id) === Number(plusMonitorId));
  const v8PlusEmail = v8PlusEvent
    ? (await deliveriesForVersion(v8Id)).find(
        (d) => d.channel === 'email' && Number(d.event_id) === Number(v8PlusEvent.id)
      )
    : null;
  assert(
    'deleted monitor receives no future event (v8)',
    v8Res.status === 201 &&
      JSON.stringify(v8MonitorIds) ===
        JSON.stringify([plusMonitorId, proMonitorId].map(Number).sort((a, b) => a - b)) &&
      v8PlusEmail?.status === 'queued',
    JSON.stringify({ v8Events })
  );
  if (!v8Id) throw new Error('Failed to publish v8');

  // Delete plus monitor 1 while its v8 email delivery is pending.
  const eventsBeforeDelete1 = await countAll('price_alert_events');
  const requestsBeforeDelete1 = mockResend.state.requests.length;
  const delete1Res = await api(
    'DELETE',
    `/api/v1/watchlists/${plusTeamId}/items/${plusMonitorId}`,
    { sessionToken: plusToken }
  );
  const [v8PlusEmailAfterDelete] = await sql`
    select status, last_error from notification_deliveries where id = ${Number(v8PlusEmail.id)}`;
  const delete1Process = await api('POST', '/api/v1/admin/notifications/process', {
    sessionToken: adminToken,
    body: { eventIds: [Number(v8PlusEvent.id)] }
  });
  const linkedPlus1 = await sql`
    select count(*)::int as n from price_alert_events where monitor_id = ${Number(plusMonitorId)}`;
  assert(
    'monitor delete cancels pending email (MONITOR_DELETED) and stops future delivery',
    delete1Res.status === 200 &&
      v8PlusEmailAfterDelete?.status === 'skipped' &&
      v8PlusEmailAfterDelete.last_error === 'MONITOR_DELETED' &&
      delete1Process.status === 200 &&
      delete1Process.json?.data?.attempted === 0 &&
      mockResend.state.requests.length === requestsBeforeDelete1 &&
      linkedPlus1[0]?.n === 0 &&
      (await countAll('price_alert_events')) === eventsBeforeDelete1,
    JSON.stringify({ delete1Res, v8PlusEmailAfterDelete, delete1Process: delete1Process.json, linkedPlus1 })
  );

  // Publish v9: only Pro monitor remains.
  const v9Res = await api('POST', `/api/intelligence/admin/prices/${v8Id}/publish`, {
    sessionToken: adminToken,
    body: {
      rateType: 'input_tokens',
      amount: '9.0000',
      currency: 'USD',
      billingUnit: 'token',
      unitQuantity: '1',
      conditions: [],
      sourceId,
      effectiveFrom: new Date(Date.now() + 420000).toISOString(),
      changeReason: 'phase5 v9'
    }
  });
  const v9Id = v9Res.json?.data?.priceVersionId ?? null;
  const v9Events = v9Id ? await eventsForVersion(v9Id) : [];
  const v9Deliveries = v9Id ? await deliveriesForVersion(v9Id) : [];
  const v9Email = v9Deliveries.filter((d) => d.channel === 'email');
  assert(
    'v9: only remaining Pro monitor notified; Pro owners both recipients',
    v9Res.status === 201 &&
      v9Events.length === 1 &&
      Number(v9Events[0].monitor_id) === Number(proMonitorId) &&
      v9Deliveries.filter((d) => d.channel === 'in_app').length === 1 &&
      v9Email.length === 2 &&
      JSON.stringify(v9Email.map((d) => Number(d.user_id)).sort((a, b) => a - b)) ===
        JSON.stringify([proOwner1, proOwner2].map(Number).sort((a, b) => a - b)),
    JSON.stringify({ v9Events, v9Deliveries })
  );

  // In-app notifications visible on dashboard alerts page.
  const alertsPage = await api('GET', '/dashboard/alerts', { sessionToken: proToken });
  assert(
    'in-app: /dashboard/alerts renders latest alert event for Pro team',
    alertsPage.status === 200 && alertsPage.text.includes(modelSlug) && alertsPage.text.includes('9 USD'),
    `status=${alertsPage.status}`
  );

  // -----------------------------------------------------------------
  // 7. Delivery observability: admin deliveries API + monitoring overview
  // -----------------------------------------------------------------
  const deliveriesApi = await api('GET', '/api/v1/admin/notifications/deliveries?limit=200', {
    sessionToken: adminToken
  });
  const stats = deliveriesApi.json?.data?.stats;
  const dbTotal = await countAll('notification_deliveries');
  const dbEmailRows = await sql`
    select status, count(*)::int as n from notification_deliveries
    where channel = 'email' group by status`;
  const dbStatusMap = Object.fromEntries(dbEmailRows.map((r) => [r.status, r.n]));
  const expectedRate =
    (dbStatusMap.sent ?? 0) + (dbStatusMap.failed ?? 0) > 0
      ? Math.round(((dbStatusMap.sent ?? 0) / ((dbStatusMap.sent ?? 0) + (dbStatusMap.failed ?? 0))) * 10000) / 10000
      : null;
  assert(
    'admin deliveries API reports stats consistent with DB; authentication enforced',
    deliveriesApi.status === 200 &&
      stats?.total === dbTotal &&
      stats.email.sent === (dbStatusMap.sent ?? 0) &&
      stats.email.failed === (dbStatusMap.failed ?? 0) &&
      stats.email.queued === (dbStatusMap.queued ?? 0) &&
      stats.email.skipped === (dbStatusMap.skipped ?? 0) &&
      stats.deliverySuccessRate === expectedRate &&
      stats.inApp.total > 0,
    JSON.stringify({ stats, dbTotal, dbStatusMap, expectedRate })
  );
  const unauthDeliveries = await api('GET', '/api/v1/admin/notifications/deliveries');
  assert(
    'admin deliveries API rejects unauthenticated request',
    unauthDeliveries.status === 401 && unauthDeliveries.json?.error?.code === 'UNAUTHENTICATED',
    JSON.stringify(unauthDeliveries)
  );
  const overview = await api('GET', '/api/v1/admin/monitoring/overview', {
    sessionToken: adminToken
  });
  assert(
    'monitoring overview exposes notification delivery success rate and stats',
    overview.status === 200 &&
      overview.json?.data?.notifications?.total === dbTotal &&
      overview.json?.data?.rates?.notificationDeliveryRate === expectedRate &&
      expectedRate !== null,
    JSON.stringify({
      rate: overview.json?.data?.rates?.notificationDeliveryRate,
      notifications: overview.json?.data?.notifications,
      expectedRate
    })
  );

  const stopped = await stopChild(appServer);
  assert('server stopped cleanly', stopped.code !== 'TIMEOUT', JSON.stringify(stopped));
}

async function cleanup() {
  for (const info of [...children].reverse()) {
    await stopChild(info);
  }
  if (mockResend?.server) {
    try {
      mockResend.server.close();
    } catch {
      // ignore
    }
  }
  try {
    const before = {
      monitors: await countAll('price_monitors'),
      events: await countAll('price_alert_events'),
      deliveries: await countAll('notification_deliveries')
    };
    void before;
    await sql.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = 'replica'`;
      if (teamIds.length > 0) {
        const tids = teamIds;
        await tx`
          delete from notification_deliveries
          where event_id in (select id from price_alert_events where team_id = any(${tids}::int[]))`;
        await tx`delete from price_alert_events where team_id = any(${tids}::int[])`;
        await tx`delete from price_monitors where team_id = any(${tids}::int[])`;
        await tx`delete from activity_logs where team_id = any(${tids}::int[])`;
      }
      if (emails.length > 0) {
        await tx`delete from email_logs where to_email = any(${emails}::text[]) and created_at >= ${startIso}`;
      }
      if (supplierId) {
        const supId = supplierId;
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
      }
      if (teamIds.length > 0) {
        const tids = teamIds;
        await tx`delete from team_members where team_id = any(${tids}::int[])`;
      }
      if (userIds.length > 0) {
        const uids = userIds;
        await tx`delete from users where id = any(${uids}::int[])`;
      }
      if (teamIds.length > 0) {
        const tids = teamIds;
        await tx`delete from teams where id = any(${tids}::int[])`;
      }
    });
    await sql`delete from worker_heartbeats where worker_id like 'phase5-check-%'`;
    await sql`delete from worker_instances where worker_id like 'phase5-check-%'`;

    const afterMonitors = await countAll('price_monitors');
    const afterEvents = await countAll('price_alert_events');
    const afterDeliveries = await countAll('notification_deliveries');
    const afterEmailLogs = await countAll('email_logs');
    const afterSupplier = supplierId
      ? await sql`select count(*)::int as n from ai_suppliers where id = ${supplierId}`
      : [{ n: 0 }];
    assert(
      'CLEANUP: notification + fixture rows removed and baseline restored',
      afterMonitors === baseline.monitors &&
        afterEvents === baseline.events &&
        afterDeliveries === baseline.deliveries &&
        afterEmailLogs === baseline.emailLogs &&
        afterSupplier[0]?.n === 0,
      JSON.stringify({
        afterMonitors,
        afterEvents,
        afterDeliveries,
        afterEmailLogs,
        baseline,
        afterSupplier
      })
    );
  } catch (err) {
    failed += 1;
    console.error('CLEANUP ERROR', err && err.stack ? err.stack : err);
  }
  try {
    await sql.end({ timeout: 5 });
  } catch {
    // ignore
  }
}

let baseline = null;

try {
  // Hoist baseline for cleanup verification.
  const probe = await sql`
    select
      (select count(*)::int from price_monitors) as monitors,
      (select count(*)::int from price_alert_events) as events,
      (select count(*)::int from notification_deliveries) as deliveries,
      (select count(*)::int from email_logs) as email_logs`;
  baseline = {
    monitors: probe[0]?.monitors ?? 0,
    events: probe[0]?.events ?? 0,
    deliveries: probe[0]?.deliveries ?? 0,
    emailLogs: probe[0]?.email_logs ?? 0
  };
  await main();
} catch (err) {
  failed += 1;
  console.error('FATAL', err && err.stack ? err.stack : err);
} finally {
  await cleanup();
  if (failed > 0 && appServer) {
    console.error('--- server logs (tail) ---');
    console.error(appServer.logs.join('').slice(-4000));
  }
}
console.log(`\nPhase 5 checks: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
