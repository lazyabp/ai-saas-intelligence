// Phase 6 plan entitlement checks against a running development server.
// Verifies per-plan gates: compare limit, history window, CSV export quota,
// forecast, CSV import UI, monitors/alerts/budgets/feedback pages, and Pro API
// keys with monthly quota. Temporarily upgrades two free teams to Plus/Pro and
// restores original team plans plus removes test rows in finally.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const env = fs.readFileSync('.env', 'utf8');
const secret = env.match(/^AUTH_SECRET=(.*)$/m)[1].trim();
const base = (env.match(/^BASE_URL=(.*)$/m)?.[1] ?? 'http://localhost:3000').trim();

function sqlJson(query) {
  return JSON.parse(
    execFileSync(
      'node',
      [
        '-e',
        `const fs=require('fs'),postgres=require('postgres');const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();const sql=postgres(u,{max:1});sql\`${query}\`.then(r=>{console.log(JSON.stringify(r));return sql.end()});`
      ],
      { encoding: 'utf8' }
    )
  );
}

function sqlRun(query) {
  execFileSync(
    'node',
    [
      '-e',
      `const fs=require('fs'),postgres=require('postgres');const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();const sql=postgres(u,{max:1});sql\`${query}\`.then(()=>sql.end()).catch(e=>{console.error(e);process.exit(1)});`
    ],
    { encoding: 'utf8' }
  );
}

const q = (value) => `'${String(value).replace(/'/g, "''")}'`;

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
function mintSession(userId) {
  const header = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({
    user: { id: userId },
    expires: new Date(Date.now() + 86400000).toISOString(),
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 86400
  });
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `session=${header}.${payload}.${sig}`;
}

async function req(method, path, { cookie, body, headers: extra } = {}) {
  const headers = { ...(extra ?? {}) };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual'
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON
  }
  return { status: res.status, text, json, headers: res.headers };
}

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS ${name}${detail ? ` | ${detail}` : ''}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}${detail ? ` | ${detail}` : ''}`);
  }
}

const startIso = new Date(Date.now() - 5000).toISOString();

const planRows = sqlJson('select id, name from plans order by sort_order');
const planId = Object.fromEntries(planRows.map((row) => [row.name, row.id]));
const teamRows = sqlJson(
  `select u.id as user_id, u.platform_role, tm.team_id, t.plan_id, t.subscription_status, p.name as plan_name
   from users u join team_members tm on tm.user_id = u.id
   join teams t on t.id = tm.team_id
   left join plans p on p.id = t.plan_id
   where u.deleted_at is null order by u.id`
);
const activeBase = teamRows.find((r) => r.plan_name === 'Base' && r.subscription_status === 'active');
const trialBase = teamRows.find((r) => r.plan_name === 'Base' && r.subscription_status === 'trialing');
const freeTeams = teamRows.filter((r) => !['active', 'trialing'].includes(r.subscription_status ?? ''));
const freeA = freeTeams[0];
const freeB = freeTeams.find((r) => r && freeA && r.team_id !== freeA.team_id);
if (!activeBase || !trialBase || !freeA || !freeB) {
  throw new Error('Need active Base user, trialing Base user, and two free teams for this check.');
}

const cookies = {
  freeA: mintSession(freeA.user_id),
  freeB: mintSession(freeB.user_id),
  base: mintSession(activeBase.user_id),
  trial: mintSession(trialBase.user_id)
};
const publicSlugs = sqlJson(
  `select m.slug from ai_models m join ai_suppliers s on s.id = m.supplier_id
   where m.verification_status in ('verified','deprecated')
     and s.verification_status in ('verified','deprecated')
   order by m.id limit 12`
).map((r) => r.slug);
if (publicSlugs.length < 10) throw new Error('Need at least 10 public model slugs.');
const slugs = (n) => publicSlugs.slice(0, n);
const workload = {
  monthlyRequests: '1000',
  inputTokens: '1000',
  outputTokens: '500',
  cacheHitRatio: '0',
  conditions: {}
};
const forecastModel =
  sqlJson(
    `select m.slug from ai_price_versions pv join ai_models m on m.id = pv.model_id
     join ai_suppliers s on s.id = pv.supplier_id
     where pv.rate_type = 'request' and pv.publication_status = 'published'
       and pv.verification_status = 'verified' and pv.effective_to is null
       and m.verification_status in ('verified','deprecated')
       and s.verification_status in ('verified','deprecated')
     order by pv.id limit 1`
  )[0]?.slug ?? publicSlugs[0];
const forecastWorkload = {
  monthlyRequests: '1000',
  request: '1',
  conditions: { region: 'us-east' }
};

const snapshots = [freeA, freeB].map((r) => ({
  teamId: r.team_id,
  planId: r.plan_id,
  status: r.subscription_status
}));

try {
  // 1. Anonymous (Free) context
  let r = await req('GET', '/api/billing/entitlements');
  const anonEnt = r.json?.data?.entitlements;
  check(
    'E1 anonymous entitlements = Free limits',
    r.status === 200 &&
      r.json?.data?.authenticated === false &&
      r.json?.data?.tier === 'free' &&
      anonEnt?.savedCalculations === 2 &&
      anonEnt?.compareModels === 2 &&
      anonEnt?.historyDays === 30 &&
      anonEnt?.priceMonitors === 0 &&
      anonEnt?.csvExportsPerMonth === 0 &&
      anonEnt?.csvImport === false &&
      anonEnt?.priceAlerts === false &&
      anonEnt?.budgets === 0 &&
      anonEnt?.forecast === false &&
      anonEnt?.teamMembers === 1 &&
      anonEnt?.apiRequestsPerMonth === 0,
    `status=${r.status} tier=${r.json?.data?.tier}`
  );

  r = await req('POST', '/api/intelligence/compare', { body: { modelSlugs: slugs(3), workload } });
  check(
    'E2 anonymous compare 3 models → 403 PLAN_LIMIT_REACHED',
    r.status === 403 && r.json?.error?.code === 'PLAN_LIMIT_REACHED',
    `status=${r.status} code=${r.json?.error?.code}`
  );
  r = await req('POST', '/api/intelligence/compare', { body: { modelSlugs: slugs(2), workload } });
  check('E3 anonymous compare 2 models → 200', r.status === 200 && r.json?.data != null, `status=${r.status}`);

  r = await req('POST', '/api/intelligence/forecast', { body: { modelSlug: forecastModel, workload: forecastWorkload } });
  check(
    'E4 anonymous forecast → 403 PLAN_LIMIT_REACHED',
    r.status === 403 && r.json?.error?.code === 'PLAN_LIMIT_REACHED',
    `status=${r.status} code=${r.json?.error?.code}`
  );

  r = await req('GET', '/api/export/scenarios');
  check('E5 anonymous CSV export → 401', r.status === 401, `status=${r.status}`);

  r = await req('GET', '/api/v1/models');
  check('E6 API v1 without key → 401 UNAUTHENTICATED', r.status === 401 && r.json?.error?.code === 'UNAUTHENTICATED', `status=${r.status}`);

  // 2. Free member
  r = await req('GET', '/api/billing/entitlements', { cookie: cookies.freeA });
  check(
    'F1 free member entitlements = Free',
    r.status === 200 && r.json?.data?.authenticated === true && r.json?.data?.tier === 'free' && r.json?.data?.entitlements?.compareModels === 2,
    `tier=${r.json?.data?.tier}`
  );
  r = await req('POST', '/api/intelligence/compare', { cookie: cookies.freeA, body: { modelSlugs: slugs(3), workload } });
  check('F2 free member compare 3 → 403', r.status === 403 && r.json?.error?.code === 'PLAN_LIMIT_REACHED', `status=${r.status}`);
  r = await req('POST', '/api/intelligence/forecast', { cookie: cookies.freeA, body: { modelSlug: forecastModel, workload: forecastWorkload } });
  check('F3 free member forecast → 403', r.status === 403, `status=${r.status}`);
  r = await req('GET', '/api/export/scenarios', { cookie: cookies.freeA });
  check('F4 free member CSV export → 403 PLAN_LIMIT_REACHED', r.status === 403 && r.json?.error?.code === 'PLAN_LIMIT_REACHED', `status=${r.status}`);

  const pages = ['/dashboard/scenarios', '/dashboard/monitors', '/dashboard/alerts', '/dashboard/budgets', '/dashboard/api', '/dashboard/feedback'];
  const freePages = await Promise.all(pages.map((path) => req('GET', path, { cookie: cookies.freeA })));
  check(
    'F5 free member sees all six new dashboard pages',
    freePages.every((p) => p.status === 200),
    freePages.map((p, i) => `${pages[i]}=${p.status}`).join(' ')
  );
  check(
    'F6 free monitors page shows upgrade hint',
    freePages[1].text.includes('This feature is not included in your current plan.'),
    'probe=upgradeForFeature'
  );
  r = await req('GET', '/changes', { cookie: cookies.freeA });
  check(
    'F7 free /changes shows 30-day history window notice',
    r.status === 200 && r.text.includes('last 30 days'),
    `status=${r.status}`
  );

  // 3. Base member
  r = await req('GET', '/api/billing/entitlements', { cookie: cookies.base });
  const baseEnt = r.json?.data?.entitlements;
  check(
    'B1 active Base entitlements',
    r.status === 200 &&
      r.json?.data?.tier === 'base' &&
      baseEnt?.savedCalculations === 20 &&
      baseEnt?.compareModels === 5 &&
      baseEnt?.historyDays === 90 &&
      baseEnt?.priceMonitors === 5 &&
      baseEnt?.csvExportsPerMonth === 10 &&
      baseEnt?.budgets === 1 &&
      baseEnt?.forecast === false &&
      baseEnt?.csvImport === false &&
      baseEnt?.priceAlerts === false,
    `tier=${r.json?.data?.tier}`
  );
  r = await req('GET', '/api/billing/entitlements', { cookie: cookies.trial });
  check('B2 trialing Base team counts as Base', r.status === 200 && r.json?.data?.tier === 'base', `tier=${r.json?.data?.tier}`);

  r = await req('POST', '/api/intelligence/compare', { cookie: cookies.base, body: { modelSlugs: slugs(5), workload } });
  check('B3 Base compare 5 models → 200', r.status === 200, `status=${r.status}`);
  r = await req('POST', '/api/intelligence/compare', { cookie: cookies.base, body: { modelSlugs: slugs(6), workload } });
  check('B4 Base compare 6 models → 403', r.status === 403 && r.json?.error?.code === 'PLAN_LIMIT_REACHED', `status=${r.status}`);
  r = await req('POST', '/api/intelligence/forecast', { cookie: cookies.base, body: { modelSlug: forecastModel, workload: forecastWorkload } });
  check('B5 Base forecast → 403', r.status === 403, `status=${r.status}`);

  r = await req('GET', '/api/export/scenarios', { cookie: cookies.base });
  check(
    'B6 Base CSV export → 200 text/csv',
    r.status === 200 && (r.headers.get('content-type') ?? '').includes('text/csv'),
    `status=${r.status} type=${r.headers.get('content-type')}`
  );
  r = await req('GET', '/api/export/history', { cookie: cookies.base });
  check(
    'B7 Base bulk history export → 403 PLAN_LIMIT_REACHED',
    r.status === 403 && r.json?.error?.code === 'PLAN_LIMIT_REACHED',
    `status=${r.status} code=${r.json?.error?.code}`
  );
  r = await req('GET', '/changes', { cookie: cookies.base });
  check('B8 Base /changes shows 90-day history window notice', r.status === 200 && r.text.includes('last 90 days'), `status=${r.status}`);

  // 4. Plus (temporary upgrade of free team A)
  sqlRun(`update teams set plan_id = ${planId.Plus}, subscription_status = 'active' where id = ${freeA.team_id}`);
  r = await req('GET', '/api/billing/entitlements', { cookie: cookies.freeA });
  const plusEnt = r.json?.data?.entitlements;
  check(
    'P1 Plus entitlements (unlimited saved/exports/history, compare 10, forecast)',
    r.status === 200 &&
      r.json?.data?.tier === 'plus' &&
      plusEnt?.savedCalculations === null &&
      plusEnt?.compareModels === 10 &&
      plusEnt?.historyDays === null &&
      plusEnt?.priceMonitors === 50 &&
      plusEnt?.csvExportsPerMonth === null &&
      plusEnt?.csvImport === true &&
      plusEnt?.priceAlerts === true &&
      plusEnt?.multiScenario === true &&
      plusEnt?.forecast === true &&
      plusEnt?.historyExport === false,
    `tier=${r.json?.data?.tier}`
  );
  r = await req('POST', '/api/intelligence/forecast', { cookie: cookies.freeA, body: { modelSlug: forecastModel, workload: forecastWorkload } });
  check(
    'P2 Plus forecast → 200 with 12 months',
    r.status === 200 &&
      Array.isArray(r.json?.data?.months) &&
      r.json.data.months.length === 12 &&
      Number(r.json.data.months[11].cumulativeCost) > Number(r.json.data.months[0].monthlyCost),
    `status=${r.status} months=${r.json?.data?.months?.length} monthly=${r.json?.data?.monthlyCost}`
  );
  r = await req('POST', '/api/intelligence/compare', { cookie: cookies.freeA, body: { modelSlugs: slugs(10), workload } });
  check('P3 Plus compare 10 models → 200', r.status === 200, `status=${r.status}`);

  const ex1 = await req('GET', '/api/export/scenarios', { cookie: cookies.freeA });
  const ex2 = await req('GET', '/api/export/scenarios', { cookie: cookies.freeA });
  check('P4 Plus unlimited CSV export (2 calls) → 200', ex1.status === 200 && ex2.status === 200, `statuses=${ex1.status},${ex2.status}`);

  r = await req('GET', '/dashboard/scenarios', { cookie: cookies.freeA });
  const plusScenarios = r;
  r = await req('GET', '/dashboard/monitors', { cookie: cookies.freeA });
  const plusMonitors = r;
  r = await req('GET', '/dashboard/api', { cookie: cookies.freeA });
  const plusApi = r;
  r = await req('GET', '/dashboard/feedback', { cookie: cookies.freeA });
  const plusFeedback = r;
  check(
    'P5 Plus pages expose CSV import / create monitor / API upgrade / priority support',
    plusScenarios.status === 200 &&
      plusScenarios.text.includes('Import CSV') &&
      plusMonitors.status === 200 &&
      plusMonitors.text.includes('Create monitor') &&
      plusApi.status === 200 &&
      plusApi.text.includes('API access is available on the Pro plan.') &&
      plusFeedback.status === 200 &&
      plusFeedback.text.includes('Your plan includes priority handling for data feedback.'),
    `scenarios=${plusScenarios.status} monitors=${plusMonitors.status} api=${plusApi.status} feedback=${plusFeedback.status}`
  );

  // 5. Pro (temporary upgrade of free team B)
  sqlRun(`update teams set plan_id = ${planId.Pro}, subscription_status = 'active' where id = ${freeB.team_id}`);
  r = await req('GET', '/api/billing/entitlements', { cookie: cookies.freeB });
  const proEnt = r.json?.data?.entitlements;
  check(
    'R1 Pro entitlements (5 members, team sharing, 200 monitors, unlimited budgets, 10k API)',
    r.status === 200 &&
      r.json?.data?.tier === 'pro' &&
      proEnt?.teamMembers === 5 &&
      proEnt?.teamSharing === true &&
      proEnt?.priceMonitors === 200 &&
      proEnt?.budgets === null &&
      proEnt?.advancedAnalysis === true &&
      proEnt?.historyExport === true &&
      proEnt?.apiRequestsPerMonth === 10000,
    `tier=${r.json?.data?.tier}`
  );

  const prefix = crypto.randomBytes(4).toString('hex');
  const token = `aipp_${prefix}_${crypto.randomBytes(24).toString('hex')}`;
  const keyHash = crypto.createHash('sha256').update(token).digest('hex');
  sqlRun(
    `insert into api_keys (team_id, user_id, name, key_prefix, key_hash)
     values (${freeB.team_id}, ${freeB.user_id}, 'Phase6 check key', ${q(prefix)}, ${q(keyHash)})`
  );
  const authHeaders = { authorization: `Bearer ${token}` };
  r = await req('GET', '/api/v1/models', { headers: authHeaders });
  check(
    'R2 Pro API key GET /api/v1/models → 200 with rate headers',
    r.status === 200 && r.headers.get('x-ratelimit-limit') === '10000' && r.headers.get('x-ratelimit-remaining') === '9999',
    `status=${r.status} limit=${r.headers.get('x-ratelimit-limit')} remaining=${r.headers.get('x-ratelimit-remaining')}`
  );
  r = await req('POST', '/api/v1/calculate', { headers: authHeaders, body: { modelSlug: publicSlugs[0], workload } });
  check('R3 Pro API POST /api/v1/calculate → 200', r.status === 200 && r.json?.data != null, `status=${r.status}`);
  r = await req('POST', '/api/v1/compare', { headers: authHeaders, body: { modelSlugs: slugs(6), workload } });
  check('R4 Pro API POST /api/v1/compare 6 models → 200', r.status === 200, `status=${r.status}`);

  const period = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, '0')}`;
  sqlRun(
    `insert into api_usage (team_id, period, request_count) values (${freeB.team_id}, ${q(period)}, 10000)
     on conflict (team_id, period) do update set request_count = 10000`
  );
  r = await req('GET', '/api/v1/models', { headers: authHeaders });
  check(
    'R5 Pro API over monthly quota → 429 API_QUOTA_EXCEEDED',
    r.status === 429 && r.json?.error?.code === 'API_QUOTA_EXCEEDED',
    `status=${r.status} code=${r.json?.error?.code}`
  );
  sqlRun(`update api_keys set revoked_at = now() where key_hash = ${q(keyHash)}`);
  r = await req('GET', '/api/v1/models', { headers: authHeaders });
  check('R6 revoked API key → 401 INVALID_API_KEY', r.status === 401 && r.json?.error?.code === 'INVALID_API_KEY', `status=${r.status} code=${r.json?.error?.code}`);

  r = await req('GET', '/api/export/history', { cookie: cookies.freeB });
  check(
    'R7 Pro bulk history export → 200 CSV with header',
    r.status === 200 && (r.headers.get('content-type') ?? '').includes('text/csv') && r.text.startsWith('model_slug,'),
    `status=${r.status} bytes=${r.text.length}`
  );
  r = await req('GET', '/dashboard/api', { cookie: cookies.freeB });
  const proApi = r;
  r = await req('GET', '/dashboard/budgets', { cookie: cookies.freeB });
  const proBudgets = r;
  check(
    'R8 Pro pages expose API key manager and unlimited budgets',
    proApi.status === 200 && proApi.text.includes('Create API key') && proBudgets.status === 200 && proBudgets.text.includes('Create budget'),
    `api=${proApi.status} budgets=${proBudgets.status}`
  );
  r = await req('GET', '/changes', { cookie: cookies.freeB });
  check('R9 Pro /changes has no history window notice', r.status === 200 && !r.text.includes('last 30 days') && !r.text.includes('last 90 days'), `status=${r.status}`);
} catch (err) {
  failed += 1;
  console.log(`FAIL UNEXPECTED ERROR | ${err.stack || String(err)}`);
} finally {
  try {
    for (const snap of snapshots) {
      sqlRun(
        `update teams set plan_id = ${snap.planId === null ? 'null' : snap.planId},
         subscription_status = ${snap.status === null ? 'null' : q(snap.status)} where id = ${snap.teamId}`
      );
    }
    const teamIds = [freeA.team_id, freeB.team_id, activeBase.team_id].join(',');
    for (const table of [
      'saved_calculations',
      'price_monitors',
      'price_alert_events',
      'cost_budgets',
      'api_keys',
      'api_usage',
      'csv_export_logs',
      'data_feedback'
    ]) {
      sqlRun(`delete from ${table} where team_id in (${teamIds})`);
    }
    sqlRun(
      `delete from activity_logs where team_id in (${teamIds}) and timestamp >= ${q(startIso)}
       and action in ('SAVE_CALCULATION','CREATE_MONITOR','CREATE_BUDGET','EXPORT_CSV','CREATE_API_KEY','REVOKE_API_KEY','SUBMIT_FEEDBACK')`
    );
    const restored = sqlJson(
      `select id, plan_id, subscription_status from teams where id in (${freeA.team_id}, ${freeB.team_id}) order by id`
    );
    check(
      'CLEANUP team plans restored + test rows removed',
      restored.every((row) => snapshots.some((s) => s.teamId === row.id && s.planId === row.plan_id && s.status === row.subscription_status)),
      JSON.stringify(restored)
    );
  } catch (err) {
    failed += 1;
    console.log(`FAIL CLEANUP ERROR | ${err.stack || String(err)}`);
  }
  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}
