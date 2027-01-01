// Phase 6 plan entitlement checks against a running development server.
// Verifies the 3-plan packaging (Free / Plus / Pro): compare limit, history
// window, CSV export quota, forecast, bulk CSV import UI, monitors/alerts/
// budgets/feedback pages, team activity and Pro API keys with monthly quota.
// Temporarily upgrades one free team to Pro and restores all rows in finally.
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
const activePlus = teamRows.find((r) => r.plan_name === 'Plus' && r.subscription_status === 'active');
const trialPlus = teamRows.find((r) => r.plan_name === 'Plus' && r.subscription_status === 'trialing');
const freeTeams = teamRows.filter((r) => !['active', 'trialing'].includes(r.subscription_status ?? ''));
const proTeam = freeTeams[0];
const freeUserTeam = freeTeams.find((r) => proTeam && r.team_id !== proTeam.team_id);
if (!planId.Free || !planId.Plus || !planId.Pro || !activePlus || !trialPlus || !proTeam || !freeUserTeam) {
  throw new Error('Need 3 plans, an active Plus user, a trialing Plus user, and two free teams.');
}
if (planId.Base) throw new Error('Legacy Base plan still present; run lib/db/seed-plans.mjs first.');

const cookies = {
  free: mintSession(freeUserTeam.user_id),
  plus: mintSession(activePlus.user_id),
  trial: mintSession(trialPlus.user_id),
  pro: mintSession(proTeam.user_id)
};
const publicSlugs = sqlJson(
  `select m.slug from ai_models m join ai_suppliers s on s.id = m.supplier_id
   where m.verification_status in ('verified','deprecated')
     and s.verification_status in ('verified','deprecated')
   order by m.id limit 20`
).map((r) => r.slug);
if (publicSlugs.length < 20) throw new Error('Need at least 20 public model slugs.');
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

const snapshot = { teamId: proTeam.team_id, planId: proTeam.plan_id, status: proTeam.subscription_status };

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
      anonEnt?.compareModels === 3 &&
      anonEnt?.historyDays === 30 &&
      anonEnt?.priceMonitors === 0 &&
      anonEnt?.csvExportsPerMonth === 0 &&
      anonEnt?.csvImport === false &&
      anonEnt?.priceAlerts === false &&
      anonEnt?.budgets === 0 &&
      anonEnt?.multiScenario === false &&
      anonEnt?.forecast === false &&
      anonEnt?.teamMembers === 1 &&
      anonEnt?.apiRequestsPerMonth === 0 &&
      anonEnt?.prioritySupport === false,
    `status=${r.status} tier=${r.json?.data?.tier}`
  );

  r = await req('POST', '/api/intelligence/compare', { body: { modelSlugs: slugs(4), workload } });
  check(
    'E2 anonymous compare 4 models → 403 PLAN_LIMIT_REACHED',
    r.status === 403 && r.json?.error?.code === 'PLAN_LIMIT_REACHED',
    `status=${r.status} code=${r.json?.error?.code}`
  );
  r = await req('POST', '/api/intelligence/compare', { body: { modelSlugs: slugs(3), workload } });
  check('E3 anonymous compare 3 models → 200', r.status === 200 && r.json?.data != null, `status=${r.status}`);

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
  r = await req('GET', '/api/billing/entitlements', { cookie: cookies.free });
  check(
    'F1 free member entitlements = Free (compare 3, save 2)',
    r.status === 200 &&
      r.json?.data?.authenticated === true &&
      r.json?.data?.tier === 'free' &&
      r.json?.data?.entitlements?.compareModels === 3 &&
      r.json?.data?.entitlements?.savedCalculations === 2,
    `tier=${r.json?.data?.tier}`
  );
  r = await req('POST', '/api/intelligence/compare', { cookie: cookies.free, body: { modelSlugs: slugs(4), workload } });
  check('F2 free member compare 4 → 403', r.status === 403 && r.json?.error?.code === 'PLAN_LIMIT_REACHED', `status=${r.status}`);
  r = await req('POST', '/api/intelligence/compare', { cookie: cookies.free, body: { modelSlugs: slugs(3), workload } });
  check('F2b free member compare 3 → 200', r.status === 200, `status=${r.status}`);
  r = await req('POST', '/api/intelligence/forecast', { cookie: cookies.free, body: { modelSlug: forecastModel, workload: forecastWorkload } });
  check('F3 free member forecast → 403', r.status === 403, `status=${r.status}`);
  r = await req('GET', '/api/export/scenarios', { cookie: cookies.free });
  check('F4 free member CSV export → 403 PLAN_LIMIT_REACHED', r.status === 403 && r.json?.error?.code === 'PLAN_LIMIT_REACHED', `status=${r.status}`);

  const pages = ['/dashboard/scenarios', '/dashboard/monitors', '/dashboard/alerts', '/dashboard/budgets', '/dashboard/api', '/dashboard/feedback'];
  const freePages = [];
  for (const path of pages) {
    freePages.push(await req('GET', path, { cookie: cookies.free }));
  }
  check(
    'F5 free member sees all six new dashboard pages',
    freePages.every((p) => p.status === 200),
    freePages.map((p, i) => `${pages[i]}=${p.status}`).join(' ')
  );
  check(
    'F6 free monitors page hides monitor create form',
    !freePages[1].text.includes('name="rateType"'),
    'probe=no monitor create form'
  );
  check(
    'F6b free scenarios page hides bulk CSV import form',
    !freePages[0].text.includes('name="csv"'),
    'probe=no csv import form'
  );
  r = await req('GET', '/changes', { cookie: cookies.free });
  check(
    'F7 free /changes shows 30-day history window notice',
    r.status === 200 && r.text.includes('last 30 days'),
    `status=${r.status}`
  );

  // 3. Plus (active + trialing)
  r = await req('GET', '/api/billing/entitlements', { cookie: cookies.plus });
  const plusEnt = r.json?.data?.entitlements;
  check(
    'P1 active Plus entitlements',
    r.status === 200 &&
      r.json?.data?.tier === 'plus' &&
      plusEnt?.savedCalculations === 50 &&
      plusEnt?.compareModels === 10 &&
      plusEnt?.historyDays === null &&
      plusEnt?.priceMonitors === 10 &&
      plusEnt?.csvExportsPerMonth === 10 &&
      plusEnt?.csvImport === false &&
      plusEnt?.priceAlerts === true &&
      plusEnt?.budgets === 0 &&
      plusEnt?.multiScenario === true &&
      plusEnt?.forecast === true &&
      plusEnt?.teamMembers === 1 &&
      plusEnt?.teamSharing === false &&
      plusEnt?.advancedAnalysis === false &&
      plusEnt?.historyExport === false &&
      plusEnt?.apiRequestsPerMonth === 0 &&
      plusEnt?.prioritySupport === false,
    `tier=${r.json?.data?.tier}`
  );
  r = await req('GET', '/api/billing/entitlements', { cookie: cookies.trial });
  check('P2 trialing Plus team counts as Plus', r.status === 200 && r.json?.data?.tier === 'plus', `tier=${r.json?.data?.tier}`);

  r = await req('POST', '/api/intelligence/compare', { cookie: cookies.plus, body: { modelSlugs: slugs(10), workload } });
  check('P3 Plus compare 10 models → 200', r.status === 200, `status=${r.status}`);
  r = await req('POST', '/api/intelligence/compare', { cookie: cookies.plus, body: { modelSlugs: slugs(11), workload } });
  check('P4 Plus compare 11 models → 403', r.status === 403 && r.json?.error?.code === 'PLAN_LIMIT_REACHED', `status=${r.status} code=${r.json?.error?.code}`);

  r = await req('POST', '/api/intelligence/forecast', { cookie: cookies.plus, body: { modelSlug: forecastModel, workload: forecastWorkload } });
  check(
    'P5 Plus forecast → 200 with 12 months',
    r.status === 200 &&
      Array.isArray(r.json?.data?.months) &&
      r.json.data.months.length === 12 &&
      Number(r.json.data.months[11].cumulativeCost) > Number(r.json.data.months[0].monthlyCost),
    `status=${r.status} months=${r.json?.data?.months?.length} monthly=${r.json?.data?.monthlyCost}`
  );

  r = await req('GET', '/api/export/scenarios', { cookie: cookies.plus });
  check(
    'P6 Plus CSV export → 200 text/csv',
    r.status === 200 && (r.headers.get('content-type') ?? '').includes('text/csv'),
    `status=${r.status} type=${r.headers.get('content-type')}`
  );
  sqlRun(
    `insert into csv_export_logs (team_id, user_id, kind)
     select ${activePlus.team_id}, ${activePlus.user_id}, 'scenarios' from generate_series(1, 9)`
  );
  r = await req('GET', '/api/export/scenarios', { cookie: cookies.plus });
  check(
    'P6b Plus monthly CSV export quota (10) → 429 EXPORT_LIMIT_REACHED',
    r.status === 429 && r.json?.error?.code === 'EXPORT_LIMIT_REACHED',
    `status=${r.status} code=${r.json?.error?.code}`
  );
  r = await req('GET', '/api/export/history', { cookie: cookies.plus });
  check(
    'P7 Plus bulk history export → 403 PLAN_LIMIT_REACHED',
    r.status === 403 && r.json?.error?.code === 'PLAN_LIMIT_REACHED',
    `status=${r.status} code=${r.json?.error?.code}`
  );
  r = await req('GET', '/changes', { cookie: cookies.plus });
  check('P8 Plus /changes has no history window notice', r.status === 200 && !r.text.includes('last 30 days'), `status=${r.status}`);

  const plusScenarios = await req('GET', '/dashboard/scenarios', { cookie: cookies.plus });
  const plusMonitors = await req('GET', '/dashboard/monitors', { cookie: cookies.plus });
  const plusAlerts = await req('GET', '/dashboard/alerts', { cookie: cookies.plus });
  const plusBudgets = await req('GET', '/dashboard/budgets', { cookie: cookies.plus });
  const plusApi = await req('GET', '/dashboard/api', { cookie: cookies.plus });
  const plusFeedback = await req('GET', '/dashboard/feedback', { cookie: cookies.plus });
  const plusActivity = await req('GET', '/dashboard/activity', { cookie: cookies.plus });
  check(
    'P9 Plus pages: no bulk import/budget/API forms, monitor form + alerts available',
    plusScenarios.status === 200 &&
      !plusScenarios.text.includes('name="csv"') &&
      plusMonitors.status === 200 &&
      plusMonitors.text.includes('name="rateType"') &&
      !plusMonitors.text.includes('name="csv"') &&
      plusAlerts.status === 200 &&
      plusBudgets.status === 200 &&
      !plusBudgets.text.includes('name="monthlyLimit"') &&
      plusApi.status === 200 &&
      !plusApi.text.includes('placeholder="Production"') &&
      plusFeedback.status === 200 &&
      plusFeedback.text.includes('name="subject"') &&
      plusActivity.status === 200,
    `scenarios=${plusScenarios.status} monitors=${plusMonitors.status} alerts=${plusAlerts.status} budgets=${plusBudgets.status} api=${plusApi.status} feedback=${plusFeedback.status} activity=${plusActivity.status}`
  );

  // 4. Pro (temporary upgrade of the free team used by proTeam)
  sqlRun(`update teams set plan_id = ${planId.Pro}, subscription_status = 'active' where id = ${proTeam.team_id}`);
  r = await req('GET', '/api/billing/entitlements', { cookie: cookies.pro });
  const proEnt = r.json?.data?.entitlements;
  check(
    'R1 Pro entitlements (unlimited saved/budgets, compare 20, 100 monitors/exports, 5 members, API, priority)',
    r.status === 200 &&
      r.json?.data?.tier === 'pro' &&
      proEnt?.savedCalculations === null &&
      proEnt?.compareModels === 20 &&
      proEnt?.historyDays === null &&
      proEnt?.priceMonitors === 100 &&
      proEnt?.csvExportsPerMonth === 100 &&
      proEnt?.csvImport === true &&
      proEnt?.budgets === null &&
      proEnt?.multiScenario === true &&
      proEnt?.forecast === true &&
      proEnt?.teamMembers === 5 &&
      proEnt?.teamSharing === true &&
      proEnt?.advancedAnalysis === true &&
      proEnt?.historyExport === true &&
      proEnt?.apiRequestsPerMonth === 10000 &&
      proEnt?.prioritySupport === true,
    `tier=${r.json?.data?.tier}`
  );

  r = await req('POST', '/api/intelligence/compare', { cookie: cookies.pro, body: { modelSlugs: slugs(20), workload } });
  check('R2 Pro compare 20 models → 200', r.status === 200, `status=${r.status}`);

  r = await req('POST', '/api/intelligence/forecast', { cookie: cookies.pro, body: { modelSlug: forecastModel, workload: forecastWorkload } });
  check('R3 Pro forecast → 200', r.status === 200 && r.json?.data?.months?.length === 12, `status=${r.status}`);

  r = await req('GET', '/api/export/scenarios', { cookie: cookies.pro });
  check('R4 Pro CSV export → 200', r.status === 200 && (r.headers.get('content-type') ?? '').includes('text/csv'), `status=${r.status}`);
  r = await req('GET', '/api/export/history', { cookie: cookies.pro });
  check(
    'R5 Pro bulk history export → 200 CSV with header',
    r.status === 200 && (r.headers.get('content-type') ?? '').includes('text/csv') && r.text.startsWith('model_slug,'),
    `status=${r.status} bytes=${r.text.length}`
  );
  sqlRun(
    `insert into csv_export_logs (team_id, user_id, kind)
     select ${proTeam.team_id}, ${proTeam.user_id}, 'scenarios' from generate_series(1, 98)`
  );
  r = await req('GET', '/api/export/scenarios', { cookie: cookies.pro });
  check(
    'R5b Pro monthly CSV export quota (100) → 429 EXPORT_LIMIT_REACHED',
    r.status === 429 && r.json?.error?.code === 'EXPORT_LIMIT_REACHED',
    `status=${r.status} code=${r.json?.error?.code}`
  );

  const proScenarios = await req('GET', '/dashboard/scenarios', { cookie: cookies.pro });
  const proMonitors = await req('GET', '/dashboard/monitors', { cookie: cookies.pro });
  const proBudgets = await req('GET', '/dashboard/budgets', { cookie: cookies.pro });
  const proApi = await req('GET', '/dashboard/api', { cookie: cookies.pro });
  const proFeedback = await req('GET', '/dashboard/feedback', { cookie: cookies.pro });
  const proActivity = await req('GET', '/dashboard/activity', { cookie: cookies.pro });
  check(
    'R6 Pro pages: bulk CSV import, create budget, API key manager, feedback form',
    proScenarios.status === 200 &&
      proScenarios.text.includes('name="csv"') &&
      proMonitors.status === 200 &&
      proMonitors.text.includes('name="rateType"') &&
      proMonitors.text.includes('name="csv"') &&
      proBudgets.status === 200 &&
      proBudgets.text.includes('name="monthlyLimit"') &&
      proApi.status === 200 &&
      proApi.text.includes('placeholder="Production"') &&
      proFeedback.status === 200 &&
      proFeedback.text.includes('name="subject"') &&
      proActivity.status === 200,
    `scenarios=${proScenarios.status} monitors=${proMonitors.status} budgets=${proBudgets.status} api=${proApi.status} feedback=${proFeedback.status} activity=${proActivity.status}`
  );

  const prefix = crypto.randomBytes(4).toString('hex');
  const token = `aipp_${prefix}_${crypto.randomBytes(24).toString('hex')}`;
  const keyHash = crypto.createHash('sha256').update(token).digest('hex');
  sqlRun(
    `insert into api_keys (team_id, user_id, name, key_prefix, key_hash)
     values (${proTeam.team_id}, ${proTeam.user_id}, 'Phase6 check key', ${q(prefix)}, ${q(keyHash)})`
  );
  const authHeaders = { authorization: `Bearer ${token}` };
  r = await req('GET', '/api/v1/models', { headers: authHeaders });
  check(
    'R7 Pro API key GET /api/v1/models → 200 with rate headers',
    r.status === 200 && r.headers.get('x-ratelimit-limit') === '10000' && r.headers.get('x-ratelimit-remaining') === '9999',
    `status=${r.status} limit=${r.headers.get('x-ratelimit-limit')} remaining=${r.headers.get('x-ratelimit-remaining')}`
  );
  r = await req('POST', '/api/v1/calculate', { headers: authHeaders, body: { modelSlug: publicSlugs[0], workload } });
  check('R7b Pro API POST /api/v1/calculate → 200', r.status === 200 && r.json?.data != null, `status=${r.status}`);
  r = await req('POST', '/api/v1/compare', { headers: authHeaders, body: { modelSlugs: slugs(20), workload } });
  check('R7c Pro API POST /api/v1/compare 20 models → 200', r.status === 200, `status=${r.status}`);

  const period = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, '0')}`;
  sqlRun(
    `insert into api_usage (team_id, period, request_count) values (${proTeam.team_id}, ${q(period)}, 10000)
     on conflict (team_id, period) do update set request_count = 10000`
  );
  r = await req('GET', '/api/v1/models', { headers: authHeaders });
  check(
    'R8 Pro API over monthly quota → 429 API_QUOTA_EXCEEDED',
    r.status === 429 && r.json?.error?.code === 'API_QUOTA_EXCEEDED',
    `status=${r.status} code=${r.json?.error?.code}`
  );
  sqlRun(`update api_keys set revoked_at = now() where key_hash = ${q(keyHash)}`);
  r = await req('GET', '/api/v1/models', { headers: authHeaders });
  check('R9 revoked API key → 401 INVALID_API_KEY', r.status === 401 && r.json?.error?.code === 'INVALID_API_KEY', `status=${r.status} code=${r.json?.error?.code}`);
} catch (err) {
  failed += 1;
  console.log(`FAIL UNEXPECTED ERROR | ${err.stack || String(err)}`);
} finally {
  try {
    sqlRun(
      `update teams set plan_id = ${snapshot.planId === null ? 'null' : snapshot.planId},
       subscription_status = ${snapshot.status === null ? 'null' : q(snapshot.status)} where id = ${snapshot.teamId}`
    );
    const teamIds = [proTeam.team_id, freeUserTeam.team_id, activePlus.team_id].join(',');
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
      `select id, plan_id, subscription_status from teams where id = ${snapshot.teamId}`
    )[0];
    const planCount = sqlJson(`select count(*)::int as c from plans`)[0].c;
    check(
      'CLEANUP team plans restored, Base removed (3 plans) + test rows removed',
      restored?.plan_id === snapshot.planId &&
        (restored?.subscription_status ?? null) === snapshot.status &&
        planCount === 3,
      `team=${JSON.stringify(restored)} plans=${planCount}`
    );
  } catch (err) {
    failed += 1;
    console.log(`FAIL CLEANUP ERROR | ${err.stack || String(err)}`);
  }
  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}
